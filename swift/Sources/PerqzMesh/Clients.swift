import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
#if canImport(Glibc)
import Glibc
#elseif canImport(Darwin)
import Darwin
#endif

public enum Requests {
    public static func message(method: String, path: String, ts: String, body: Data) -> String {
        "pm-req:1\n\(method.uppercased())\n\(path)\n\(ts)\n\(Mesh.hex(Mesh.sha256(body)))"
    }

    /// x-pm-key, x-pm-ts, x-pm-sig. nowMs = 0 uses the clock.
    public static func sign(_ id: Mesh.Identity, method: String, path: String, body: Data, nowMs: Int64 = 0) -> [String: String] {
        let ts = String(nowMs == 0 ? Int64(Date().timeIntervalSince1970 * 1000) : nowMs)
        return ["x-pm-key": id.publicKey, "x-pm-ts": ts, "x-pm-sig": id.sign(Data(message(method: method, path: path, ts: ts, body: body).utf8))]
    }
}

/// Writes each block to `replication` nodes; reads from whichever returns the right bytes. Calls block the caller.
public final class HTTPMeshClient: BlockSource, BlockSink {
    public var peers: [String]
    public let identity: Mesh.Identity?
    public var replication = 2
    let session = URLSession(configuration: .ephemeral)

    public init(peers: [String], identity: Mesh.Identity? = nil) {
        self.peers = peers.map { $0.hasSuffix("/") ? String($0.dropLast()) : $0 }
        self.identity = identity
    }

    func send(_ peer: String, _ method: String, _ path: String, body: Data?, signed: Bool, type: String?) throws -> (Int, Data) {
        var req = URLRequest(url: URL(string: peer + path)!, timeoutInterval: 30)
        req.httpMethod = method
        if let body { req.httpBody = body; req.setValue(type, forHTTPHeaderField: "content-type") }
        if signed {
            guard let identity else { throw MeshError("identity_required", "writes need an identity") }
            for (k, v) in Requests.sign(identity, method: method, path: path, body: body ?? Data()) { req.setValue(v, forHTTPHeaderField: k) }
        }
        let done = DispatchSemaphore(value: 0)
        var result: (Int, Data)?
        var failure: Error?
        session.dataTask(with: req) { data, resp, err in
            if let err { failure = err } else { result = ((resp as? HTTPURLResponse)?.statusCode ?? 0, data ?? Data()) }
            done.signal()
        }.resume()
        done.wait()
        if let failure { throw MeshError("network", "\(failure)") }
        return result!
    }

    func json(_ peer: String, _ method: String, _ path: String, _ value: JSON?, signed: Bool) throws -> JSON {
        let (status, body) = try send(peer, method, path, body: try value?.canonicalData(), signed: signed, type: "application/json")
        let v = body.isEmpty ? JSON.object([:]) : try JSON.parse(body)
        if status >= 400 { throw MeshError(v["error"]?.string ?? "http_\(status)", "\(peer): \(v["message"]?.string ?? "")") }
        return v
    }

    public func info(_ peer: String) throws -> JSON { try json(peer, "GET", "/v1/info", nil, signed: false) }

    public func put(_ data: Data) throws -> String {
        let cid = Mesh.cidOf(data)
        var stored = 0
        var errs = [String]()
        for p in peers where stored < replication {
            do {
                let (s, _) = try send(p, "PUT", "/v1/blocks?cid=\(cid)", body: data, signed: true, type: "application/octet-stream")
                if s == 200 { stored += 1 } else { errs.append("\(p): \(s)") }
            } catch { errs.append("\(p): \(error)") }
        }
        if stored == 0 { throw MeshError("store_failed", errs.joined(separator: "; ")) }
        return cid
    }

    public func get(_ cid: String) throws -> Data? {
        for p in peers {
            if let (s, d) = try? send(p, "GET", "/v1/blocks/\(cid)", body: nil, signed: false, type: nil), s == 200, Mesh.cidOf(d) == cid { return d }
        }
        return nil
    }

    public func challenge(_ peer: String, cid: String, nonce: String) throws -> String? {
        try json(peer, "POST", "/v1/challenge", ["cid": .string(cid), "nonce": .string(nonce)], signed: false)["answer"]?.string
    }

    public func runJob(_ peer: String, spec: JSON) throws -> JSON? {
        try json(peer, "POST", "/v1/jobs", ["spec": spec], signed: true)["result"]
    }

    @discardableResult
    public func registerLog(_ genesis: Entry) throws -> Int {
        var ok = 0
        for p in peers { if (try? json(p, "POST", "/v1/logs", ["genesis": .object(genesis)], signed: true)) != nil { ok += 1 } }
        if ok == 0 { throw MeshError("store_failed", "no node accepted the log") }
        return ok
    }

    public func pushEntries(_ logId: String, _ entries: [Entry]) -> Int {
        peers.filter { (try? json($0, "POST", "/v1/logs/\(logId)/entries", ["entries": .array(entries.map { .object($0) })], signed: false)) != nil }.count
    }

    public func fetchLog(_ genesis: Entry) throws -> [Entry] {
        let id = try Logs.logId(genesis)
        var copies = [[Entry]]()
        for p in peers {
            var all = [Entry]()
            var ok = true
            while true {
                guard let batch = (try? json(p, "GET", "/v1/logs/\(id)/entries?since=\(all.count)", nil, signed: false))?["entries"]?.array else {
                    ok = false; break
                }
                all += batch.compactMap { $0.object }
                if batch.count < 1000 { break }
            }
            if ok { copies.append(all) }
        }
        return try Logs.recover(genesis, copies)
    }
}

/// Framed connection to one node ("tcp://host:port") over POSIX sockets.
public final class TCPMeshClient {
    let fd: Int32
    let identity: Mesh.Identity?
    var nextId: Int64 = 1
    let lock = NSLock()

    public init(_ address: String, identity: Mesh.Identity? = nil) throws {
        guard let u = URL(string: address), u.scheme == "tcp", let host = u.host, let port = u.port else {
            throw MeshError("bad_address", "expected tcp://host:port")
        }
        var hints = addrinfo()
        hints.ai_family = AF_UNSPEC
        #if canImport(Glibc)
        hints.ai_socktype = Int32(SOCK_STREAM.rawValue)
        #else
        hints.ai_socktype = SOCK_STREAM
        #endif
        var res: UnsafeMutablePointer<addrinfo>?
        guard getaddrinfo(host, String(port), &hints, &res) == 0, let first = res else { throw MeshError("network", "cannot resolve \(host)") }
        defer { freeaddrinfo(res) }
        var ai: UnsafeMutablePointer<addrinfo>? = first
        var sock: Int32 = -1
        while let a = ai {
            sock = socket(a.pointee.ai_family, a.pointee.ai_socktype, a.pointee.ai_protocol)
            if sock >= 0, connect(sock, a.pointee.ai_addr, a.pointee.ai_addrlen) == 0 { break }
            if sock >= 0 { close(sock); sock = -1 }
            ai = a.pointee.ai_next
        }
        guard sock >= 0 else { throw MeshError("network", "cannot connect to \(address)") }
        fd = sock
        self.identity = identity
    }

    deinit { close(fd) }

    func writeAll(_ d: Data) throws {
        try d.withUnsafeBytes { (p: UnsafeRawBufferPointer) in
            var off = 0
            while off < p.count {
                let n = send(fd, p.baseAddress! + off, p.count - off, 0)
                if n <= 0 { throw MeshError("network", "write failed") }
                off += n
            }
        }
    }

    func readExact(_ count: Int) throws -> Data {
        var buf = [UInt8](repeating: 0, count: count)
        var off = 0
        while off < count {
            let n = buf.withUnsafeMutableBytes { recv(fd, $0.baseAddress! + off, count - off, 0) }
            if n <= 0 { throw MeshError("network", "connection closed") }
            off += n
        }
        return Data(buf)
    }

    public func call(_ method: String, _ request: [String: Any] = [:]) throws -> [String: Any] {
        guard let def = Wire.methods[method] else { throw MeshError("unknown_method", method) }
        lock.lock()
        defer { lock.unlock() }
        let payload = Wire.encode(def.request, request)
        let id = nextId
        nextId += 1
        var frame: [String: Any] = ["id": id, "method": method, "payload": payload]
        if def.write {
            guard let identity else { throw MeshError("identity_required", method) }
            let h = Requests.sign(identity, method: "RPC", path: "/v1/rpc/\(method)", body: payload)
            frame["auth"] = ["key": h["x-pm-key"]!, "ts": Int64(h["x-pm-ts"]!)!, "sig": h["x-pm-sig"]!] as [String: Any]
        }
        let data = Wire.encodeFrame(frame)
        var out = Data()
        Wire.putUvarint(&out, UInt64(data.count))
        out += data
        try writeAll(out)
        while true {
            var len: UInt64 = 0
            var shift: UInt64 = 0
            while true {
                let b = try readExact(1)[0]
                len |= UInt64(b & 0x7f) << shift
                if b & 0x80 == 0 { break }
                shift += 7
            }
            guard len <= 8 * 1024 * 1024 else { throw MeshError("frame_too_large", "\(len)") }
            let reply = try Wire.decodeFrame(try readExact(Int(len)))
            guard reply["response"] as? Bool == true, reply["id"] as? Int64 == id else { continue }
            if let err = reply["error"] as? [String: Any] { throw MeshError(err["code"] as? String ?? "error", err["message"] as? String ?? "") }
            return try Wire.decode(def.response, reply["payload"] as? Data ?? Data())
        }
    }

    public func put(_ data: Data) throws -> String { try call("PutBlock", ["data": data])["cid"] as! String }

    public func get(_ cid: String) throws -> Data? {
        do { return try call("GetBlock", ["cid": cid])["data"] as? Data } catch let e as MeshError where e.code == "not_found" { return nil }
    }
}
