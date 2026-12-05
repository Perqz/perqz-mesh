package mesh

import (
	"bytes"
	"encoding/hex"
	"fmt"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
	"time"
)

// Talks to a real Node.js node built from this repository. Skipped when the build or node is missing.
func TestLiveNode(t *testing.T) {
	cli, _ := filepath.Abs("../packages/node/dist/cli.js")
	if _, err := os.Stat(cli); err != nil {
		t.Skip("Node.js build not found")
	}
	if _, err := exec.LookPath("node"); err != nil {
		t.Skip("node not installed")
	}
	me := GenerateIdentity()
	dir := t.TempDir()
	port, tcp := 4921, 4922
	cmd := exec.Command("node", cli, "node", "--port", fmt.Sprint(port), "--tcp-port", fmt.Sprint(tcp), "--data", dir+"/data",
		"--publisher", me.PublicKey(), "--compute", "--identity", dir+"/node.json")
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	defer func() { _ = cmd.Process.Kill(); _, _ = cmd.Process.Wait() }()
	base := fmt.Sprintf("http://127.0.0.1:%d", port)
	for i := 0; i < 100; i++ {
		if r, err := http.Get(base + "/v1/info"); err == nil {
			r.Body.Close()
			break
		}
		time.Sleep(100 * time.Millisecond)
	}

	c := NewHTTPClient([]string{base}, &me)
	c.Replication = 1
	key := RandomKey()
	data := bytes.Repeat([]byte("go mesh "), 100_000)
	added, err := AddFile(c, data, FileOptions{Key: key})
	if err != nil {
		t.Fatal(err)
	}
	back, err := ReadFile(c, added.Root, key)
	if err != nil || !bytes.Equal(back, data) {
		t.Fatal("read back", err)
	}
	nonce := NewNonce()
	ans, err := c.Challenge(base, added.Root, nonce)
	block, _ := c.Get(added.Root)
	if err != nil || !CheckAnswer(AnswerChallenge(block, nonce), ans) {
		t.Fatal("challenge", err)
	}

	V := loadVectors(t)
	mod, _ := hex.DecodeString(obj(V["job"])["moduleHex"].(string))
	modCid, _ := c.Put(mod)
	inCid, _ := c.Put([]byte("from go"))
	result, err := c.RunJob(base, map[string]any{"v": 1, "abi": "pm-wasm-1", "module": modCid, "input": inCid})
	if err != nil || !VerifyObject(result) {
		t.Fatal("job", err)
	}
	out, _ := c.Get(result["output"].(string))
	if string(out) != "FROM GO" {
		t.Fatalf("job output %q", out)
	}

	genesis, logID, lkey := CreateLog(me, "go-log")
	if err := c.RegisterLog(genesis); err != nil {
		t.Fatal(err)
	}
	w, _ := NewLogWriter(me, genesis, lkey, nil)
	e1, _ := w.Append([]Op{{"orders", "o1", map[string]any{"total": 562}}})
	e2, _ := w.Append([]Op{{"orders", "o1", nil}, {"stock", "rice", 40}})
	if c.PushEntries(logID, []map[string]any{e1, e2}) != 1 {
		t.Fatal("push entries")
	}
	got, err := c.FetchLog(genesis)
	if err != nil || len(got) != 2 {
		t.Fatal("fetch log", err)
	}
	state, err := Materialize(genesis, got, lkey)
	if err != nil || len(state["orders"]) != 0 || fmt.Sprint(state["stock"]["rice"]) != "40" {
		t.Fatalf("state %v %v", state, err)
	}

	stranger := GenerateIdentity()
	if _, err := NewHTTPClient([]string{base}, &stranger).Put([]byte("spam")); ErrorCode(err) != "store_failed" {
		t.Fatal("stranger write accepted")
	}

	tc, err := DialTCP(fmt.Sprintf("tcp://127.0.0.1:%d", tcp), &me)
	if err != nil {
		t.Fatal(err)
	}
	defer tc.Close()
	info, err := tc.Call("Info", nil)
	if err != nil || info["protocol"] != uint64(1) {
		t.Fatal("info", info, err)
	}
	big := bytes.Repeat([]byte{1, 2, 3, 4}, 70_000)
	cid, err := tc.Put(big)
	if err != nil || cid != CidOf(big) {
		t.Fatal("tcp put", err)
	}
	if b, err := tc.Get(cid); err != nil || !bytes.Equal(b, big) {
		t.Fatal("tcp get", err)
	}
	if b, err := tc.Get(CidOf([]byte("missing"))); err != nil || b != nil {
		t.Fatal("missing block")
	}
	ts, _ := DialTCP(fmt.Sprintf("tcp://127.0.0.1:%d", tcp), &stranger)
	defer ts.Close()
	if _, err := ts.Put([]byte("x")); ErrorCode(err) != "forbidden" {
		t.Fatal("tcp stranger", err)
	}
}
