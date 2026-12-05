import Foundation
import XCTest
@testable import PerqzMesh

/// Needs PM_LIVE_SEED (hex), PM_LIVE_HTTP, PM_LIVE_TCP (see scripts/live-node.sh); skipped otherwise.
final class LiveTests: XCTestCase {
    func testLiveNode() throws {
        let env = ProcessInfo.processInfo.environment
        guard let seed = env["PM_LIVE_SEED"], let http = env["PM_LIVE_HTTP"], let tcp = env["PM_LIVE_TCP"] else {
            throw XCTSkip("PM_LIVE_* not set")
        }
        let me = try Mesh.Identity(seed: Mesh.unhex(seed))
        let client = HTTPMeshClient(peers: [http], identity: me)
        client.replication = 1
        let info = try client.info(http)
        XCTAssertEqual(info["protocol"]?.int, 1)
        var data = Data(count: 300_000)
        for i in 0..<data.count { data[i] = UInt8(truncatingIfNeeded: i &* 31 &+ 7) }
        let key = Mesh.randomKey()
        let file = try Files.add(client, data, key: key)
        XCTAssertEqual(try Files.read(client, file.root, key: key), data)
        let nonce = Files.newNonce()
        XCTAssertEqual(try Files.answerChallenge(try client.get(file.blocks[1])!, nonce: nonce), try client.challenge(http, cid: file.blocks[1], nonce: nonce))
        let g = Logs.genesis(me, name: "swift-live")
        try client.registerLog(g)
        let w = try Logs.Writer(me, genesis: g, key: key)
        let es = [try w.append([Logs.op("k", "a", 1)]), try w.append([Logs.op("k", "b", 2)])]
        XCTAssertEqual(client.pushEntries(try Logs.logId(g), es), 1)
        let state = try Logs.materialize(g, try client.fetchLog(g), key: key)
        XCTAssertEqual(try JSON.object(state.mapValues { .object($0) }).canonical(), "{\"k\":{\"a\":1,\"b\":2}}")
        let t = try TCPMeshClient(tcp, identity: me)
        XCTAssertEqual(try t.call("Info")["nodeId"] as? String, info["nodeId"]?.string)
        let cid = try t.put(Data("swift over tcp".utf8))
        XCTAssertEqual(try t.get(cid), Data("swift over tcp".utf8))
        XCTAssertNil(try t.get(Mesh.cidOf(Data("missing-swift".utf8))))
        XCTAssertEqual(try t.call("GetLog", ["log": try Logs.logId(g)])["length"] as? Int64, 2)
    }
}
