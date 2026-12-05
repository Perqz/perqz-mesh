package in.perqz.mesh;

import java.util.*;

/** Talks to a running node; needs PM_LIVE_SEED (hex), PM_LIVE_HTTP, PM_LIVE_TCP. Skips when unset. */
public final class LiveTest {
  public static void main(String[] args) throws Exception {
    String seed = System.getenv("PM_LIVE_SEED"), http = System.getenv("PM_LIVE_HTTP"), tcp = System.getenv("PM_LIVE_TCP");
    if (seed == null || http == null || tcp == null) {
      System.out.println("skipped (PM_LIVE_* not set)");
      return;
    }
    Mesh.Identity id = Mesh.Identity.fromSeed(Mesh.unhex(seed));
    Clients.Http c = new Clients.Http(List.of(http), id);
    c.replication = 1;
    Map<String, Object> info = c.info(http);
    if (!Long.valueOf(1).equals(info.get("protocol"))) throw new AssertionError("info " + info);

    byte[] data = new byte[300_000];
    new Random(1).nextBytes(data);
    byte[] key = Mesh.randomKey();
    Files.Added a = Files.addFile(c, data, key);
    if (!Arrays.equals(Files.readFile(c, a.root, key), data)) throw new AssertionError("http file round trip");
    byte[] block = c.get(a.blocks.get(1));
    String nonce = Files.newNonce();
    if (!Files.answerChallenge(block, nonce).equals(c.challenge(http, a.blocks.get(1), nonce))) throw new AssertionError("challenge");

    Map<String, Object> g = Logs.genesis(id, "java-live");
    c.registerLog(g);
    Logs.Writer w = new Logs.Writer(id, g, key, null);
    List<Map<String, Object>> es = List.of(w.append(List.of(Logs.op("k", "a", 1L))), w.append(List.of(Logs.op("k", "b", 2L))));
    if (c.pushEntries(Logs.logIdOf(g), es) != 1) throw new AssertionError("push");
    if (!Json.canonical(Logs.materialize(g, c.fetchLog(g), key)).equals("{\"k\":{\"a\":1,\"b\":2}}")) throw new AssertionError("log");

    try (Clients.Tcp t = new Clients.Tcp(tcp, id)) {
      Map<String, Object> ti = t.call("Info", null);
      if (!info.get("nodeId").equals(ti.get("nodeId"))) throw new AssertionError("tcp info");
      String cid = t.put(Mesh.utf8("java over tcp"));
      if (!new String(t.get(cid), "UTF-8").equals("java over tcp")) throw new AssertionError("tcp block");
      if (t.get(Mesh.cidOf(Mesh.utf8("missing-java"))) != null) throw new AssertionError("missing");
      Map<String, Object> gl = t.call("GetLog", Map.of("log", Logs.logIdOf(g)));
      if (!Long.valueOf(2).equals(gl.get("length"))) throw new AssertionError("tcp log " + gl);
    }
    System.out.println("live ok");
  }
}
