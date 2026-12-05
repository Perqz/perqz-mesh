using System.Net.Http.Headers;
using System.Net.Sockets;

namespace Perqz.Mesh;

/// <summary>Clients for mesh nodes over HTTP (spec 10) and TCP frames (spec 11.1).</summary>
public static class Clients
{
    public static string RequestMessage(string method, string path, string ts, byte[] body) =>
        $"pm-req:1\n{method.ToUpperInvariant()}\n{path}\n{ts}\n{Mesh.Hex(Mesh.Sha256(body))}";

    /// <summary>x-pm-key, x-pm-ts, x-pm-sig. nowMs = 0 uses the clock.</summary>
    public static Dictionary<string, string> SignRequest(Mesh.Identity id, string method, string path, byte[] body, long nowMs = 0)
    {
        var ts = (nowMs == 0 ? DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() : nowMs).ToString();
        return new() { ["x-pm-key"] = id.PublicKey, ["x-pm-ts"] = ts, ["x-pm-sig"] = id.Sign(Mesh.Utf8(RequestMessage(method, path, ts, body))) };
    }
}

/// <summary>Writes each block to Replication nodes; reads from whichever returns the right bytes.</summary>
public sealed class HttpMeshClient(IEnumerable<string> peers, Mesh.Identity? identity = null) : IBlockSource, IBlockSink
{
    public List<string> Peers { get; } = peers.Select(p => p.TrimEnd('/')).ToList();
    public int Replication { get; set; } = 2;
    static readonly HttpClient http = new() { Timeout = TimeSpan.FromSeconds(30) };

    HttpResponseMessage Send(string peer, HttpMethod method, string path, byte[]? body, bool signed, string? ctype)
    {
        var req = new HttpRequestMessage(method, peer + path);
        if (body != null)
        {
            req.Content = new ByteArrayContent(body);
            req.Content.Headers.ContentType = new MediaTypeHeaderValue(ctype!);
        }
        if (signed)
        {
            if (identity == null) throw new MeshException("identity_required", "writes need an identity");
            foreach (var (k, v) in Clients.SignRequest(identity, method.Method, path, body ?? [])) req.Headers.TryAddWithoutValidation(k, v);
        }
        return http.Send(req);
    }

    object? JsonCall(string peer, HttpMethod method, string path, object? value, bool signed)
    {
        try
        {
            using var r = Send(peer, method, path, value == null ? null : Json.CanonicalBytes(value), signed, "application/json");
            var body = r.Content.ReadAsByteArrayAsync().GetAwaiter().GetResult();
            var v = body.Length == 0 ? new Dictionary<string, object?>() : Json.Parse(body);
            if ((int)r.StatusCode >= 400)
            {
                var m = v as Dictionary<string, object?> ?? new();
                throw new MeshException(m.GetValueOrDefault("error") as string ?? $"http_{(int)r.StatusCode}", $"{peer}: {m.GetValueOrDefault("message")}");
            }
            return v;
        }
        catch (HttpRequestException e) { throw new MeshException("network", e.Message); }
    }

    public Dictionary<string, object?> Info(string peer) => Json.Obj(JsonCall(peer, HttpMethod.Get, "/v1/info", null, false));

    public string Put(byte[] data)
    {
        var cid = Mesh.CidOf(data);
        int stored = 0;
        var errs = new List<string>();
        foreach (var p in Peers)
        {
            if (stored >= Replication) break;
            try
            {
                using var r = Send(p, HttpMethod.Put, "/v1/blocks?cid=" + cid, data, true, "application/octet-stream");
                if (r.IsSuccessStatusCode) stored++; else errs.Add($"{p}: {(int)r.StatusCode}");
            }
            catch (HttpRequestException e) { errs.Add($"{p}: {e.Message}"); }
        }
        if (stored == 0) throw new MeshException("store_failed", string.Join("; ", errs));
        return cid;
    }

    public byte[]? Get(string cid)
    {
        foreach (var p in Peers)
        {
            try
            {
                using var r = Send(p, HttpMethod.Get, "/v1/blocks/" + cid, null, false, null);
                if (!r.IsSuccessStatusCode) continue;
                var b = r.Content.ReadAsByteArrayAsync().GetAwaiter().GetResult();
                if (Mesh.CidOf(b) == cid) return b;
            }
            catch (HttpRequestException) { }
        }
        return null;
    }

    public string Challenge(string peer, string cid, string nonce) =>
        (string)Json.Obj(JsonCall(peer, HttpMethod.Post, "/v1/challenge", new Dictionary<string, object?> { ["cid"] = cid, ["nonce"] = nonce }, false))["answer"]!;

    public Dictionary<string, object?> RunJob(string peer, Dictionary<string, object?> spec) =>
        Json.Obj(Json.Obj(JsonCall(peer, HttpMethod.Post, "/v1/jobs", new Dictionary<string, object?> { ["spec"] = spec }, true))["result"]);

    public int RegisterLog(Dictionary<string, object?> genesis)
    {
        int ok = 0;
        foreach (var p in Peers)
        {
            try { JsonCall(p, HttpMethod.Post, "/v1/logs", new Dictionary<string, object?> { ["genesis"] = genesis }, true); ok++; }
            catch (MeshException) { }
        }
        return ok > 0 ? ok : throw new MeshException("store_failed", "no node accepted the log");
    }

    public int PushEntries(string logId, IEnumerable<Dictionary<string, object?>> entries)
    {
        int n = 0;
        var list = entries.ToList();
        foreach (var p in Peers)
        {
            try { JsonCall(p, HttpMethod.Post, $"/v1/logs/{logId}/entries", new Dictionary<string, object?> { ["entries"] = list }, false); n++; }
            catch (MeshException) { }
        }
        return n;
    }

    public List<Dictionary<string, object?>> FetchLog(Dictionary<string, object?> genesis)
    {
        var id = Logs.LogIdOf(genesis);
        var copies = new List<List<Dictionary<string, object?>>>();
        foreach (var p in Peers)
        {
            try
            {
                var all = new List<Dictionary<string, object?>>();
                while (true)
                {
                    var batch = Json.Arr(Json.Obj(JsonCall(p, HttpMethod.Get, $"/v1/logs/{id}/entries?since={all.Count}", null, false))["entries"]);
                    all.AddRange(batch.Select(Json.Obj));
                    if (batch.Count < 1000) break;
                }
                copies.Add(all);
            }
            catch (MeshException) { }
        }
        return Logs.Recover(genesis, copies);
    }
}

/// <summary>Framed connection to one node ("tcp://host:port").</summary>
public sealed class TcpMeshClient : IDisposable
{
    readonly TcpClient tcp;
    readonly NetworkStream stream;
    readonly Mesh.Identity? identity;
    ulong nextId = 1;
    readonly object gate = new();

    public TcpMeshClient(string address, Mesh.Identity? identity = null)
    {
        var u = new Uri(address);
        if (u.Scheme != "tcp") throw new MeshException("bad_address", "expected tcp://host:port");
        try { tcp = new TcpClient(u.Host, u.Port) { NoDelay = true, ReceiveTimeout = 30_000 }; }
        catch (SocketException e) { throw new MeshException("network", e.Message); }
        stream = tcp.GetStream();
        this.identity = identity;
    }

    byte ReadByte() { int b = stream.ReadByte(); return b < 0 ? throw new MeshException("network", "connection closed") : (byte)b; }

    public Dictionary<string, object?> Call(string method, IReadOnlyDictionary<string, object?>? request = null)
    {
        if (!Wire.Methods.TryGetValue(method, out var def)) throw new MeshException("unknown_method", method);
        lock (gate)
        {
            var payload = Wire.Encode(def.Request, request ?? new Dictionary<string, object?>());
            var id = nextId++;
            var frame = new Dictionary<string, object?> { ["id"] = (long)id, ["method"] = method, ["payload"] = payload };
            if (def.Write)
            {
                if (identity == null) throw new MeshException("identity_required", method);
                var h = Clients.SignRequest(identity, "RPC", "/v1/rpc/" + method, payload);
                frame["auth"] = new Dictionary<string, object?> { ["key"] = h["x-pm-key"], ["ts"] = long.Parse(h["x-pm-ts"]), ["sig"] = h["x-pm-sig"] };
            }
            var data = Wire.EncodeFrame(frame);
            using (var ms = new MemoryStream())
            {
                Wire.PutUvarint(ms, (ulong)data.Length);
                ms.Write(data);
                stream.Write(ms.ToArray());
            }
            while (true)
            {
                ulong len = 0;
                for (int shift = 0; ; shift += 7)
                {
                    var b = ReadByte();
                    len |= (ulong)(b & 0x7f) << shift;
                    if ((b & 0x80) == 0) break;
                }
                if (len > 8 * 1024 * 1024) throw new MeshException("frame_too_large", len.ToString());
                var buf = new byte[len];
                stream.ReadExactly(buf);
                var reply = Wire.DecodeFrame(buf);
                if (reply["response"] is not true || (long)reply["id"]! != (long)id) continue;
                if (reply.GetValueOrDefault("error") is Dictionary<string, object?> err) throw new MeshException((string)err["code"]!, (string)err["message"]!);
                return Wire.Decode(def.Response, (byte[])reply["payload"]!);
            }
        }
    }

    public string Put(byte[] data) => (string)Call("PutBlock", new Dictionary<string, object?> { ["data"] = data })["cid"]!;

    public byte[]? Get(string cid)
    {
        try { return (byte[])Call("GetBlock", new Dictionary<string, object?> { ["cid"] = cid })["data"]!; }
        catch (MeshException e) when (e.Code == "not_found") { return null; }
    }

    public void Dispose() => tcp.Dispose();
}
