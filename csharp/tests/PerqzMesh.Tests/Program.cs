// Checks Perqz.Mesh against spec/vectors.json, then (when PM_LIVE_* are set) against a running node.
using System.Text;
using Perqz.Mesh;

int passed = 0, failed = 0;
void Check(string name, bool ok) { if (ok) passed++; else { failed++; Console.WriteLine("FAIL " + name); } }
Dictionary<string, object?> O(object? v) => Json.Obj(v);
string S(object? v) => (string)v!;
byte[] H(object? v) => Mesh.Unhex((string)v!);
bool Same(object? a, object? b) => Json.Canonical(a) == Json.Canonical(b);

var path = args.Length > 0 ? args[0] : "../../../spec/vectors.json";
var V = O(Json.Parse(File.ReadAllBytes(path)));

foreach (var c in Json.Arr(V["cid"])) Check("cid", Mesh.CidOf(Mesh.Utf8(S(O(c)["utf8"]))) == S(O(c)["cid"]));
foreach (var c in Json.Arr(V["base32"]))
{
    Check("base32", Mesh.Base32(H(O(c)["hex"])) == S(O(c)["base32"]));
    Check("base32 decode", Mesh.Base32Decode(S(O(c)["base32"])).SequenceEqual(H(O(c)["hex"])));
}
foreach (var c in Json.Arr(V["canonicalJson"])) Check("canonical", Json.Canonical(O(c)["value"]) == S(O(c)["canonical"]));

var iv = O(V["identity"]);
var id = Mesh.Identity.FromSeed(H(iv["seedHex"]));
Check("public key", id.PublicKey == S(iv["publicKey"]));
Check("pkcs8", id.Pkcs8() == S(iv["privateKeyPkcs8"]));
Check("node id", Mesh.NodeIdOf(id.PublicKey) == S(iv["nodeId"]));
Check("from pkcs8", Mesh.Identity.FromPkcs8(S(iv["privateKeyPkcs8"])).PublicKey == id.PublicKey);
var sv = O(V["signature"]);
Check("signature", id.Sign(Mesh.Utf8(S(sv["utf8"]))) == S(sv["sig"]));
var so = O(V["signedObject"]);
Check("signed object valid", Mesh.VerifyObject(so["valid"]));
Check("signed object tampered", !Mesh.VerifyObject(so["tampered"]));
var resign = new Dictionary<string, object?>(O(so["valid"]));
resign.Remove("sig"); resign.Remove("signer");
Check("sign object", S(Mesh.SignObject(id, resign)["sig"]) == S(O(so["valid"])["sig"]));

var se = O(V["seal"]);
Check("open", Encoding.UTF8.GetString(Mesh.Open(H(se["keyHex"]), H(se["sealedHex"]), Mesh.Utf8(S(se["aadUtf8"])))) == S(se["plaintextUtf8"]));
try { Mesh.Open(H(se["keyHex"]), H(se["sealedHex"]), Mesh.Utf8("x")); Check("wrong aad", false); }
catch (MeshException e) { Check("wrong aad", e.Code == "decrypt_failed"); }

var f = O(V["file"]);
var added = Files.AddFile(new MemoryStore(), Mesh.Utf8(S(f["dataUtf8"])), null, (int)(long)f["chunkSize"]!, S(f["name"]), S(f["mime"]));
Check("file root", added.Root == S(f["root"]));
Check("file manifest", Json.Canonical(added.Manifest) == S(f["manifestCanonical"]));
var ef = O(V["encryptedFile"]);
var store = new MemoryStore();
foreach (var hx in O(ef["blocksHex"]).Values) store.Put(H(hx));
Check("encrypted file", Encoding.UTF8.GetString(Files.ReadFile(store, S(ef["root"]), H(ef["keyHex"]))) == S(ef["dataUtf8"]));
var ch = O(V["challenge"]);
Check("challenge", Files.AnswerChallenge(Mesh.Utf8(S(ch["blockUtf8"])), S(ch["nonce"])) == S(ch["answer"]));

var rq = O(V["request"]);
var hd = Clients.SignRequest(id, S(rq["method"]), S(rq["path"]), Mesh.Utf8(S(rq["bodyUtf8"])), long.Parse(S(rq["ts"])));
Check("request headers", Same(hd, rq["headers"]));

var j = O(V["job"]);
Check("job id", Mesh.CidOf(Json.CanonicalBytes(j["spec"])) == S(j["jobId"]));
Check("module id", Mesh.CidOf(H(j["moduleHex"])) == S(O(j["spec"])["module"]));

var l = O(V["log"]);
var g = O(l["genesis"]);
Check("log id", Logs.LogIdOf(g) == S(l["logId"]));
var entries = Json.Arr(l["entries"]).Select(O).ToList();
var ids = Json.Arr(l["entryIds"]);
for (int i = 0; i < entries.Count; i++) Check("entry id", Logs.EntryIdOf(entries[i]) == S(ids[i]));
Check("state", Same(Logs.Materialize(g, entries, H(l["keyHex"])), l["state"]));
var tampered = entries.ToList();
tampered[0] = new Dictionary<string, object?>(entries[0]) { ["ts"] = 1L };
Check("recover", Logs.Recover(g, [tampered, entries.Take(2)]).Count == 2);
var key = Mesh.RandomKey();
var g2 = Logs.Genesis(id, "csharp");
var w = new Logs.Writer(id, g2, key);
var e1 = w.Append([Logs.Op("t", "a", 1L)]);
var e2 = w.Append([Logs.Op("t", "a", null), Logs.Op("t", "b", "x")]);
Check("writer", Json.Canonical(Logs.Materialize(g2, [e1, e2], key)) == "{\"t\":{\"b\":\"x\"}}");

var pb = O(V["protobuf"]);
var pr = O(pb["putBlockRequest"]);
Check("PutBlockRequest", Mesh.Hex(Wire.Encode(Wire.Methods["PutBlock"].Request, new Dictionary<string, object?> { ["data"] = H(pr["dataHex"]), ["expectedCid"] = pr["expectedCid"] })) == S(pr["hex"]));
var ir = O(pb["infoResponse"]);
Check("InfoResponse", Mesh.Hex(Wire.Encode(Wire.Methods["Info"].Response, O(ir["message"]))) == S(ir["hex"]));
var back = Wire.Decode(Wire.Methods["Info"].Response, H(ir["hex"]));
Check("InfoResponse decode", S(back["nodeId"]) == S(O(ir["message"])["nodeId"]) && back["logs"] is true && back["protocol"] is 1L);
var fr = O(pb["frame"]);
var frame = new Dictionary<string, object?> { ["id"] = 7L, ["method"] = "PutBlock", ["payload"] = H(fr["payloadHex"]), ["auth"] = O(fr["auth"]) };
Check("Frame", Mesh.Hex(Wire.EncodeFrame(frame)) == S(fr["hex"]));
var df = Wire.DecodeFrame(H(fr["hex"]));
Check("Frame decode", S(df["method"]) == "PutBlock" && (long)O(df["auth"])["ts"]! == (long)O(fr["auth"])["ts"]! && ((byte[])df["payload"]!).SequenceEqual(H(fr["payloadHex"])));
var ra = O(pb["rpcAuth"]);
Check("rpc auth", Same(Clients.SignRequest(id, "RPC", S(ra["path"]), H(ra["payloadHex"]), long.Parse(S(ra["ts"]))), ra["headers"]));

Console.WriteLine($"vectors: {passed} passed, {failed} failed");
if (failed > 0) return 1;

var seed = Environment.GetEnvironmentVariable("PM_LIVE_SEED");
var httpUrl = Environment.GetEnvironmentVariable("PM_LIVE_HTTP");
var tcpUrl = Environment.GetEnvironmentVariable("PM_LIVE_TCP");
if (seed == null || httpUrl == null || tcpUrl == null) { Console.WriteLine("live: skipped (PM_LIVE_* not set)"); return 0; }

void Must(bool ok, string what) { if (!ok) throw new Exception("live: " + what); }
var me = Mesh.Identity.FromSeed(Mesh.Unhex(seed));
var client = new HttpMeshClient([httpUrl], me) { Replication = 1 };
var info = client.Info(httpUrl);
Must(info["protocol"] is 1L, "info");
var data = new byte[300_000];
new Random(1).NextBytes(data);
var fk = Mesh.RandomKey();
var file = Files.AddFile(client, data, fk);
Must(Files.ReadFile(client, file.Root, fk).SequenceEqual(data), "http file round trip");
var nonce = Files.NewNonce();
Must(Files.AnswerChallenge(client.Get(file.Blocks[1])!, nonce) == client.Challenge(httpUrl, file.Blocks[1], nonce), "challenge");
var lg = Logs.Genesis(me, "csharp-live");
client.RegisterLog(lg);
var lw = new Logs.Writer(me, lg, fk);
var es = new[] { lw.Append([Logs.Op("k", "a", 1L)]), lw.Append([Logs.Op("k", "b", 2L)]) };
Must(client.PushEntries(Logs.LogIdOf(lg), es) == 1, "push");
Must(Json.Canonical(Logs.Materialize(lg, client.FetchLog(lg), fk)) == "{\"k\":{\"a\":1,\"b\":2}}", "log");
using (var t = new TcpMeshClient(tcpUrl, me))
{
    Must(S(t.Call("Info")["nodeId"]) == S(info["nodeId"]), "tcp info");
    var cid = t.Put(Mesh.Utf8("csharp over tcp"));
    Must(Encoding.UTF8.GetString(t.Get(cid)!) == "csharp over tcp", "tcp block");
    Must(t.Get(Mesh.CidOf(Mesh.Utf8("missing-csharp"))) == null, "missing");
    Must(t.Call("GetLog", new Dictionary<string, object?> { ["log"] = Logs.LogIdOf(lg) })["length"] is 2L, "tcp log");
}
Console.WriteLine("live: ok");
return 0;
