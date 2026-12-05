package mesh

import (
	"encoding/binary"
	"strings"
)

// Protobuf codec for mesh.proto without generated code (spec 11). Messages are map[string]any with the
// camelCase field names used across implementations; generated code from mesh.proto works too.

type Field struct {
	No       int
	Name     string
	Type     string // string | bytes | uint64 | int64 | uint32 | bool | message:<Name>
	Repeated bool
}
type Schema []Field

var Schemas = map[string]Schema{
	"Auth":  {{1, "key", "string", false}, {2, "ts", "int64", false}, {3, "sig", "string", false}},
	"Error": {{1, "code", "string", false}, {2, "message", "string", false}},
	"Frame": {{1, "id", "uint64", false}, {2, "method", "string", false}, {3, "payload", "bytes", false},
		{4, "auth", "message:Auth", false}, {5, "error", "message:Error", false}, {6, "response", "bool", false}},
}

type Method struct {
	Request, Response Schema
	Write             bool
}

var Methods = map[string]Method{
	"Info": {nil, Schema{{1, "protocol", "uint32", false}, {2, "version", "string", false}, {3, "nodeId", "string", false},
		{4, "publicKey", "string", false}, {5, "storage", "bool", false}, {6, "logs", "bool", false},
		{7, "compute", "bool", false}, {8, "open", "bool", false}}, false},
	"Peers":       {nil, Schema{{1, "peers", "string", true}}, false},
	"GetBlock":    {Schema{{1, "cid", "string", false}}, Schema{{1, "data", "bytes", false}}, false},
	"PutBlock":    {Schema{{1, "data", "bytes", false}, {2, "expectedCid", "string", false}}, Schema{{1, "cid", "string", false}}, true},
	"Challenge":   {Schema{{1, "cid", "string", false}, {2, "nonce", "string", false}}, Schema{{1, "answer", "string", false}}, false},
	"RunJob":      {Schema{{1, "specJson", "bytes", false}}, Schema{{1, "resultJson", "bytes", false}}, true},
	"RegisterLog": {Schema{{1, "genesisJson", "bytes", false}}, Schema{{1, "log", "string", false}}, true},
	"GetLog": {Schema{{1, "log", "string", false}},
		Schema{{1, "genesisJson", "bytes", false}, {2, "length", "uint64", false}, {3, "headJson", "bytes", false}}, false},
	"GetEntries": {Schema{{1, "log", "string", false}, {2, "since", "uint64", false}}, Schema{{1, "entriesJson", "bytes", true}}, false},
	"AppendEntries": {Schema{{1, "log", "string", false}, {2, "entriesJson", "bytes", true}},
		Schema{{1, "added", "uint64", false}, {2, "length", "uint64", false}}, false},
}

func sub(t string) Schema { return Schemas[strings.TrimPrefix(t, "message:")] }

func asUint(v any) uint64 {
	switch x := v.(type) {
	case int:
		return uint64(x)
	case int64:
		return uint64(x)
	case uint64:
		return x
	case uint32:
		return uint64(x)
	case float64:
		return uint64(int64(x))
	}
	return 0
}

func Encode(s Schema, m map[string]any) []byte {
	var out []byte
	put := func(f Field, v any) {
		switch {
		case f.Type == "bool":
			out = binary.AppendUvarint(out, uint64(f.No<<3))
			if v.(bool) {
				out = append(out, 1)
			} else {
				out = append(out, 0)
			}
		case f.Type == "string" || f.Type == "bytes" || strings.HasPrefix(f.Type, "message"):
			var b []byte
			switch f.Type {
			case "string":
				b = []byte(v.(string))
			case "bytes":
				b = v.([]byte)
			default:
				b = Encode(sub(f.Type), v.(map[string]any))
			}
			out = binary.AppendUvarint(out, uint64(f.No<<3|2))
			out = binary.AppendUvarint(out, uint64(len(b)))
			out = append(out, b...)
		default:
			out = binary.AppendUvarint(out, uint64(f.No<<3))
			out = binary.AppendUvarint(out, asUint(v))
		}
	}
	for _, f := range s {
		v, ok := m[f.Name]
		if !ok || v == nil {
			continue
		}
		if f.Repeated {
			switch xs := v.(type) {
			case []string:
				for _, x := range xs {
					put(f, x)
				}
			case [][]byte:
				for _, x := range xs {
					put(f, x)
				}
			case []any:
				for _, x := range xs {
					put(f, x)
				}
			}
			continue
		}
		switch x := v.(type) {
		case string:
			if x == "" {
				continue
			}
		case []byte:
			if len(x) == 0 {
				continue
			}
		case bool:
			if !x {
				continue
			}
		case map[string]any:
		default:
			if asUint(x) == 0 {
				continue
			}
		}
		put(f, v)
	}
	return out
}

func DecodeMessage(s Schema, buf []byte) (map[string]any, error) {
	out := map[string]any{}
	byNo := map[int]Field{}
	for _, f := range s {
		byNo[f.No] = f
		switch {
		case f.Repeated && f.Type == "string":
			out[f.Name] = []string{}
		case f.Repeated:
			out[f.Name] = [][]byte{}
		case f.Type == "string":
			out[f.Name] = ""
		case f.Type == "bytes":
			out[f.Name] = []byte{}
		case f.Type == "bool":
			out[f.Name] = false
		case strings.HasPrefix(f.Type, "message"):
		default:
			out[f.Name] = uint64(0)
		}
	}
	for i := 0; i < len(buf); {
		key, n := binary.Uvarint(buf[i:])
		if n <= 0 {
			return nil, errf("bad_message", "truncated key")
		}
		i += n
		no, wire := int(key>>3), key&7
		f, known := byNo[no]
		var v any
		switch wire {
		case 0:
			x, n := binary.Uvarint(buf[i:])
			if n <= 0 {
				return nil, errf("bad_message", "truncated varint")
			}
			i += n
			if !known {
				continue
			}
			switch f.Type {
			case "bool":
				v = x != 0
			case "int64":
				v = int64(x)
			default:
				v = x
			}
		case 2:
			l, n := binary.Uvarint(buf[i:])
			if n <= 0 || i+n+int(l) > len(buf) {
				return nil, errf("bad_message", "truncated field")
			}
			i += n
			b := buf[i : i+int(l)]
			i += int(l)
			if !known {
				continue
			}
			switch {
			case f.Type == "string":
				v = string(b)
			case f.Type == "bytes":
				v = append([]byte{}, b...)
			default:
				m, err := DecodeMessage(sub(f.Type), b)
				if err != nil {
					return nil, err
				}
				v = m
			}
		case 1:
			i += 8
			continue
		case 5:
			i += 4
			continue
		default:
			return nil, errf("bad_message", "wire type %d", wire)
		}
		if f.Repeated {
			if f.Type == "string" {
				out[f.Name] = append(out[f.Name].([]string), v.(string))
			} else {
				out[f.Name] = append(out[f.Name].([][]byte), v.([]byte))
			}
		} else {
			out[f.Name] = v
		}
	}
	return out, nil
}

func EncodeFrame(f map[string]any) []byte          { return Encode(Schemas["Frame"], f) }
func DecodeFrame(b []byte) (map[string]any, error) { return DecodeMessage(Schemas["Frame"], b) }
