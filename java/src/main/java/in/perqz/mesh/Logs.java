package in.perqz.mesh;

import java.util.*;

/** Single-writer encrypted logs (spec 8). Genesis and entries are JSON maps. */
public final class Logs {
  private Logs() {}

  public static String logIdOf(Map<String, Object> genesis) {
    return Mesh.cidOf(Json.canonicalBytes(genesis));
  }

  public static String entryIdOf(Map<String, Object> entry) {
    return Mesh.cidOf(Json.canonicalBytes(entry));
  }

  static byte[] aad(String logId, long seq) {
    return Mesh.utf8("pm-log:" + logId + ":" + seq);
  }

  static Long num(Object o) {
    return o instanceof Number ? ((Number) o).longValue() : null;
  }

  public static Map<String, Object> genesis(Mesh.Identity writer, String name) {
    Map<String, Object> g = new LinkedHashMap<>();
    g.put("v", 1L);
    g.put("type", "pm-log");
    g.put("name", name);
    g.put("writer", writer.publicKey);
    g.put("created", System.currentTimeMillis());
    return g;
  }

  /** null when entry validly follows prev (null for the first), else an error code. */
  public static String checkEntry(Map<String, Object> genesis, Map<String, Object> e, Map<String, Object> prev) {
    if (!Long.valueOf(1).equals(num(e.get("v")))) return "bad_entry";
    if (!logIdOf(genesis).equals(e.get("log"))) return "wrong_log";
    if (!Objects.equals(genesis.get("writer"), e.get("signer"))) return "not_writer";
    if (!Mesh.verifyObject(e)) return "bad_signature";
    long want = prev == null ? 1 : num(prev.get("seq")) + 1;
    if (!Long.valueOf(want).equals(num(e.get("seq")))) return "bad_seq";
    Object wantPrev = prev == null ? null : entryIdOf(prev);
    if (!Objects.equals(wantPrev, e.get("prev")) || (prev == null && e.containsKey("prev") && e.get("prev") != null)) return "bad_prev";
    if (!(e.get("data") instanceof String) || num(e.get("ts")) == null) return "bad_entry";
    return null;
  }

  public static final class Writer {
    private final Mesh.Identity id;
    private final byte[] key;
    private final String logId;
    public Map<String, Object> last;

    public Writer(Mesh.Identity id, Map<String, Object> genesis, byte[] key, Map<String, Object> last) {
      if (!id.publicKey.equals(genesis.get("writer"))) throw new MeshException("not_writer", "identity is not this log's writer");
      this.id = id;
      this.key = key;
      this.logId = logIdOf(genesis);
      this.last = last;
    }

    /** ops: list of maps {t, k, v}; v = null deletes. */
    public Map<String, Object> append(List<Map<String, Object>> ops) {
      long seq = last == null ? 1 : num(last.get("seq")) + 1;
      Map<String, Object> body = new LinkedHashMap<>();
      body.put("v", 1L);
      body.put("log", logId);
      body.put("seq", seq);
      body.put("prev", last == null ? null : entryIdOf(last));
      body.put("ts", System.currentTimeMillis());
      body.put("data", Mesh.b64url(Mesh.seal(key, Json.canonicalBytes(ops), aad(logId, seq))));
      last = Mesh.signObject(id, body);
      return last;
    }
  }

  public static Map<String, Object> op(String table, String key, Object value) {
    Map<String, Object> m = new LinkedHashMap<>();
    m.put("t", table);
    m.put("k", key);
    m.put("v", value);
    return m;
  }

  public static List<Object> decryptEntry(Map<String, Object> e, byte[] key) {
    byte[] plain = Mesh.open(key, Mesh.fromB64url((String) e.get("data")), aad((String) e.get("log"), num(e.get("seq"))));
    return Json.arr(Json.parse(plain));
  }

  /** Checks the chain and rebuilds tables (needs the key). */
  public static Map<String, Map<String, Object>> materialize(Map<String, Object> genesis, List<Map<String, Object>> entries, byte[] key) {
    Map<String, Map<String, Object>> tables = new TreeMap<>();
    Map<String, Object> prev = null;
    for (Map<String, Object> e : entries) {
      String err = checkEntry(genesis, e, prev);
      if (err != null) throw new MeshException(err, "seq " + e.get("seq"));
      for (Object o : decryptEntry(e, key)) {
        Map<String, Object> op = Json.obj(o);
        Map<String, Object> t = tables.computeIfAbsent((String) op.get("t"), x -> new TreeMap<>());
        if (op.get("v") == null) t.remove(op.get("k"));
        else t.put((String) op.get("k"), op.get("v"));
      }
      prev = e;
    }
    return tables;
  }

  public static List<Map<String, Object>> validPrefix(Map<String, Object> genesis, List<Map<String, Object>> entries) {
    List<Map<String, Object>> sorted = new ArrayList<>(entries);
    sorted.sort(Comparator.comparingLong(e -> num(e.get("seq")) == null ? 0 : num(e.get("seq"))));
    List<Map<String, Object>> out = new ArrayList<>();
    for (Map<String, Object> e : sorted) {
      if (checkEntry(genesis, e, out.isEmpty() ? null : out.get(out.size() - 1)) != null) break;
      out.add(e);
    }
    return out;
  }

  /** The longest valid copy among replicas; throws "fork" when they disagree. */
  public static List<Map<String, Object>> recover(Map<String, Object> genesis, List<List<Map<String, Object>>> candidates) {
    List<List<Map<String, Object>>> chains = new ArrayList<>();
    List<Map<String, Object>> best = new ArrayList<>();
    for (List<Map<String, Object>> c : candidates) {
      List<Map<String, Object>> v = validPrefix(genesis, c);
      chains.add(v);
      if (v.size() > best.size()) best = v;
    }
    for (List<Map<String, Object>> c : chains) {
      int n = Math.min(c.size(), best.size());
      if (n > 0 && !entryIdOf(c.get(n - 1)).equals(entryIdOf(best.get(n - 1)))) throw new MeshException("fork", "replicas disagree at seq " + n);
    }
    return best;
  }
}
