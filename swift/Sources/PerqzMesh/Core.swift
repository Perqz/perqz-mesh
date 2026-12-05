import Crypto
import Foundation

public enum Mesh {
    public static func hex(_ d: Data) -> String { d.map { String(format: "%02x", $0) }.joined() }

    public static func unhex(_ s: String) -> Data {
        var d = Data(capacity: s.count / 2)
        var it = s.utf8.makeIterator()
        func nib(_ c: UInt8) -> UInt8 { c <= 57 ? c - 48 : (c | 0x20) - 87 }
        while let a = it.next(), let b = it.next() { d.append(nib(a) << 4 | nib(b)) }
        return d
    }

    public static func b64url(_ d: Data) -> String {
        d.base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }

    public static func fromB64url(_ s: String) throws -> Data {
        var t = s.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
        t += String(repeating: "=", count: (4 - t.count % 4) % 4)
        guard let d = Data(base64Encoded: t) else { throw MeshError("bad_base64", s) }
        return d
    }

    static let alphabet = Array("abcdefghijklmnopqrstuvwxyz234567".utf8)

    public static func base32(_ d: Data) -> String {
        var out = [UInt8]()
        var buf: UInt32 = 0, bits = 0
        for b in d {
            buf = (buf << 8) | UInt32(b); bits += 8
            while bits >= 5 { out.append(alphabet[Int((buf >> UInt32(bits - 5)) & 31)]); bits -= 5 }
        }
        if bits > 0 { out.append(alphabet[Int((buf << UInt32(5 - bits)) & 31)]) }
        return String(decoding: out, as: UTF8.self)
    }

    public static func base32Decode(_ s: String) throws -> Data {
        var out = Data()
        var buf: UInt32 = 0, bits = 0
        for c in s.utf8 {
            guard let v = alphabet.firstIndex(of: c) else { throw MeshError("bad_base32", s) }
            buf = (buf << 5) | UInt32(v); bits += 5
            if bits >= 8 { out.append(UInt8((buf >> UInt32(bits - 8)) & 0xff)); bits -= 8 }
        }
        return out
    }

    public static func sha256(_ d: Data) -> Data { Data(SHA256.hash(data: d)) }
    public static func cidOf(_ d: Data) -> String { "pm1" + base32(sha256(d)) }

    public static func isCid(_ s: String?) -> Bool {
        guard let s, s.utf8.count == 55, s.hasPrefix("pm1") else { return false }
        return s.utf8.dropFirst(3).allSatisfy { alphabet.contains($0) }
    }

    public static func nodeIdOf(_ publicKey: String) throws -> String { "pmn" + base32(sha256(try fromB64url(publicKey)).prefix(16)) }

    static let pkcs8Prefix = unhex("302e020100300506032b657004220420")

    public struct Identity {
        let key: Curve25519.Signing.PrivateKey
        public let publicKey: String
        public var seed: Data { key.rawRepresentation }

        public init(seed: Data) throws {
            guard seed.count == 32 else { throw MeshError("bad_key", "seed must be 32 bytes") }
            key = try Curve25519.Signing.PrivateKey(rawRepresentation: seed)
            publicKey = Mesh.b64url(key.publicKey.rawRepresentation)
        }

        public static func generate() -> Identity { try! Identity(seed: Curve25519.Signing.PrivateKey().rawRepresentation) }

        public init(pkcs8: String) throws {
            let d = try Mesh.fromB64url(pkcs8)
            guard d.count == 48, d.prefix(16) == Mesh.pkcs8Prefix else { throw MeshError("bad_key", "not an ed25519 PKCS#8 key") }
            try self.init(seed: d.suffix(32))
        }

        public var pkcs8: String { Mesh.b64url(Mesh.pkcs8Prefix + seed) }

        /// Deterministic (RFC 8032) on Linux/BoringSSL; Apple CryptoKit adds randomness, which still verifies everywhere.
        public func sign(_ data: Data) -> String { Mesh.b64url(try! key.signature(for: data)) }
    }

    public static func verifyBytes(publicKey: String, data: Data, sig: String) -> Bool {
        guard let pk = try? fromB64url(publicKey), let sg = try? fromB64url(sig), pk.count == 32, sg.count == 64,
              let k = try? Curve25519.Signing.PublicKey(rawRepresentation: pk) else { return false }
        return k.isValidSignature(sg, for: data)
    }

    public static func signObject(_ id: Identity, _ body: [String: JSON]) throws -> [String: JSON] {
        var o = body
        o.removeValue(forKey: "sig")
        o["signer"] = .string(id.publicKey)
        o["sig"] = .string(id.sign(try JSON.object(o).canonicalData()))
        return o
    }

    public static func verifyObject(_ v: JSON) -> Bool {
        guard var o = v.object, let signer = o["signer"]?.string, let sig = o["sig"]?.string else { return false }
        o.removeValue(forKey: "sig")
        guard let msg = try? JSON.object(o).canonicalData() else { return false }
        return verifyBytes(publicKey: signer, data: msg, sig: sig)
    }

    public static func randomKey() -> Data { SymmetricKey(size: .bits256).withUnsafeBytes { Data($0) } }

    /// iv (12) | ciphertext | tag (16)
    public static func seal(key: Data, _ plain: Data, aad: Data = Data()) throws -> Data {
        let box = try AES.GCM.seal(plain, using: SymmetricKey(data: key), nonce: AES.GCM.Nonce(), authenticating: aad)
        return box.combined!
    }

    public static func open(key: Data, _ sealed: Data, aad: Data = Data()) throws -> Data {
        do {
            return try AES.GCM.open(try AES.GCM.SealedBox(combined: sealed), using: SymmetricKey(data: key), authenticating: aad)
        } catch {
            throw MeshError("decrypt_failed", "wrong key, data or context")
        }
    }
}
