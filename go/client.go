package mesh

import (
	"bufio"
	"bytes"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"
)

// RequestMessage is the signed text of spec 9.
func RequestMessage(method, path, ts string, body []byte) []byte {
	h := sha256.Sum256(body)
	return []byte(fmt.Sprintf("pm-req:1\n%s\n%s\n%s\n%s", strings.ToUpper(method), path, ts, hex.EncodeToString(h[:])))
}

// SignRequest returns the x-pm-key / x-pm-ts / x-pm-sig values. nowMs = 0 uses the clock.
func SignRequest(id Identity, method, path string, body []byte, nowMs int64) map[string]string {
	if nowMs == 0 {
		nowMs = time.Now().UnixMilli()
	}
	ts := strconv.FormatInt(nowMs, 10)
	return map[string]string{"x-pm-key": id.PublicKey(), "x-pm-ts": ts, "x-pm-sig": id.Sign(RequestMessage(method, path, ts, body))}
}

// HTTPClient writes each block to Replication nodes and reads from whichever returns the right bytes.
type HTTPClient struct {
	Peers       []string
	Identity    *Identity
	Replication int
	HTTP        *http.Client
}

func NewHTTPClient(peers []string, id *Identity) *HTTPClient {
	ps := make([]string, len(peers))
	for i, p := range peers {
		ps[i] = strings.TrimRight(p, "/")
	}
	return &HTTPClient{Peers: ps, Identity: id, Replication: 2, HTTP: &http.Client{Timeout: 30 * time.Second}}
}

func (c *HTTPClient) do(peer, method, path string, body []byte, signed bool, ctype string) (int, []byte, error) {
	req, err := http.NewRequest(method, peer+path, bytes.NewReader(body))
	if err != nil {
		return 0, nil, err
	}
	if body != nil {
		req.Header.Set("content-type", ctype)
	}
	if signed {
		if c.Identity == nil {
			return 0, nil, errf("identity_required", "writes need an identity")
		}
		for k, v := range SignRequest(*c.Identity, method, path, body, 0) {
			req.Header.Set(k, v)
		}
	}
	res, err := c.HTTP.Do(req)
	if err != nil {
		return 0, nil, err
	}
	defer res.Body.Close()
	b, err := io.ReadAll(res.Body)
	return res.StatusCode, b, err
}

func (c *HTTPClient) jsonCall(peer, method, path string, in any, signed bool, out any) error {
	var body []byte
	if in != nil {
		body, _ = json.Marshal(in)
	}
	status, b, err := c.do(peer, method, path, body, signed, "application/json")
	if err != nil {
		return err
	}
	if status >= 400 {
		var e struct{ Error, Message string }
		_ = json.Unmarshal(b, &e)
		if e.Error == "" {
			e.Error = fmt.Sprintf("http_%d", status)
		}
		return &Error{Code: e.Error, Message: peer + ": " + e.Message}
	}
	if out == nil {
		return nil
	}
	d := json.NewDecoder(bytes.NewReader(b))
	d.UseNumber()
	return d.Decode(out)
}

func (c *HTTPClient) Put(data []byte) (string, error) {
	cid := CidOf(data)
	stored := 0
	var errs []string
	for _, p := range c.Peers {
		if stored >= c.Replication {
			break
		}
		status, _, err := c.do(p, "PUT", "/v1/blocks?cid="+cid, data, true, "application/octet-stream")
		if err == nil && status == 200 {
			stored++
		} else if err != nil {
			errs = append(errs, p+": "+err.Error())
		} else {
			errs = append(errs, fmt.Sprintf("%s: %d", p, status))
		}
	}
	if stored == 0 {
		return "", errf("store_failed", "%s", strings.Join(errs, "; "))
	}
	return cid, nil
}

func (c *HTTPClient) Get(cid string) ([]byte, error) {
	for _, p := range c.Peers {
		status, b, err := c.do(p, "GET", "/v1/blocks/"+cid, nil, false, "")
		if err == nil && status == 200 && CidOf(b) == cid {
			return b, nil
		}
	}
	return nil, nil
}

func (c *HTTPClient) Challenge(peer, cid, nonce string) (string, error) {
	var out struct{ Answer string }
	err := c.jsonCall(peer, "POST", "/v1/challenge", map[string]string{"cid": cid, "nonce": nonce}, false, &out)
	return out.Answer, err
}

func (c *HTTPClient) RunJob(peer string, spec map[string]any) (map[string]any, error) {
	var out struct{ Result map[string]any }
	err := c.jsonCall(peer, "POST", "/v1/jobs", map[string]any{"spec": spec}, true, &out)
	return out.Result, err
}

func (c *HTTPClient) RegisterLog(genesis map[string]any) error {
	ok := 0
	for _, p := range c.Peers {
		if c.jsonCall(p, "POST", "/v1/logs", map[string]any{"genesis": genesis}, true, nil) == nil {
			ok++
		}
	}
	if ok == 0 {
		return errf("store_failed", "no node accepted the log")
	}
	return nil
}

func (c *HTTPClient) PushEntries(logID string, entries []map[string]any) int {
	n := 0
	for _, p := range c.Peers {
		if c.jsonCall(p, "POST", "/v1/logs/"+logID+"/entries", map[string]any{"entries": entries}, false, nil) == nil {
			n++
		}
	}
	return n
}

func (c *HTTPClient) FetchLog(genesis map[string]any) ([]map[string]any, error) {
	id := LogIDOf(genesis)
	var copies [][]map[string]any
	for _, p := range c.Peers {
		var all []map[string]any
		ok := true
		for {
			var out struct{ Entries []map[string]any }
			if err := c.jsonCall(p, "GET", fmt.Sprintf("/v1/logs/%s/entries?since=%d", id, len(all)), nil, false, &out); err != nil {
				ok = false
				break
			}
			all = append(all, out.Entries...)
			if len(out.Entries) < 1000 {
				break
			}
		}
		if ok {
			copies = append(copies, all)
		}
	}
	return Recover(genesis, copies)
}

// TCPClient is a framed connection to one node (tcp://host:port).
type TCPClient struct {
	conn     net.Conn
	r        *bufio.Reader
	identity *Identity
	mu       sync.Mutex
	nextID   uint64
}

func DialTCP(address string, id *Identity) (*TCPClient, error) {
	u, err := url.Parse(address)
	if err != nil || u.Scheme != "tcp" {
		return nil, errf("bad_address", "expected tcp://host:port")
	}
	conn, err := net.DialTimeout("tcp", u.Host, 10*time.Second)
	if err != nil {
		return nil, err
	}
	return &TCPClient{conn: conn, r: bufio.NewReader(conn), identity: id, nextID: 1}, nil
}

func (t *TCPClient) Call(method string, req map[string]any) (map[string]any, error) {
	def, ok := Methods[method]
	if !ok {
		return nil, errf("unknown_method", "%s", method)
	}
	payload := Encode(def.Request, req)
	t.mu.Lock()
	defer t.mu.Unlock()
	id := t.nextID
	t.nextID++
	frame := map[string]any{"id": id, "method": method, "payload": payload}
	if def.Write {
		if t.identity == nil {
			return nil, errf("identity_required", "%s needs an identity", method)
		}
		h := SignRequest(*t.identity, "RPC", "/v1/rpc/"+method, payload, 0)
		ts, _ := strconv.ParseInt(h["x-pm-ts"], 10, 64)
		frame["auth"] = map[string]any{"key": h["x-pm-key"], "ts": ts, "sig": h["x-pm-sig"]}
	}
	data := EncodeFrame(frame)
	_ = t.conn.SetDeadline(time.Now().Add(30 * time.Second))
	if _, err := t.conn.Write(append(binary.AppendUvarint(nil, uint64(len(data))), data...)); err != nil {
		return nil, err
	}
	for {
		n, err := binary.ReadUvarint(t.r)
		if err != nil {
			return nil, err
		}
		if n > 8*1024*1024 {
			return nil, errf("frame_too_large", "%d", n)
		}
		buf := make([]byte, n)
		if _, err := io.ReadFull(t.r, buf); err != nil {
			return nil, err
		}
		reply, err := DecodeFrame(buf)
		if err != nil {
			return nil, err
		}
		if reply["response"] != true || reply["id"] != id {
			continue
		}
		if e, ok := reply["error"].(map[string]any); ok {
			return nil, &Error{Code: fmt.Sprint(e["code"]), Message: fmt.Sprint(e["message"])}
		}
		return DecodeMessage(def.Response, reply["payload"].([]byte))
	}
}

func (t *TCPClient) Put(data []byte) (string, error) {
	r, err := t.Call("PutBlock", map[string]any{"data": data})
	if err != nil {
		return "", err
	}
	return r["cid"].(string), nil
}

func (t *TCPClient) Get(cid string) ([]byte, error) {
	r, err := t.Call("GetBlock", map[string]any{"cid": cid})
	if ErrorCode(err) == "not_found" {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return r["data"].([]byte), nil
}

func (t *TCPClient) Close() error { return t.conn.Close() }
