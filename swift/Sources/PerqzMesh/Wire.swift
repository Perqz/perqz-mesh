import Foundation

/// Protobuf codec for mesh.proto without generated code, and Frame encoding (spec 11).
/// Messages are [String: Any] with String, Data, Int64, Bool, nested [String: Any] and arrays for repeated fields.
public enum Wire {
    public struct Field {
        public let no: Int, name: String, type: String, repeated: Bool
        init(_ no: Int, _ name: String, _ type: String, repeated: Bool = false) {
            self.no = no; self.name = name; self.type = type; self.repeated = repeated
        }
    }

    public struct Method { public let request: [Field], response: [Field], write: Bool }

    public static let schemas: [String: [Field]] = [
        "Auth": [Field(1, "key", "string"), Field(2, "ts", "int64"), Field(3, "sig", "string")],
        "Error": [Field(1, "code", "string"), Field(2, "message", "string")],
        "Frame": [Field(1, "id", "uint64"), Field(2, "method", "string"), Field(3, "payload", "bytes"), Field(4, "auth", "message:Auth"),
                  Field(5, "error", "message:Error"), Field(6, "response", "bool")],
    ]

    public static let methods: [String: Method] = [
        "Info": Method(request: [], response: [Field(1, "protocol", "uint32"), Field(2, "version", "string"), Field(3, "nodeId", "string"),
                                               Field(4, "publicKey", "string"), Field(5, "storage", "bool"), Field(6, "logs", "bool"),
                                               Field(7, "compute", "bool"), Field(8, "open", "bool")], write: false),
        "Peers": Method(request: [], response: [Field(1, "peers", "string", repeated: true)], write: false),
        "GetBlock": Method(request: [Field(1, "cid", "string")], response: [Field(1, "data", "bytes")], write: false),
        "PutBlock": Method(request: [Field(1, "data", "bytes"), Field(2, "expectedCid", "string")], response: [Field(1, "cid", "string")], write: true),
        "Challenge": Method(request: [Field(1, "cid", "string"), Field(2, "nonce", "string")], response: [Field(1, "answer", "string")], write: false),
        "RunJob": Method(request: [Field(1, "specJson", "bytes")], response: [Field(1, "resultJson", "bytes")], write: true),
        "RegisterLog": Method(request: [Field(1, "genesisJson", "bytes")], response: [Field(1, "log", "string")], write: true),
        "GetLog": Method(request: [Field(1, "log", "string")],
                         response: [Field(1, "genesisJson", "bytes"), Field(2, "length", "uint64"), Field(3, "headJson", "bytes")], write: false),
        "GetEntries": Method(request: [Field(1, "log", "string"), Field(2, "since", "uint64")],
                             response: [Field(1, "entriesJson", "bytes", repeated: true)], write: false),
        "AppendEntries": Method(request: [Field(1, "log", "string"), Field(2, "entriesJson", "bytes", repeated: true)],
                                response: [Field(1, "added", "uint64"), Field(2, "length", "uint64")], write: false),
    ]

    public static func putUvarint(_ out: inout Data, _ n: UInt64) {
        var n = n
        while n >= 0x80 { out.append(UInt8(n & 0x7f) | 0x80); n >>= 7 }
        out.append(UInt8(n))
    }

    static func sub(_ type: String) -> [Field] { schemas[String(type.dropFirst("message:".count))]! }

    static func int64(_ v: Any) -> Int64? {
        switch v {
        case let i as Int64: return i
        case let i as Int: return Int64(i)
        case let i as UInt64: return Int64(bitPattern: i)
        case let i as UInt32: return Int64(i)
        case let j as JSON: return j.int
        default: return nil
        }
    }

    static func put(_ out: inout Data, _ f: Field, _ v: Any) {
        switch f.type {
        case "bool":
            putUvarint(&out, UInt64(f.no) << 3); out.append((v as? Bool) == true ? 1 : 0)
        case "string", "bytes":
            let b = f.type == "string" ? Data(((v as? String) ?? (v as? JSON)?.string ?? "").utf8) : (v as! Data)
            putUvarint(&out, UInt64(f.no) << 3 | 2); putUvarint(&out, UInt64(b.count)); out += b
        default:
            if f.type.hasPrefix("message") {
                let m = encode(sub(f.type), v as! [String: Any])
                putUvarint(&out, UInt64(f.no) << 3 | 2); putUvarint(&out, UInt64(m.count)); out += m
            } else {
                putUvarint(&out, UInt64(f.no) << 3); putUvarint(&out, UInt64(bitPattern: int64(v) ?? 0))
            }
        }
    }

    public static func encode(_ schema: [Field], _ m: [String: Any]) -> Data {
        var out = Data()
        for f in schema {
            guard var v = m[f.name] else { continue }
            if let j = v as? JSON {
                switch j {
                case .null: continue
                case .bool(let b): v = b
                case .int(let i): v = i
                case .string(let s): v = s
                case .object(let o): v = o as [String: Any]
                default: break
                }
            }
            if f.repeated { for x in v as! [Any] { put(&out, f, x) }; continue }
            if let s = v as? String, s.isEmpty { continue }
            if let d = v as? Data, d.isEmpty { continue }
            if let b = v as? Bool, !b { continue }
            if !f.type.hasPrefix("message"), f.type != "bool", f.type != "string", f.type != "bytes", int64(v) == 0 { continue }
            put(&out, f, v)
        }
        return out
    }

    public static func decode(_ schema: [Field], _ buf: Data) throws -> [String: Any] {
        let b = [UInt8](buf)
        var out: [String: Any] = [:]
        var byNo: [Int: Field] = [:]
        for f in schema {
            byNo[f.no] = f
            if f.repeated { out[f.name] = [Any]() } else {
                switch f.type {
                case "string": out[f.name] = ""
                case "bytes": out[f.name] = Data()
                case "bool": out[f.name] = false
                default: if !f.type.hasPrefix("message") { out[f.name] = Int64(0) }
                }
            }
        }
        var i = 0
        func varint() throws -> UInt64 {
            var v: UInt64 = 0
            var shift: UInt64 = 0
            while shift < 64 {
                guard i < b.count else { throw MeshError("bad_message", "truncated varint") }
                let x = b[i]; i += 1
                v |= UInt64(x & 0x7f) << shift
                if x & 0x80 == 0 { return v }
                shift += 7
            }
            throw MeshError("bad_message", "varint too long")
        }
        while i < b.count {
            let key = try varint()
            let no = Int(key >> 3), wire = Int(key & 7)
            let f = byNo[no]
            var v: Any
            switch wire {
            case 0:
                let n = try varint()
                guard let f else { continue }
                v = f.type == "bool" ? (n != 0) as Any : Int64(bitPattern: n) as Any
            case 2:
                let len = Int(try varint())
                guard i + len <= b.count else { throw MeshError("bad_message", "truncated field") }
                let d = Data(b[i..<i + len]); i += len
                guard let f else { continue }
                switch f.type {
                case "string": v = String(decoding: d, as: UTF8.self)
                case "bytes": v = d
                default: v = try decode(sub(f.type), d)
                }
            case 1: i += 8; continue
            case 5: i += 4; continue
            default: throw MeshError("bad_message", "wire type \(wire)")
            }
            if f!.repeated { out[f!.name] = (out[f!.name] as! [Any]) + [v] } else { out[f!.name] = v }
        }
        return out
    }

    public static func encodeFrame(_ f: [String: Any]) -> Data { encode(schemas["Frame"]!, f) }
    public static func decodeFrame(_ d: Data) throws -> [String: Any] { try decode(schemas["Frame"]!, d) }
}
