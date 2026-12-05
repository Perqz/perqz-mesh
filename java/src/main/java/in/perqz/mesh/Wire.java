package in.perqz.mesh;

import java.io.ByteArrayOutputStream;
import java.nio.charset.StandardCharsets;
import java.util.*;

/** Protobuf codec for mesh.proto without generated code, and Frame encoding (spec 11). */
public final class Wire {
  private Wire() {}

  /** type: string | bytes | uint64 | int64 | uint32 | bool | message:Auth | message:Error */
  public record Field(int no, String name, String type, boolean repeated) {}

  public record Method(List<Field> request, List<Field> response, boolean write) {}

  static Field f(int no, String name, String type) {
    return new Field(no, name, type, false);
  }

  static Field r(int no, String name, String type) {
    return new Field(no, name, type, true);
  }

  public static final Map<String, List<Field>> SCHEMAS = Map.of(
      "Auth", List.of(f(1, "key", "string"), f(2, "ts", "int64"), f(3, "sig", "string")),
      "Error", List.of(f(1, "code", "string"), f(2, "message", "string")),
      "Frame", List.of(f(1, "id", "uint64"), f(2, "method", "string"), f(3, "payload", "bytes"),
          f(4, "auth", "message:Auth"), f(5, "error", "message:Error"), f(6, "response", "bool")));

  public static final Map<String, Method> METHODS = Map.of(
      "Info", new Method(List.of(), List.of(f(1, "protocol", "uint32"), f(2, "version", "string"), f(3, "nodeId", "string"),
          f(4, "publicKey", "string"), f(5, "storage", "bool"), f(6, "logs", "bool"), f(7, "compute", "bool"), f(8, "open", "bool")), false),
      "Peers", new Method(List.of(), List.of(r(1, "peers", "string")), false),
      "GetBlock", new Method(List.of(f(1, "cid", "string")), List.of(f(1, "data", "bytes")), false),
      "PutBlock", new Method(List.of(f(1, "data", "bytes"), f(2, "expectedCid", "string")), List.of(f(1, "cid", "string")), true),
      "Challenge", new Method(List.of(f(1, "cid", "string"), f(2, "nonce", "string")), List.of(f(1, "answer", "string")), false),
      "RunJob", new Method(List.of(f(1, "specJson", "bytes")), List.of(f(1, "resultJson", "bytes")), true),
      "RegisterLog", new Method(List.of(f(1, "genesisJson", "bytes")), List.of(f(1, "log", "string")), true),
      "GetLog", new Method(List.of(f(1, "log", "string")), List.of(f(1, "genesisJson", "bytes"), f(2, "length", "uint64"), f(3, "headJson", "bytes")), false),
      "GetEntries", new Method(List.of(f(1, "log", "string"), f(2, "since", "uint64")), List.of(r(1, "entriesJson", "bytes")), false),
      "AppendEntries", new Method(List.of(f(1, "log", "string"), r(2, "entriesJson", "bytes")), List.of(f(1, "added", "uint64"), f(2, "length", "uint64")), false));

  public static void putUvarint(ByteArrayOutputStream out, long n) {
    while ((n & ~0x7fL) != 0) {
      out.write((int) ((n & 0x7f) | 0x80));
      n >>>= 7;
    }
    out.write((int) n);
  }

  private static List<Field> sub(String type) {
    return SCHEMAS.get(type.substring("message:".length()));
  }

  @SuppressWarnings("unchecked")
  private static void putValue(ByteArrayOutputStream out, Field f, Object v) {
    switch (f.type()) {
      case "bool" -> {
        putUvarint(out, (long) f.no() << 3);
        out.write(Boolean.TRUE.equals(v) ? 1 : 0);
      }
      case "string", "bytes" -> {
        byte[] b = f.type().equals("string") ? ((String) v).getBytes(StandardCharsets.UTF_8) : (byte[]) v;
        putUvarint(out, ((long) f.no() << 3) | 2);
        putUvarint(out, b.length);
        out.writeBytes(b);
      }
      default -> {
        if (f.type().startsWith("message")) {
          byte[] b = encode(sub(f.type()), (Map<String, Object>) v);
          putUvarint(out, ((long) f.no() << 3) | 2);
          putUvarint(out, b.length);
          out.writeBytes(b);
        } else {
          putUvarint(out, (long) f.no() << 3);
          putUvarint(out, ((Number) v).longValue());
        }
      }
    }
  }

  @SuppressWarnings("unchecked")
  public static byte[] encode(List<Field> schema, Map<String, Object> m) {
    ByteArrayOutputStream out = new ByteArrayOutputStream();
    for (Field f : schema) {
      Object v = m.get(f.name());
      if (v == null) continue;
      if (f.repeated()) {
        for (Object x : (List<Object>) v) putValue(out, f, x);
        continue;
      }
      if (v instanceof String s && s.isEmpty()) continue;
      if (v instanceof byte[] b && b.length == 0) continue;
      if (v instanceof Boolean b && !b) continue;
      if (v instanceof Number n && n.longValue() == 0) continue;
      putValue(out, f, v);
    }
    return out.toByteArray();
  }

  @SuppressWarnings("unchecked")
  public static Map<String, Object> decode(List<Field> schema, byte[] buf) {
    Map<String, Object> out = new LinkedHashMap<>();
    Map<Integer, Field> byNo = new HashMap<>();
    for (Field f : schema) {
      byNo.put(f.no(), f);
      if (f.repeated()) out.put(f.name(), new ArrayList<>());
      else switch (f.type()) {
        case "string" -> out.put(f.name(), "");
        case "bytes" -> out.put(f.name(), new byte[0]);
        case "bool" -> out.put(f.name(), false);
        default -> { if (!f.type().startsWith("message")) out.put(f.name(), 0L); }
      }
    }
    int[] i = {0};
    java.util.function.LongSupplier varint = () -> {
      long v = 0;
      int shift = 0;
      while (true) {
        if (i[0] >= buf.length) throw new MeshException("bad_message", "truncated varint");
        int b = buf[i[0]++] & 0xff;
        v |= (long) (b & 0x7f) << shift;
        if ((b & 0x80) == 0) return v;
        shift += 7;
        if (shift > 63) throw new MeshException("bad_message", "varint too long");
      }
    };
    while (i[0] < buf.length) {
      long key = varint.getAsLong();
      int no = (int) (key >>> 3), wire = (int) (key & 7);
      Field f = byNo.get(no);
      Object v;
      if (wire == 0) {
        long n = varint.getAsLong();
        if (f == null) continue;
        v = f.type().equals("bool") ? (Object) (n != 0) : (Object) n;
      } else if (wire == 2) {
        int len = (int) varint.getAsLong();
        if (i[0] + len > buf.length) throw new MeshException("bad_message", "truncated field");
        byte[] b = Arrays.copyOfRange(buf, i[0], i[0] + len);
        i[0] += len;
        if (f == null) continue;
        v = switch (f.type()) {
          case "string" -> new String(b, StandardCharsets.UTF_8);
          case "bytes" -> b;
          default -> decode(sub(f.type()), b);
        };
      } else if (wire == 1) { i[0] += 8; continue; }
      else if (wire == 5) { i[0] += 4; continue; }
      else throw new MeshException("bad_message", "wire type " + wire);
      if (f.repeated()) ((List<Object>) out.get(f.name())).add(v);
      else out.put(f.name(), v);
    }
    return out;
  }

  public static byte[] encodeFrame(Map<String, Object> f) {
    return encode(SCHEMAS.get("Frame"), f);
  }

  public static Map<String, Object> decodeFrame(byte[] b) {
    return decode(SCHEMAS.get("Frame"), b);
  }
}
