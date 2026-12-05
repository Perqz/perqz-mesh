package in.perqz.mesh;

import java.io.ByteArrayOutputStream;
import java.util.*;

/** Files, manifests and storage proofs (spec 6). */
public final class Files {
  private Files() {}

  public static final int DEFAULT_CHUNK_SIZE = 256 * 1024;

  public interface BlockSource {
    /** null when missing. */
    byte[] get(String cid);
  }

  public interface BlockSink {
    String put(byte[] data);
  }

  public static final class MemoryStore implements BlockSource, BlockSink {
    public final Map<String, byte[]> blocks = new HashMap<>();

    public String put(byte[] d) {
      String c = Mesh.cidOf(d);
      blocks.putIfAbsent(c, d.clone());
      return c;
    }

    public byte[] get(String c) {
      return blocks.get(c);
    }
  }

  public static final class Added {
    public final String root;
    public final Map<String, Object> manifest;
    public final List<String> blocks;

    Added(String root, Map<String, Object> manifest, List<String> blocks) {
      this.root = root;
      this.manifest = manifest;
      this.blocks = blocks;
    }
  }

  /** key = null for a plain file; name and mime are kept only for plain files. */
  public static Added addFile(BlockSink sink, byte[] data, int chunkSize, byte[] key, String name, String mime) {
    if (chunkSize < 1 || chunkSize > 1024 * 1024) throw new MeshException("bad_chunk_size", String.valueOf(chunkSize));
    List<Object> chunks = new ArrayList<>();
    List<String> ids = new ArrayList<>();
    for (int at = 0; at < data.length; at += chunkSize) {
      byte[] part = Arrays.copyOfRange(data, at, Math.min(data.length, at + chunkSize));
      String c = sink.put(key != null ? Mesh.seal(key, part, null) : part);
      chunks.add(c);
      ids.add(c);
    }
    Map<String, Object> m = new LinkedHashMap<>();
    m.put("v", 1L);
    m.put("type", "file");
    m.put("size", (long) data.length);
    m.put("chunkSize", (long) chunkSize);
    m.put("chunks", chunks);
    if (key != null) m.put("encrypted", true);
    else {
      if (name != null) m.put("name", name);
      if (mime != null) m.put("mime", mime);
    }
    String root = sink.put(Json.canonicalBytes(m));
    List<String> all = new ArrayList<>();
    all.add(root);
    all.addAll(ids);
    return new Added(root, m, all);
  }

  public static Added addFile(BlockSink sink, byte[] data, byte[] key) {
    return addFile(sink, data, DEFAULT_CHUNK_SIZE, key, null, null);
  }

  public static byte[] getVerified(BlockSource src, String cid) {
    byte[] b = src.get(cid);
    if (b == null) throw new MeshException("not_found", cid);
    if (!Mesh.cidOf(b).equals(cid)) throw new MeshException("bad_hash", cid);
    return b;
  }

  public static byte[] readFile(BlockSource src, String root, byte[] key) {
    Map<String, Object> m = Json.obj(Json.parse(getVerified(src, root)));
    if (!Long.valueOf(1).equals(m.get("v")) || !"file".equals(m.get("type"))) throw new MeshException("bad_manifest", "");
    boolean encrypted = Boolean.TRUE.equals(m.get("encrypted"));
    if (encrypted && key == null) throw new MeshException("key_required", "this file is encrypted");
    ByteArrayOutputStream out = new ByteArrayOutputStream();
    for (Object c : Json.arr(m.get("chunks"))) {
      if (!Mesh.isCid(c)) throw new MeshException("bad_manifest", "chunk id");
      byte[] b = getVerified(src, (String) c);
      out.writeBytes(encrypted ? Mesh.open(key, b, null) : b);
    }
    if (out.size() != ((Number) m.get("size")).longValue()) throw new MeshException("bad_size", "");
    return out.toByteArray();
  }

  public static String newNonce() {
    byte[] b = new byte[16];
    Mesh.RANDOM.nextBytes(b);
    return Mesh.b64url(b);
  }

  public static String answerChallenge(byte[] block, String nonce) {
    return Mesh.b64url(Mesh.sha256(Mesh.concat(Mesh.fromB64url(nonce), block)));
  }

  public static boolean checkAnswer(String expected, String answer) {
    return answer != null && java.security.MessageDigest.isEqual(Mesh.utf8(expected), Mesh.utf8(answer));
  }
}
