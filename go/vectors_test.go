package mesh

import (
	"encoding/hex"
	"os"
	"reflect"
	"testing"
)

func loadVectors(t *testing.T) map[string]any {
	b, err := os.ReadFile("../spec/vectors.json")
	if err != nil {
		t.Fatal(err)
	}
	v, err := Decode(b)
	if err != nil {
		t.Fatal(err)
	}
	return v.(map[string]any)
}

func obj(v any) map[string]any { return v.(map[string]any) }
func str(v any) string         { return v.(string) }
func unhex(t *testing.T, s any) []byte {
	b, err := hex.DecodeString(s.(string))
	if err != nil {
		t.Fatal(err)
	}
	return b
}

func TestVectors(t *testing.T) {
	V := loadVectors(t)
	seed := unhex(t, obj(V["identity"])["seedHex"])
	id := IdentityFromSeed(seed)

	t.Run("cid and base32", func(t *testing.T) {
		for _, c := range V["cid"].([]any) {
			if got := CidOf([]byte(str(obj(c)["utf8"]))); got != str(obj(c)["cid"]) {
				t.Errorf("cid %q: %s", obj(c)["utf8"], got)
			}
		}
		for _, c := range V["base32"].([]any) {
			if got := Base32(unhex(t, obj(c)["hex"])); got != str(obj(c)["base32"]) {
				t.Errorf("base32: %s", got)
			}
		}
	})
	t.Run("canonical json", func(t *testing.T) {
		for _, c := range V["canonicalJson"].([]any) {
			got, err := Canonical(obj(c)["value"])
			if err != nil || string(got) != str(obj(c)["canonical"]) {
				t.Errorf("got %s want %s", got, obj(c)["canonical"])
			}
		}
	})
	t.Run("identity and signatures", func(t *testing.T) {
		iv := obj(V["identity"])
		if id.PublicKey() != str(iv["publicKey"]) || id.PKCS8() != str(iv["privateKeyPkcs8"]) || NodeIDOf(id.PublicKey()) != str(iv["nodeId"]) {
			t.Fatal("identity mismatch")
		}
		if p, err := IdentityFromPKCS8(str(iv["privateKeyPkcs8"])); err != nil || p.PublicKey() != id.PublicKey() {
			t.Fatal("pkcs8")
		}
		sv := obj(V["signature"])
		if id.Sign([]byte(str(sv["utf8"]))) != str(sv["sig"]) {
			t.Fatal("signature differs")
		}
		so := obj(V["signedObject"])
		if !VerifyObject(obj(so["valid"])) || VerifyObject(obj(so["tampered"])) {
			t.Fatal("signed object")
		}
	})
	t.Run("seal", func(t *testing.T) {
		s := obj(V["seal"])
		got, err := Open(unhex(t, s["keyHex"]), unhex(t, s["sealedHex"]), []byte(str(s["aadUtf8"])))
		if err != nil || string(got) != str(s["plaintextUtf8"]) {
			t.Fatal("open", err)
		}
		if _, err := Open(unhex(t, s["keyHex"]), unhex(t, s["sealedHex"]), []byte("x")); ErrorCode(err) != "decrypt_failed" {
			t.Fatal("wrong aad accepted")
		}
	})
	t.Run("files and proofs", func(t *testing.T) {
		f := obj(V["file"])
		chunk, _ := toInt64(f["chunkSize"])
		added, err := AddFile(NewMemoryStore(), []byte(str(f["dataUtf8"])), FileOptions{ChunkSize: int(chunk), Name: str(f["name"]), Mime: str(f["mime"])})
		if err != nil || added.Root != str(f["root"]) || string(MustCanonical(added.Manifest)) != str(f["manifestCanonical"]) {
			t.Fatalf("file root %v", err)
		}
		e := obj(V["encryptedFile"])
		store := NewMemoryStore()
		for _, h := range obj(e["blocksHex"]) {
			_, _ = store.Put(unhex(t, h))
		}
		data, err := ReadFile(store, str(e["root"]), unhex(t, e["keyHex"]))
		if err != nil || string(data) != str(e["dataUtf8"]) {
			t.Fatal("encrypted file", err)
		}
		c := obj(V["challenge"])
		if AnswerChallenge([]byte(str(c["blockUtf8"])), str(c["nonce"])) != str(c["answer"]) {
			t.Fatal("challenge")
		}
	})
	t.Run("request signing", func(t *testing.T) {
		r := obj(V["request"])
		ts, _ := toInt64(mustNumber(r["ts"]))
		got := SignRequest(id, str(r["method"]), str(r["path"]), []byte(str(r["bodyUtf8"])), ts)
		for k, v := range obj(r["headers"]) {
			if got[k] != v {
				t.Fatalf("%s: %s", k, got[k])
			}
		}
	})
	t.Run("job id", func(t *testing.T) {
		j := obj(V["job"])
		if CidOf(MustCanonical(j["spec"])) != str(j["jobId"]) || CidOf(unhex(t, j["moduleHex"])) != str(obj(j["spec"])["module"]) {
			t.Fatal("job id")
		}
	})
	t.Run("log", func(t *testing.T) {
		l := obj(V["log"])
		g := obj(l["genesis"])
		if LogIDOf(g) != str(l["logId"]) {
			t.Fatal("log id")
		}
		var entries []map[string]any
		for i, e := range l["entries"].([]any) {
			entries = append(entries, obj(e))
			if EntryIDOf(obj(e)) != str(l["entryIds"].([]any)[i]) {
				t.Fatal("entry id")
			}
		}
		state, err := Materialize(g, entries, unhex(t, l["keyHex"]))
		if err != nil {
			t.Fatal(err)
		}
		if string(MustCanonical(toAny(state))) != string(MustCanonical(l["state"])) {
			t.Fatalf("state %s", MustCanonical(toAny(state)))
		}
		tampered := append([]map[string]any{}, entries...)
		t0 := map[string]any{}
		for k, v := range entries[0] {
			t0[k] = v
		}
		t0["ts"] = 1
		tampered[0] = t0
		if got, err := Recover(g, [][]map[string]any{tampered, entries[:2]}); err != nil || len(got) != 2 {
			t.Fatal("recover", err)
		}
	})
	t.Run("protobuf", func(t *testing.T) {
		p := obj(V["protobuf"])
		pb := obj(p["putBlockRequest"])
		if hex.EncodeToString(Encode(Methods["PutBlock"].Request, map[string]any{"data": unhex(t, pb["dataHex"]), "expectedCid": pb["expectedCid"]})) != str(pb["hex"]) {
			t.Fatal("PutBlockRequest")
		}
		ir := obj(p["infoResponse"])
		msg := map[string]any{}
		for k, v := range obj(ir["message"]) {
			if n, ok := toInt64(v); ok {
				msg[k] = n
			} else {
				msg[k] = v
			}
		}
		if hex.EncodeToString(Encode(Methods["Info"].Response, msg)) != str(ir["hex"]) {
			t.Fatal("InfoResponse")
		}
		f := obj(p["frame"])
		auth := obj(f["auth"])
		ts, _ := toInt64(auth["ts"])
		frame := map[string]any{"id": 7, "method": "PutBlock", "payload": unhex(t, f["payloadHex"]),
			"auth": map[string]any{"key": auth["key"], "ts": ts, "sig": auth["sig"]}}
		if hex.EncodeToString(EncodeFrame(frame)) != str(f["hex"]) {
			t.Fatal("Frame")
		}
		back, err := DecodeFrame(unhex(t, f["hex"]))
		if err != nil || back["method"] != "PutBlock" || obj(back["auth"])["ts"] != ts || !reflect.DeepEqual(back["payload"], unhex(t, f["payloadHex"])) {
			t.Fatal("decode frame", err)
		}
	})
	t.Run("accel", func(t *testing.T) {
		av := obj(V["accel"])
		capObj := obj(av["capability"])
		if !VerifyAcceleratorCapability(capObj) {
			t.Fatal("accel capability signature")
		}
		specBytes, err := Canonical(obj(av["spec"]))
		if err != nil || CidOf(specBytes) != str(av["jobId"]) {
			t.Fatalf("accel jobId mismatch: %v", err)
		}
	})
}

func mustNumber(v any) any { return toNumber(v.(string)) }

func toAny(m map[string]map[string]any) map[string]any {
	out := map[string]any{}
	for k, v := range m {
		out[k] = v
	}
	return out
}

func toNumber(s string) any {
	var n int64
	for _, c := range s {
		n = n*10 + int64(c-'0')
	}
	return n
}
