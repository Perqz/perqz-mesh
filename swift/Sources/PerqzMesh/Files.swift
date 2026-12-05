import Foundation

public protocol BlockSource { func get(_ cid: String) throws -> Data? }
public protocol BlockSink { func put(_ data: Data) throws -> String }

public final class MemoryStore: BlockSource, BlockSink {
    public private(set) var blocks: [String: Data] = [:]
    public init() {}
    public func put(_ d: Data) -> String { let c = Mesh.cidOf(d); if blocks[c] == nil { blocks[c] = d }; return c }
    public func get(_ c: String) -> Data? { blocks[c] }
}

public struct AddedFile {
    public let root: String
    public let manifest: [String: JSON]
    public let blocks: [String]
}

/// Files, manifests and storage proofs (spec 6).
public enum Files {
    public static let defaultChunkSize = 256 * 1024

    public static func add(_ sink: BlockSink, _ data: Data, key: Data? = nil, chunkSize: Int = defaultChunkSize,
                           name: String? = nil, mime: String? = nil) throws -> AddedFile {
        guard (1...1024 * 1024).contains(chunkSize) else { throw MeshError("bad_chunk_size", "\(chunkSize)") }
        var ids = [String]()
        var at = data.startIndex
        while at < data.endIndex {
            let end = data.index(at, offsetBy: chunkSize, limitedBy: data.endIndex) ?? data.endIndex
            let part = Data(data[at..<end])
            ids.append(try sink.put(key != nil ? try Mesh.seal(key: key!, part) : part))
            at = end
        }
        var m: [String: JSON] = ["v": 1, "type": "file", "size": .int(Int64(data.count)), "chunkSize": .int(Int64(chunkSize)),
                                 "chunks": .array(ids.map { .string($0) })]
        if key != nil { m["encrypted"] = true } else {
            if let name { m["name"] = .string(name) }
            if let mime { m["mime"] = .string(mime) }
        }
        let root = try sink.put(try JSON.object(m).canonicalData())
        return AddedFile(root: root, manifest: m, blocks: [root] + ids)
    }

    public static func getVerified(_ src: BlockSource, _ cid: String) throws -> Data {
        guard let b = try src.get(cid) else { throw MeshError("not_found", cid) }
        guard Mesh.cidOf(b) == cid else { throw MeshError("bad_hash", cid) }
        return b
    }

    public static func read(_ src: BlockSource, _ root: String, key: Data? = nil) throws -> Data {
        let m = try JSON.parse(try getVerified(src, root))
        guard m["v"]?.int == 1, m["type"]?.string == "file", let chunks = m["chunks"]?.array, let size = m["size"]?.int else {
            throw MeshError("bad_manifest")
        }
        let enc = m["encrypted"]?.bool == true
        if enc && key == nil { throw MeshError("key_required", "this file is encrypted") }
        var out = Data()
        for c in chunks {
            guard Mesh.isCid(c.string) else { throw MeshError("bad_manifest", "chunk id") }
            let b = try getVerified(src, c.string!)
            out += enc ? try Mesh.open(key: key!, b) : b
        }
        guard out.count == size else { throw MeshError("bad_size") }
        return out
    }

    public static func newNonce() -> String { Mesh.b64url(Mesh.randomKey().prefix(16)) }

    public static func answerChallenge(_ block: Data, nonce: String) throws -> String {
        Mesh.b64url(Mesh.sha256(try Mesh.fromB64url(nonce) + block))
    }
}
