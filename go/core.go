// Package mesh is the Go implementation of the Perqz Mesh protocol (spec/PROTOCOL.md): content IDs,
// canonical JSON, ed25519 identities, sealing, files, storage proofs, encrypted single-writer logs, the
// protobuf frame codec, and clients for nodes over HTTP and TCP frames. Standard library only.
package mesh

import (
	"bytes"
	"crypto/aes"
	"crypto/cipher"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base32"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"unicode/utf16"
)

// Error carries a stable code, as in every Perqz Mesh implementation.
type Error struct {
	Code    string
	Message string
}

func (e *Error) Error() string {
	if e.Message == "" {
		return e.Code
	}
	return e.Code + ": " + e.Message
}

func errf(code, format string, a ...any) error {
	return &Error{Code: code, Message: fmt.Sprintf(format, a...)}
}

// ErrorCode returns the code of a mesh error, or "".
func ErrorCode(err error) string {
	if e, ok := err.(*Error); ok {
		return e.Code
	}
	return ""
}

var b32 = base32.NewEncoding("abcdefghijklmnopqrstuvwxyz234567").WithPadding(base32.NoPadding)

func Base32(b []byte) string                { return b32.EncodeToString(b) }
func Base32Decode(s string) ([]byte, error) { return b32.DecodeString(s) }
func B64url(b []byte) string                { return base64.RawURLEncoding.EncodeToString(b) }
func FromB64url(s string) ([]byte, error) {
	return base64.RawURLEncoding.DecodeString(strings.TrimRight(s, "="))
}
func Sha256(b []byte) []byte { h := sha256.Sum256(b); return h[:] }
func CidOf(b []byte) string  { return "pm1" + Base32(Sha256(b)) }

var cidRe = regexp.MustCompile(`^pm1[a-z2-7]{52}$`)

func IsCid(s string) bool { return cidRe.MatchString(s) }

// ---- canonical JSON (spec 3) ----

// Canonical serialises any JSON value (as produced by Decode, or Go maps/slices/strings/numbers/bools).
func Canonical(v any) ([]byte, error) {
	var buf bytes.Buffer
	if err := writeCanonical(&buf, v); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}

// MustCanonical is Canonical for values known to be valid.
func MustCanonical(v any) []byte {
	b, err := Canonical(v)
	if err != nil {
		panic(err)
	}
	return b
}

func utf16Less(a, b string) bool {
	x, y := utf16.Encode([]rune(a)), utf16.Encode([]rune(b))
	for i := 0; i < len(x) && i < len(y); i++ {
		if x[i] != y[i] {
			return x[i] < y[i]
		}
	}
	return len(x) < len(y)
}

func writeString(buf *bytes.Buffer, s string) {
	buf.WriteByte('"')
	for _, r := range s {
		switch r {
		case '"':
			buf.WriteString(`\"`)
		case '\\':
			buf.WriteString(`\\`)
		case '\b':
			buf.WriteString(`\b`)
		case '\f':
			buf.WriteString(`\f`)
		case '\n':
			buf.WriteString(`\n`)
		case '\r':
			buf.WriteString(`\r`)
		case '\t':
			buf.WriteString(`\t`)
		default:
			if r < 0x20 {
				fmt.Fprintf(buf, `\u%04x`, r)
			} else {
				buf.WriteRune(r)
			}
		}
	}
	buf.WriteByte('"')
}

func writeCanonical(buf *bytes.Buffer, v any) error {
	switch x := v.(type) {
	case nil:
		buf.WriteString("null")
	case bool:
		buf.WriteString(strconv.FormatBool(x))
	case string:
		writeString(buf, x)
	case json.Number:
		if i, err := x.Int64(); err == nil {
			buf.WriteString(strconv.FormatInt(i, 10))
		} else if f, err := x.Float64(); err == nil {
			buf.WriteString(formatFloat(f))
		} else {
			return errf("bad_json", "number %s", x)
		}
	case int:
		buf.WriteString(strconv.Itoa(x))
	case int64:
		buf.WriteString(strconv.FormatInt(x, 10))
	case uint64:
		buf.WriteString(strconv.FormatUint(x, 10))
	case float64:
		buf.WriteString(formatFloat(x))
	case []any:
		buf.WriteByte('[')
		for i, e := range x {
			if i > 0 {
				buf.WriteByte(',')
			}
			if err := writeCanonical(buf, e); err != nil {
				return err
			}
		}
		buf.WriteByte(']')
	case []string:
		a := make([]any, len(x))
		for i, s := range x {
			a[i] = s
		}
		return writeCanonical(buf, a)
	case map[string]any:
		keys := make([]string, 0, len(x))
		for k := range x {
			keys = append(keys, k)
		}
		sort.Slice(keys, func(i, j int) bool { return utf16Less(keys[i], keys[j]) })
		buf.WriteByte('{')
		for i, k := range keys {
			if i > 0 {
				buf.WriteByte(',')
			}
			writeString(buf, k)
			buf.WriteByte(':')
			if err := writeCanonical(buf, x[k]); err != nil {
				return err
			}
		}
		buf.WriteByte('}')
	default:
		return errf("bad_json", "unsupported type %T", v)
	}
	return nil
}

func formatFloat(f float64) string {
	if f == float64(int64(f)) && f < 1e21 && f > -1e21 {
		return strconv.FormatInt(int64(f), 10)
	}
	return strconv.FormatFloat(f, 'g', -1, 64)
}

// Decode parses JSON keeping numbers exact (json.Number), ready for Canonical.
func Decode(b []byte) (any, error) {
	d := json.NewDecoder(bytes.NewReader(b))
	d.UseNumber()
	var v any
	if err := d.Decode(&v); err != nil {
		return nil, errf("bad_json", "%v", err)
	}
	return v, nil
}

// ---- identities and signatures (spec 4) ----

// Identity is an ed25519 key pair.
type Identity struct{ Private ed25519.PrivateKey }

func GenerateIdentity() Identity {
	_, priv, _ := ed25519.GenerateKey(rand.Reader)
	return Identity{priv}
}
func IdentityFromSeed(seed []byte) Identity { return Identity{ed25519.NewKeyFromSeed(seed)} }

var pkcs8Prefix = []byte{0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x04, 0x22, 0x04, 0x20}

// IdentityFromPKCS8 reads the reference implementation's private key format (base64url PKCS#8 DER).
func IdentityFromPKCS8(b64 string) (Identity, error) {
	der, err := FromB64url(b64)
	if err != nil || len(der) != 48 || !bytes.Equal(der[:16], pkcs8Prefix) {
		return Identity{}, errf("bad_key", "not an ed25519 PKCS#8 key")
	}
	return IdentityFromSeed(der[16:]), nil
}

func (id Identity) PublicKey() string { return B64url(id.Private.Public().(ed25519.PublicKey)) }
func (id Identity) PKCS8() string {
	return B64url(append(append([]byte{}, pkcs8Prefix...), id.Private.Seed()...))
}
func (id Identity) Sign(data []byte) string { return B64url(ed25519.Sign(id.Private, data)) }

func NodeIDOf(publicKey string) string {
	raw, _ := FromB64url(publicKey)
	return "pmn" + Base32(Sha256(raw)[:16])
}

func VerifyBytes(publicKey string, data []byte, sig string) bool {
	raw, err := FromB64url(publicKey)
	if err != nil || len(raw) != ed25519.PublicKeySize {
		return false
	}
	s, err := FromB64url(sig)
	if err != nil {
		return false
	}
	return ed25519.Verify(raw, data, s)
}

// SignObject sets signer and adds sig over the canonical JSON of the rest.
func SignObject(id Identity, obj map[string]any) map[string]any {
	out := map[string]any{}
	for k, v := range obj {
		if k != "sig" {
			out[k] = v
		}
	}
	out["signer"] = id.PublicKey()
	out["sig"] = id.Sign(MustCanonical(out))
	return out
}

func VerifyObject(obj map[string]any) bool {
	sig, ok1 := obj["sig"].(string)
	signer, ok2 := obj["signer"].(string)
	if !ok1 || !ok2 {
		return false
	}
	rest := map[string]any{}
	for k, v := range obj {
		if k != "sig" {
			rest[k] = v
		}
	}
	b, err := Canonical(rest)
	return err == nil && VerifyBytes(signer, b, sig)
}

// ---- sealing (spec 5) ----

func RandomKey() []byte {
	k := make([]byte, 32)
	_, _ = rand.Read(k)
	return k
}

func gcm(key []byte) (cipher.AEAD, error) {
	if len(key) != 32 {
		return nil, errf("bad_key", "key must be 32 bytes")
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	return cipher.NewGCM(block)
}

// Seal: AES-256-GCM, output iv(12) | ciphertext | tag(16).
func Seal(key, plaintext, aad []byte) ([]byte, error) {
	g, err := gcm(key)
	if err != nil {
		return nil, err
	}
	iv := make([]byte, 12)
	_, _ = rand.Read(iv)
	return g.Seal(iv, iv, plaintext, aad), nil
}

func Open(key, sealed, aad []byte) ([]byte, error) {
	g, err := gcm(key)
	if err != nil {
		return nil, err
	}
	if len(sealed) < 28 {
		return nil, errf("decrypt_failed", "too short")
	}
	out, err := g.Open(nil, sealed[:12], sealed[12:], aad)
	if err != nil {
		return nil, errf("decrypt_failed", "wrong key or tampered data")
	}
	return out, nil
}
