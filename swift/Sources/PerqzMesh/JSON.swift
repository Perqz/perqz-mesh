import Foundation

public struct MeshError: Error, CustomStringConvertible {
    public let code: String
    public let message: String
    public init(_ code: String, _ message: String = "") { self.code = code; self.message = message }
    public var description: String { "\(code): \(message)" }
}

/// A JSON value. Integers stay exact (Int64); signed structures use integers only.
public indirect enum JSON: Equatable {
    case null
    case bool(Bool)
    case int(Int64)
    case double(Double)
    case string(String)
    case array([JSON])
    case object([String: JSON])

    public subscript(key: String) -> JSON? {
        if case .object(let o) = self { return o[key] }
        return nil
    }

    public var string: String? { if case .string(let s) = self { return s }; return nil }
    public var int: Int64? {
        switch self {
        case .int(let i): return i
        case .double(let d) where d == d.rounded(): return Int64(d)
        default: return nil
        }
    }
    public var bool: Bool? { if case .bool(let b) = self { return b }; return nil }
    public var array: [JSON]? { if case .array(let a) = self { return a }; return nil }
    public var object: [String: JSON]? { if case .object(let o) = self { return o }; return nil }

    // MARK: parse

    public static func parse(_ data: Data) throws -> JSON {
        var p = Parser(bytes: [UInt8](data))
        p.ws()
        let v = try p.value()
        p.ws()
        if p.i != p.bytes.count { throw MeshError("bad_json", "trailing data") }
        return v
    }

    public static func parse(_ s: String) throws -> JSON { try parse(Data(s.utf8)) }

    struct Parser {
        let bytes: [UInt8]
        var i = 0

        mutating func ws() { while i < bytes.count, [0x20, 0x09, 0x0a, 0x0d].contains(bytes[i]) { i += 1 } }

        mutating func expect(_ s: String) throws {
            for b in s.utf8 {
                guard i < bytes.count, bytes[i] == b else { throw MeshError("bad_json", "expected \(s)") }
                i += 1
            }
        }

        mutating func value() throws -> JSON {
            guard i < bytes.count else { throw MeshError("bad_json", "unexpected end") }
            switch bytes[i] {
            case UInt8(ascii: "{"):
                i += 1; ws()
                var o: [String: JSON] = [:]
                if i < bytes.count, bytes[i] == UInt8(ascii: "}") { i += 1; return .object(o) }
                while true {
                    ws()
                    let k = try str()
                    ws(); try expect(":"); ws()
                    o[k] = try value()
                    ws()
                    if i < bytes.count, bytes[i] == UInt8(ascii: ",") { i += 1; continue }
                    try expect("}")
                    return .object(o)
                }
            case UInt8(ascii: "["):
                i += 1; ws()
                var a: [JSON] = []
                if i < bytes.count, bytes[i] == UInt8(ascii: "]") { i += 1; return .array(a) }
                while true {
                    ws()
                    a.append(try value())
                    ws()
                    if i < bytes.count, bytes[i] == UInt8(ascii: ",") { i += 1; continue }
                    try expect("]")
                    return .array(a)
                }
            case UInt8(ascii: "\""): return .string(try str())
            case UInt8(ascii: "t"): try expect("true"); return .bool(true)
            case UInt8(ascii: "f"): try expect("false"); return .bool(false)
            case UInt8(ascii: "n"): try expect("null"); return .null
            default: return try number()
            }
        }

        mutating func number() throws -> JSON {
            let start = i
            while i < bytes.count, "-+.eE0123456789".utf8.contains(bytes[i]) { i += 1 }
            let s = String(decoding: bytes[start..<i], as: UTF8.self)
            if let n = Int64(s) { return .int(n) }
            if let d = Double(s) { return .double(d) }
            throw MeshError("bad_json", "bad number \(s)")
        }

        mutating func hex4() throws -> UInt32 {
            guard i + 4 <= bytes.count, let v = UInt32(String(decoding: bytes[i..<i + 4], as: UTF8.self), radix: 16) else {
                throw MeshError("bad_json", "bad escape")
            }
            i += 4
            return v
        }

        mutating func str() throws -> String {
            try expect("\"")
            var out = [UInt8]()
            while true {
                guard i < bytes.count else { throw MeshError("bad_json", "unterminated string") }
                let b = bytes[i]; i += 1
                if b == UInt8(ascii: "\"") { break }
                if b != UInt8(ascii: "\\") { out.append(b); continue }
                guard i < bytes.count else { throw MeshError("bad_json", "bad escape") }
                let e = bytes[i]; i += 1
                switch e {
                case UInt8(ascii: "\""): out.append(0x22)
                case UInt8(ascii: "\\"): out.append(0x5c)
                case UInt8(ascii: "/"): out.append(0x2f)
                case UInt8(ascii: "b"): out.append(0x08)
                case UInt8(ascii: "f"): out.append(0x0c)
                case UInt8(ascii: "n"): out.append(0x0a)
                case UInt8(ascii: "r"): out.append(0x0d)
                case UInt8(ascii: "t"): out.append(0x09)
                case UInt8(ascii: "u"):
                    var cp = try hex4()
                    if (0xd800..<0xdc00).contains(cp) {
                        try expect("\\u")
                        let lo = try hex4()
                        cp = 0x10000 + ((cp - 0xd800) << 10) + (lo - 0xdc00)
                    }
                    guard let scalar = Unicode.Scalar(cp) else { throw MeshError("bad_json", "bad code point") }
                    out.append(contentsOf: Array(String(Character(scalar)).utf8))
                default: throw MeshError("bad_json", "bad escape")
                }
            }
            return String(decoding: out, as: UTF8.self)
        }
    }

    // MARK: canonical

    /// Keys sorted by UTF-16 code units, JavaScript escapes, integers only.
    public func canonical() throws -> String {
        var s = ""
        try write(&s)
        return s
    }

    public func canonicalData() throws -> Data { Data(try canonical().utf8) }

    func write(_ s: inout String) throws {
        switch self {
        case .null: s += "null"
        case .bool(let b): s += b ? "true" : "false"
        case .int(let i): s += String(i)
        case .double(let d):
            guard d == d.rounded(), abs(d) <= 9007199254740991 else { throw MeshError("bad_json", "only integers in signed structures") }
            s += String(Int64(d))
        case .string(let t): JSON.quote(t, &s)
        case .array(let a):
            s += "["
            for (n, x) in a.enumerated() { if n > 0 { s += "," }; try x.write(&s) }
            s += "]"
        case .object(let o):
            s += "{"
            let keys = o.keys.sorted { $0.utf16.lexicographicallyPrecedes($1.utf16) }
            for (n, k) in keys.enumerated() {
                if n > 0 { s += "," }
                JSON.quote(k, &s)
                s += ":"
                try o[k]!.write(&s)
            }
            s += "}"
        }
    }

    static func quote(_ t: String, _ s: inout String) {
        s += "\""
        for u in t.unicodeScalars {
            switch u {
            case "\"": s += "\\\""
            case "\\": s += "\\\\"
            case "\u{08}": s += "\\b"
            case "\u{0C}": s += "\\f"
            case "\n": s += "\\n"
            case "\r": s += "\\r"
            case "\t": s += "\\t"
            default:
                if u.value < 0x20 { s += String(format: "\\u%04x", u.value) } else { s.unicodeScalars.append(u) }
            }
        }
        s += "\""
    }
}

extension JSON: ExpressibleByStringLiteral, ExpressibleByIntegerLiteral, ExpressibleByBooleanLiteral, ExpressibleByNilLiteral,
    ExpressibleByArrayLiteral, ExpressibleByDictionaryLiteral {
    public init(stringLiteral v: String) { self = .string(v) }
    public init(integerLiteral v: Int64) { self = .int(v) }
    public init(booleanLiteral v: Bool) { self = .bool(v) }
    public init(nilLiteral: ()) { self = .null }
    public init(arrayLiteral e: JSON...) { self = .array(e) }
    public init(dictionaryLiteral e: (String, JSON)...) { self = .object(Dictionary(e, uniquingKeysWith: { $1 })) }
}
