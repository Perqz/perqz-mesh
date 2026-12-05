package mesh

import (
	"crypto/rand"
	"crypto/subtle"
	"encoding/json"
)

const DefaultChunkSize = 256 * 1024

type BlockSource interface {
	Get(cid string) ([]byte, error) // nil, nil when missing
}
type BlockSink interface {
	Put(data []byte) (string, error)
}

// MemoryStore is an in-memory BlockSource and BlockSink.
type MemoryStore struct{ Blocks map[string][]byte }

func NewMemoryStore() *MemoryStore { return &MemoryStore{Blocks: map[string][]byte{}} }
func (m *MemoryStore) Put(d []byte) (string, error) {
	c := CidOf(d)
	if _, ok := m.Blocks[c]; !ok {
		m.Blocks[c] = append([]byte{}, d...)
	}
	return c, nil
}
func (m *MemoryStore) Get(c string) ([]byte, error) { return m.Blocks[c], nil }

type FileOptions struct {
	ChunkSize int
	Key       []byte // seal chunks; nodes then hold only ciphertext
	Name      string
	Mime      string
}

type AddedFile struct {
	Root     string
	Manifest map[string]any
	Blocks   []string
}

func AddFile(sink BlockSink, data []byte, o FileOptions) (*AddedFile, error) {
	size := o.ChunkSize
	if size == 0 {
		size = DefaultChunkSize
	}
	if size < 1 || size > 1024*1024 {
		return nil, errf("bad_chunk_size", "%d", size)
	}
	chunks := []any{}
	ids := []string{}
	for at := 0; at < len(data); at += size {
		end := min(at+size, len(data))
		part := data[at:end]
		if o.Key != nil {
			s, err := Seal(o.Key, part, nil)
			if err != nil {
				return nil, err
			}
			part = s
		}
		c, err := sink.Put(part)
		if err != nil {
			return nil, err
		}
		chunks = append(chunks, c)
		ids = append(ids, c)
	}
	m := map[string]any{"v": 1, "type": "file", "size": len(data), "chunkSize": size, "chunks": chunks}
	if o.Key != nil {
		m["encrypted"] = true
	} else {
		if o.Name != "" {
			m["name"] = o.Name
		}
		if o.Mime != "" {
			m["mime"] = o.Mime
		}
	}
	root, err := sink.Put(MustCanonical(m))
	if err != nil {
		return nil, err
	}
	return &AddedFile{Root: root, Manifest: m, Blocks: append([]string{root}, ids...)}, nil
}

func GetVerified(src BlockSource, cid string) ([]byte, error) {
	b, err := src.Get(cid)
	if err != nil {
		return nil, err
	}
	if b == nil {
		return nil, errf("not_found", "%s", cid)
	}
	if CidOf(b) != cid {
		return nil, errf("bad_hash", "%s", cid)
	}
	return b, nil
}

func ReadFile(src BlockSource, root string, key []byte) ([]byte, error) {
	mb, err := GetVerified(src, root)
	if err != nil {
		return nil, err
	}
	var m struct {
		V         int      `json:"v"`
		Type      string   `json:"type"`
		Size      int      `json:"size"`
		Chunks    []string `json:"chunks"`
		Encrypted bool     `json:"encrypted"`
	}
	if err := json.Unmarshal(mb, &m); err != nil || m.V != 1 || m.Type != "file" {
		return nil, errf("bad_manifest", "")
	}
	if m.Encrypted && key == nil {
		return nil, errf("key_required", "this file is encrypted")
	}
	out := make([]byte, 0, m.Size)
	for _, c := range m.Chunks {
		if !IsCid(c) {
			return nil, errf("bad_manifest", "chunk id")
		}
		b, err := GetVerified(src, c)
		if err != nil {
			return nil, err
		}
		if m.Encrypted {
			if b, err = Open(key, b, nil); err != nil {
				return nil, err
			}
		}
		out = append(out, b...)
	}
	if len(out) != m.Size {
		return nil, errf("bad_size", "expected %d got %d", m.Size, len(out))
	}
	return out, nil
}

func NewNonce() string {
	b := make([]byte, 16)
	_, _ = rand.Read(b)
	return B64url(b)
}

func AnswerChallenge(block []byte, nonce string) string {
	n, _ := FromB64url(nonce)
	return B64url(Sha256(append(n, block...)))
}

func CheckAnswer(expected, answer string) bool {
	return subtle.ConstantTimeCompare([]byte(expected), []byte(answer)) == 1
}
