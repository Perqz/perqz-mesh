package mesh

import (
	"encoding/json"
	"fmt"
	"sort"
	"time"
)

// Logs (spec 8): one writer, entries sealed, signed and chained by hash.

func LogIDOf(genesis map[string]any) string { return CidOf(MustCanonical(genesis)) }
func EntryIDOf(entry map[string]any) string { return CidOf(MustCanonical(entry)) }
func logAAD(logID string, seq int64) []byte { return []byte(fmt.Sprintf("pm-log:%s:%d", logID, seq)) }

func toInt64(v any) (int64, bool) {
	switch x := v.(type) {
	case int:
		return int64(x), true
	case int64:
		return x, true
	case float64:
		return int64(x), x == float64(int64(x))
	case json.Number:
		i, err := x.Int64()
		return i, err == nil
	}
	return 0, false
}

// CreateLog returns a genesis for `writer`, its log ID and a fresh key.
func CreateLog(writer Identity, name string) (genesis map[string]any, logID string, key []byte) {
	genesis = map[string]any{"v": 1, "type": "pm-log", "name": name, "writer": writer.PublicKey(), "created": time.Now().UnixMilli()}
	return genesis, LogIDOf(genesis), RandomKey()
}

// CheckEntry returns "" when entry validly follows prev (nil for the first entry), else an error code.
func CheckEntry(genesis, entry, prev map[string]any) string {
	if v, _ := toInt64(entry["v"]); v != 1 {
		return "bad_entry"
	}
	if entry["log"] != LogIDOf(genesis) {
		return "wrong_log"
	}
	if entry["signer"] != genesis["writer"] {
		return "not_writer"
	}
	if !VerifyObject(entry) {
		return "bad_signature"
	}
	seq, ok := toInt64(entry["seq"])
	want := int64(1)
	if prev != nil {
		p, _ := toInt64(prev["seq"])
		want = p + 1
	}
	if !ok || seq != want {
		return "bad_seq"
	}
	if prev == nil {
		if entry["prev"] != nil {
			return "bad_prev"
		}
	} else if entry["prev"] != EntryIDOf(prev) {
		return "bad_prev"
	}
	if _, ok := entry["data"].(string); !ok {
		return "bad_entry"
	}
	return ""
}

type LogWriter struct {
	id      Identity
	genesis map[string]any
	key     []byte
	logID   string
	Last    map[string]any
}

func NewLogWriter(id Identity, genesis map[string]any, key []byte, last map[string]any) (*LogWriter, error) {
	if genesis["writer"] != id.PublicKey() {
		return nil, errf("not_writer", "identity is not this log's writer")
	}
	return &LogWriter{id: id, genesis: genesis, key: key, logID: LogIDOf(genesis), Last: last}, nil
}

// Op is one change: set K in table T to V, or delete it when V is nil.
type Op struct {
	T string `json:"t"`
	K string `json:"k"`
	V any    `json:"v"`
}

func (w *LogWriter) Append(ops []Op) (map[string]any, error) {
	seq := int64(1)
	var prev any
	if w.Last != nil {
		p, _ := toInt64(w.Last["seq"])
		seq = p + 1
		prev = EntryIDOf(w.Last)
	}
	list := make([]any, len(ops))
	for i, op := range ops {
		list[i] = map[string]any{"t": op.T, "k": op.K, "v": op.V}
	}
	sealed, err := Seal(w.key, MustCanonical(list), logAAD(w.logID, seq))
	if err != nil {
		return nil, err
	}
	body := map[string]any{"v": 1, "log": w.logID, "seq": seq, "prev": prev, "ts": time.Now().UnixMilli(), "data": B64url(sealed)}
	w.Last = SignObject(w.id, body)
	return w.Last, nil
}

func DecryptEntry(entry map[string]any, key []byte) ([]any, error) {
	data, err := FromB64url(fmt.Sprint(entry["data"]))
	if err != nil {
		return nil, errf("bad_entry", "data")
	}
	seq, _ := toInt64(entry["seq"])
	plain, err := Open(key, data, logAAD(fmt.Sprint(entry["log"]), seq))
	if err != nil {
		return nil, err
	}
	v, err := Decode(plain)
	if err != nil {
		return nil, err
	}
	ops, ok := v.([]any)
	if !ok {
		return nil, errf("bad_entry", "ops")
	}
	return ops, nil
}

// Materialize checks the chain and rebuilds tables (needs the key).
func Materialize(genesis map[string]any, entries []map[string]any, key []byte) (map[string]map[string]any, error) {
	tables := map[string]map[string]any{}
	var prev map[string]any
	for _, e := range entries {
		if code := CheckEntry(genesis, e, prev); code != "" {
			return nil, errf(code, "seq %v", e["seq"])
		}
		ops, err := DecryptEntry(e, key)
		if err != nil {
			return nil, err
		}
		for _, o := range ops {
			op := o.(map[string]any)
			t, k := fmt.Sprint(op["t"]), fmt.Sprint(op["k"])
			if tables[t] == nil {
				tables[t] = map[string]any{}
			}
			if op["v"] == nil {
				delete(tables[t], k)
			} else {
				tables[t][k] = op["v"]
			}
		}
		prev = e
	}
	return tables, nil
}

func ValidPrefix(genesis map[string]any, entries []map[string]any) []map[string]any {
	sorted := append([]map[string]any{}, entries...)
	sort.SliceStable(sorted, func(i, j int) bool {
		a, _ := toInt64(sorted[i]["seq"])
		b, _ := toInt64(sorted[j]["seq"])
		return a < b
	})
	var out []map[string]any
	for _, e := range sorted {
		var prev map[string]any
		if len(out) > 0 {
			prev = out[len(out)-1]
		}
		if CheckEntry(genesis, e, prev) != "" {
			break
		}
		out = append(out, e)
	}
	return out
}

// Recover returns the longest valid copy among replicas, failing on a fork.
func Recover(genesis map[string]any, candidates [][]map[string]any) ([]map[string]any, error) {
	var chains [][]map[string]any
	var best []map[string]any
	for _, c := range candidates {
		v := ValidPrefix(genesis, c)
		chains = append(chains, v)
		if len(v) > len(best) {
			best = v
		}
	}
	for _, c := range chains {
		n := min(len(c), len(best))
		if n > 0 && EntryIDOf(c[n-1]) != EntryIDOf(best[n-1]) {
			return nil, errf("fork", "replicas disagree at seq %d", n)
		}
	}
	return best, nil
}
