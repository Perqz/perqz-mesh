package in.perqz.mesh;

import java.nio.file.Path;
import java.util.*;

/** Checks the library against spec/vectors.json. Run: java -cp out in.perqz.mesh.VectorsTest [path] */
public final class VectorsTest {
  static int failed = 0, passed = 0;

  static void check(String name, boolean ok) {
    if (ok) passed++;
    else {
      failed++;
      System.out.println("FAIL " + name);
    }
  }

  static Map<String, Object> o(Object v) { return Json.obj(v); }
  static String s(Object v) { return (String) v; }
  static byte[] h(Object v) { return Mesh.unhex((String) v); }

  public static void main(String[] args) throws Exception {
    Path p = Path.of(args.length > 0 ? args[0] : "../spec/vectors.json");
    Map<String, Object> V = o(Json.parse(java.nio.file.Files.readAllBytes(p)));

    for (Object c : Json.arr(V.get("cid"))) check("cid", Mesh.cidOf(Mesh.utf8(s(o(c).get("utf8")))).equals(o(c).get("cid")));
    for (Object c : Json.arr(V.get("base32"))) {
      check("base32", Mesh.base32(h(o(c).get("hex"))).equals(o(c).get("base32")));
      check("base32 decode", Arrays.equals(Mesh.base32Decode(s(o(c).get("base32"))), h(o(c).get("hex"))));
    }
    for (Object c : Json.arr(V.get("canonicalJson"))) check("canonical", Json.canonical(o(c).get("value")).equals(o(c).get("canonical")));

    Map<String, Object> iv = o(V.get("identity"));
    Mesh.Identity id = Mesh.Identity.fromSeed(h(iv.get("seedHex")));
    check("public key", id.publicKey.equals(iv.get("publicKey")));
    check("pkcs8", id.pkcs8().equals(iv.get("privateKeyPkcs8")));
    check("node id", Mesh.nodeIdOf(id.publicKey).equals(iv.get("nodeId")));
    check("from pkcs8", Mesh.Identity.fromPkcs8(s(iv.get("privateKeyPkcs8"))).publicKey.equals(id.publicKey));
    Map<String, Object> sv = o(V.get("signature"));
    check("signature", id.sign(Mesh.utf8(s(sv.get("utf8")))).equals(sv.get("sig")));
    Map<String, Object> so = o(V.get("signedObject"));
    check("signed object valid", Mesh.verifyObject(so.get("valid")));
    check("signed object tampered", !Mesh.verifyObject(so.get("tampered")));
    Map<String, Object> resign = new LinkedHashMap<>(o(so.get("valid")));
    resign.remove("sig");
    resign.remove("signer");
    check("sign object", Mesh.signObject(id, resign).get("sig").equals(o(so.get("valid")).get("sig")));

    Map<String, Object> se = o(V.get("seal"));
    check("open", new String(Mesh.open(h(se.get("keyHex")), h(se.get("sealedHex")), Mesh.utf8(s(se.get("aadUtf8")))), "UTF-8").equals(se.get("plaintextUtf8")));
    try {
      Mesh.open(h(se.get("keyHex")), h(se.get("sealedHex")), Mesh.utf8("x"));
      check("wrong aad", false);
    } catch (MeshException e) {
      check("wrong aad", e.code.equals("decrypt_failed"));
    }

    Map<String, Object> f = o(V.get("file"));
    Files.Added added = Files.addFile(new Files.MemoryStore(), Mesh.utf8(s(f.get("dataUtf8"))), ((Number) f.get("chunkSize")).intValue(), null, s(f.get("name")), s(f.get("mime")));
    check("file root", added.root.equals(f.get("root")));
    check("file manifest", Json.canonical(added.manifest).equals(f.get("manifestCanonical")));
    Map<String, Object> ef = o(V.get("encryptedFile"));
    Files.MemoryStore store = new Files.MemoryStore();
    for (Object hx : o(ef.get("blocksHex")).values()) store.put(h(hx));
    check("encrypted file", new String(Files.readFile(store, s(ef.get("root")), h(ef.get("keyHex"))), "UTF-8").equals(ef.get("dataUtf8")));
    Map<String, Object> ch = o(V.get("challenge"));
    check("challenge", Files.answerChallenge(Mesh.utf8(s(ch.get("blockUtf8"))), s(ch.get("nonce"))).equals(ch.get("answer")));

    Map<String, Object> rq = o(V.get("request"));
    Map<String, String> hd = Clients.signRequest(id, s(rq.get("method")), s(rq.get("path")), Mesh.utf8(s(rq.get("bodyUtf8"))), Long.parseLong(s(rq.get("ts"))));
    check("request headers", hd.equals(o(rq.get("headers"))));

    Map<String, Object> j = o(V.get("job"));
    check("job id", Mesh.cidOf(Json.canonicalBytes(j.get("spec"))).equals(j.get("jobId")));
    check("module id", Mesh.cidOf(h(j.get("moduleHex"))).equals(o(j.get("spec")).get("module")));

    Map<String, Object> l = o(V.get("log"));
    Map<String, Object> g = o(l.get("genesis"));
    check("log id", Logs.logIdOf(g).equals(l.get("logId")));
    List<Map<String, Object>> entries = new ArrayList<>();
    List<Object> ids = Json.arr(l.get("entryIds"));
    for (int i = 0; i < Json.arr(l.get("entries")).size(); i++) {
      Map<String, Object> e = o(Json.arr(l.get("entries")).get(i));
      entries.add(e);
      check("entry id", Logs.entryIdOf(e).equals(ids.get(i)));
    }
    check("state", Json.canonical(Logs.materialize(g, entries, h(l.get("keyHex")))).equals(Json.canonical(l.get("state"))));
    List<Map<String, Object>> tampered = new ArrayList<>(entries);
    Map<String, Object> t0 = new LinkedHashMap<>(entries.get(0));
    t0.put("ts", 1L);
    tampered.set(0, t0);
    check("recover", Logs.recover(g, List.of(tampered, entries.subList(0, 2))).size() == 2);
    // own writer round trip
    byte[] key = Mesh.randomKey();
    Map<String, Object> g2 = Logs.genesis(id, "java");
    Logs.Writer w = new Logs.Writer(id, g2, key, null);
    Map<String, Object> e1 = w.append(List.of(Logs.op("t", "a", 1L)));
    Map<String, Object> e2 = w.append(List.of(Logs.op("t", "a", null), Logs.op("t", "b", "x")));
    check("writer", Json.canonical(Logs.materialize(g2, List.of(e1, e2), key)).equals("{\"t\":{\"b\":\"x\"}}"));

    Map<String, Object> pb = o(V.get("protobuf"));
    Map<String, Object> pr = o(pb.get("putBlockRequest"));
    check("PutBlockRequest", Mesh.hex(Wire.encode(Wire.METHODS.get("PutBlock").request(), Map.of("data", h(pr.get("dataHex")), "expectedCid", pr.get("expectedCid")))).equals(pr.get("hex")));
    Map<String, Object> ir = o(pb.get("infoResponse"));
    check("InfoResponse", Mesh.hex(Wire.encode(Wire.METHODS.get("Info").response(), o(ir.get("message")))).equals(ir.get("hex")));
    Map<String, Object> back = Wire.decode(Wire.METHODS.get("Info").response(), h(ir.get("hex")));
    check("InfoResponse decode", back.get("nodeId").equals(o(ir.get("message")).get("nodeId")) && Boolean.TRUE.equals(back.get("logs")) && Long.valueOf(1).equals(back.get("protocol")));
    Map<String, Object> fr = o(pb.get("frame"));
    Map<String, Object> au = o(fr.get("auth"));
    Map<String, Object> frame = new LinkedHashMap<>();
    frame.put("id", 7L);
    frame.put("method", "PutBlock");
    frame.put("payload", h(fr.get("payloadHex")));
    frame.put("auth", au);
    check("Frame", Mesh.hex(Wire.encodeFrame(frame)).equals(fr.get("hex")));
    Map<String, Object> df = Wire.decodeFrame(h(fr.get("hex")));
    check("Frame decode", df.get("method").equals("PutBlock") && o(df.get("auth")).get("ts").equals(au.get("ts")) && Arrays.equals((byte[]) df.get("payload"), h(fr.get("payloadHex"))));
    Map<String, Object> ra = o(pb.get("rpcAuth"));
    check("rpc auth", Clients.signRequest(id, "RPC", s(ra.get("path")), h(ra.get("payloadHex")), Long.parseLong(s(ra.get("ts")))).equals(o(ra.get("headers"))));

    Map<String, Object> ac = o(V.get("accel"));
    check("accel capability sig", Mesh.verifyObject(ac.get("capability")));
    check("accel job id", Mesh.cidOf(Json.canonicalBytes(ac.get("spec"))).equals(ac.get("jobId")));

    System.out.println(passed + " passed, " + failed + " failed");
    if (failed > 0) System.exit(1);
  }
}
