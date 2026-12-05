import Foundation
import XCTest
@testable import PerqzMesh

final class VectorsTests: XCTestCase {
    static let V: JSON = {
        let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("../../../spec/vectors.json").standardized
        return try! JSON.parse(try! Data(contentsOf: url))
    }()

    var V: JSON { Self.V }
    func h(_ j: JSON?) -> Data { Mesh.unhex(j!.string!) }
    func s(_ j: JSON?) -> String { j!.string! }
    var id: Mesh.Identity { try! Mesh.Identity(seed: h(V["identity"]?["seedHex"])) }

    func testCidBase32Canonical() throws {
        for c in V["cid"]!.array! { XCTAssertEqual(Mesh.cidOf(Data(s(c["utf8"]).utf8)), s(c["cid"])) }
        for c in V["base32"]!.array! {
            XCTAssertEqual(Mesh.base32(h(c["hex"])), s(c["base32"]))
            XCTAssertEqual(try Mesh.base32Decode(s(c["base32"])), h(c["hex"]))
        }
        for c in V["canonicalJson"]!.array! { XCTAssertEqual(try c["value"]!.canonical(), s(c["canonical"])) }
    }

    func testIdentityAndSignatures() throws {
        let iv = V["identity"]!
        XCTAssertEqual(id.publicKey, s(iv["publicKey"]))
        XCTAssertEqual(id.pkcs8, s(iv["privateKeyPkcs8"]))
        XCTAssertEqual(try Mesh.nodeIdOf(id.publicKey), s(iv["nodeId"]))
        XCTAssertEqual(try Mesh.Identity(pkcs8: s(iv["privateKeyPkcs8"])).publicKey, id.publicKey)
        let sv = V["signature"]!
        XCTAssertTrue(Mesh.verifyBytes(publicKey: id.publicKey, data: Data(s(sv["utf8"]).utf8), sig: s(sv["sig"])))
        XCTAssertTrue(Mesh.verifyObject(V["signedObject"]!["valid"]!))
        XCTAssertFalse(Mesh.verifyObject(V["signedObject"]!["tampered"]!))
        var body = V["signedObject"]!["valid"]!.object!
        body.removeValue(forKey: "sig"); body.removeValue(forKey: "signer")
        let signed = try Mesh.signObject(id, body)
        XCTAssertTrue(Mesh.verifyObject(.object(signed)))
        #if os(Linux)
        // BoringSSL signs deterministically (RFC 8032); Apple CryptoKit adds randomness.
        XCTAssertEqual(id.sign(Data(s(sv["utf8"]).utf8)), s(sv["sig"]))
        XCTAssertEqual(signed["sig"], V["signedObject"]!["valid"]!["sig"])
        #endif
    }

    func testSeal() throws {
        let se = V["seal"]!
        XCTAssertEqual(String(decoding: try Mesh.open(key: h(se["keyHex"]), h(se["sealedHex"]), aad: Data(s(se["aadUtf8"]).utf8)), as: UTF8.self),
                       s(se["plaintextUtf8"]))
        XCTAssertThrowsError(try Mesh.open(key: h(se["keyHex"]), h(se["sealedHex"]), aad: Data("x".utf8))) {
            XCTAssertEqual(($0 as? MeshError)?.code, "decrypt_failed")
        }
    }

    func testFilesAndProofs() throws {
        let f = V["file"]!
        let added = try Files.add(MemoryStore(), Data(s(f["dataUtf8"]).utf8), chunkSize: Int(f["chunkSize"]!.int!), name: s(f["name"]), mime: s(f["mime"]))
        XCTAssertEqual(added.root, s(f["root"]))
        XCTAssertEqual(try JSON.object(added.manifest).canonical(), s(f["manifestCanonical"]))
        let ef = V["encryptedFile"]!
        let store = MemoryStore()
        for (_, hx) in ef["blocksHex"]!.object! { _ = store.put(h(hx)) }
        XCTAssertEqual(String(decoding: try Files.read(store, s(ef["root"]), key: h(ef["keyHex"])), as: UTF8.self), s(ef["dataUtf8"]))
        let c = V["challenge"]!
        XCTAssertEqual(try Files.answerChallenge(Data(s(c["blockUtf8"]).utf8), nonce: s(c["nonce"])), s(c["answer"]))
        let j = V["job"]!
        XCTAssertEqual(Mesh.cidOf(try j["spec"]!.canonicalData()), s(j["jobId"]))
        XCTAssertEqual(Mesh.cidOf(h(j["moduleHex"])), s(j["spec"]?["module"]))
    }

    func testRequestSigning() throws {
        let r = V["request"]!
        XCTAssertEqual(Requests.message(method: s(r["method"]), path: s(r["path"]), ts: s(r["ts"]), body: Data(s(r["bodyUtf8"]).utf8)), s(r["message"]))
        #if os(Linux)
        let got = Requests.sign(id, method: s(r["method"]), path: s(r["path"]), body: Data(s(r["bodyUtf8"]).utf8), nowMs: Int64(s(r["ts"]))!)
        XCTAssertEqual(got, r["headers"]!.object!.mapValues { $0.string! })
        let ra = V["protobuf"]!["rpcAuth"]!
        XCTAssertEqual(Requests.sign(id, method: "RPC", path: s(ra["path"]), body: h(ra["payloadHex"]), nowMs: Int64(s(ra["ts"]))!),
                       ra["headers"]!.object!.mapValues { $0.string! })
        #endif
    }

    func testLog() throws {
        let l = V["log"]!
        let g = l["genesis"]!.object!
        XCTAssertEqual(try Logs.logId(g), s(l["logId"]))
        let entries = l["entries"]!.array!.map { $0.object! }
        for (i, e) in entries.enumerated() { XCTAssertEqual(try Logs.entryId(e), l["entryIds"]!.array![i].string!) }
        let state = try Logs.materialize(g, entries, key: h(l["keyHex"]))
        XCTAssertEqual(try JSON.object(state.mapValues { .object($0) }).canonical(), try l["state"]!.canonical())
        var tampered = entries
        tampered[0]["ts"] = 1
        XCTAssertEqual(try Logs.recover(g, [tampered, Array(entries.prefix(2))]).count, 2)
        let key = Mesh.randomKey()
        let g2 = Logs.genesis(id, name: "swift")
        let w = try Logs.Writer(id, genesis: g2, key: key)
        let e1 = try w.append([Logs.op("t", "a", 1)])
        let e2 = try w.append([Logs.op("t", "a", nil), Logs.op("t", "b", "x")])
        XCTAssertEqual(try JSON.object(try Logs.materialize(g2, [e1, e2], key: key).mapValues { .object($0) }).canonical(), "{\"t\":{\"b\":\"x\"}}")
    }

    func testProtobuf() throws {
        let p = V["protobuf"]!
        let pb = p["putBlockRequest"]!
        XCTAssertEqual(Mesh.hex(Wire.encode(Wire.methods["PutBlock"]!.request, ["data": h(pb["dataHex"]), "expectedCid": s(pb["expectedCid"])])), s(pb["hex"]))
        let ir = p["infoResponse"]!
        XCTAssertEqual(Mesh.hex(Wire.encode(Wire.methods["Info"]!.response, ir["message"]!.object!)), s(ir["hex"]))
        let back = try Wire.decode(Wire.methods["Info"]!.response, h(ir["hex"]))
        XCTAssertEqual(back["nodeId"] as? String, s(ir["message"]?["nodeId"]))
        XCTAssertEqual(back["logs"] as? Bool, true)
        XCTAssertEqual(back["protocol"] as? Int64, 1)
        let f = p["frame"]!
        let auth: [String: Any] = ["key": s(f["auth"]?["key"]), "ts": f["auth"]!["ts"]!.int!, "sig": s(f["auth"]?["sig"])]
        XCTAssertEqual(Mesh.hex(Wire.encodeFrame(["id": Int64(7), "method": "PutBlock", "payload": h(f["payloadHex"]), "auth": auth])), s(f["hex"]))
        let df = try Wire.decodeFrame(h(f["hex"]))
        XCTAssertEqual(df["method"] as? String, "PutBlock")
        XCTAssertEqual((df["auth"] as? [String: Any])?["ts"] as? Int64, f["auth"]!["ts"]!.int!)
        XCTAssertEqual(df["payload"] as? Data, h(f["payloadHex"]))
    }
}
