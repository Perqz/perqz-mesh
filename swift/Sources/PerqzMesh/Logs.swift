import Foundation

public typealias Entry = [String: JSON]

/// Single-writer encrypted logs (spec 8).
public enum Logs {
    public static func logId(_ genesis: Entry) throws -> String { Mesh.cidOf(try JSON.object(genesis).canonicalData()) }
    public static func entryId(_ e: Entry) throws -> String { Mesh.cidOf(try JSON.object(e).canonicalData()) }
    static func aad(_ log: String, _ seq: Int64) -> Data { Data("pm-log:\(log):\(seq)".utf8) }
    static func nowMs() -> Int64 { Int64(Date().timeIntervalSince1970 * 1000) }

    public static func genesis(_ writer: Mesh.Identity, name: String) -> Entry {
        ["v": 1, "type": "pm-log", "name": .string(name), "writer": .string(writer.publicKey), "created": .int(nowMs())]
    }

    public static func op(_ table: String, _ key: String, _ value: JSON) -> JSON {
        ["t": .string(table), "k": .string(key), "v": value]
    }

    /// nil when e validly follows prev (nil for the first entry), else an error code.
    public static func check(_ genesis: Entry, _ e: Entry, prev: Entry?) -> String? {
        guard e["v"]?.int == 1 else { return "bad_entry" }
        guard let lid = try? logId(genesis), e["log"]?.string == lid else { return "wrong_log" }
        guard e["signer"]?.string == genesis["writer"]?.string else { return "not_writer" }
        guard Mesh.verifyObject(.object(e)) else { return "bad_signature" }
        let want = prev == nil ? 1 : (prev!["seq"]?.int ?? 0) + 1
        guard e["seq"]?.int == want else { return "bad_seq" }
        let wantPrev: JSON = prev == nil ? .null : .string((try? entryId(prev!)) ?? "")
        guard (e["prev"] ?? .null) == wantPrev else { return "bad_prev" }
        guard e["data"]?.string != nil, e["ts"]?.int != nil else { return "bad_entry" }
        return nil
    }

    public final class Writer {
        let id: Mesh.Identity
        let key: Data
        let log: String
        public private(set) var last: Entry?

        public init(_ id: Mesh.Identity, genesis: Entry, key: Data, last: Entry? = nil) throws {
            guard genesis["writer"]?.string == id.publicKey else { throw MeshError("not_writer", "identity is not this log's writer") }
            self.id = id; self.key = key; self.log = try Logs.logId(genesis); self.last = last
        }

        @discardableResult
        public func append(_ ops: [JSON]) throws -> Entry {
            let seq = last == nil ? 1 : (last!["seq"]?.int ?? 0) + 1
            let body: Entry = [
                "v": 1, "log": .string(log), "seq": .int(seq), "prev": last == nil ? .null : .string(try Logs.entryId(last!)),
                "ts": .int(Logs.nowMs()),
                "data": .string(Mesh.b64url(try Mesh.seal(key: key, try JSON.array(ops).canonicalData(), aad: Logs.aad(log, seq)))),
            ]
            last = try Mesh.signObject(id, body)
            return last!
        }
    }

    public static func decrypt(_ e: Entry, key: Data) throws -> [JSON] {
        guard let d = e["data"]?.string, let log = e["log"]?.string, let seq = e["seq"]?.int else { throw MeshError("bad_entry") }
        guard let ops = try JSON.parse(try Mesh.open(key: key, try Mesh.fromB64url(d), aad: aad(log, seq))).array else {
            throw MeshError("bad_entry", "ops")
        }
        return ops
    }

    public static func materialize(_ genesis: Entry, _ entries: [Entry], key: Data) throws -> [String: [String: JSON]] {
        var tables: [String: [String: JSON]] = [:]
        var prev: Entry?
        for e in entries {
            if let err = check(genesis, e, prev: prev) { throw MeshError(err, "seq \(e["seq"]?.int ?? 0)") }
            for op in try decrypt(e, key: key) {
                guard let t = op["t"]?.string, let k = op["k"]?.string else { throw MeshError("bad_entry", "op") }
                let v = op["v"] ?? .null
                if v == .null { tables[t, default: [:]].removeValue(forKey: k) } else { tables[t, default: [:]][k] = v }
            }
            prev = e
        }
        return tables
    }

    public static func validPrefix(_ genesis: Entry, _ entries: [Entry]) -> [Entry] {
        var out = [Entry]()
        for e in entries.sorted(by: { ($0["seq"]?.int ?? 0) < ($1["seq"]?.int ?? 0) }) {
            if check(genesis, e, prev: out.last) != nil { break }
            out.append(e)
        }
        return out
    }

    /// The longest valid copy among replicas; throws "fork" when they disagree.
    public static func recover(_ genesis: Entry, _ candidates: [[Entry]]) throws -> [Entry] {
        let chains = candidates.map { validPrefix(genesis, $0) }
        let best = chains.max(by: { $0.count < $1.count }) ?? []
        for c in chains {
            let n = min(c.count, best.count)
            if n > 0, try entryId(c[n - 1]) != entryId(best[n - 1]) { throw MeshError("fork", "replicas disagree at seq \(n)") }
        }
        return best
    }
}
