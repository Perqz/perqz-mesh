package in.perqz.mesh;

import java.math.BigInteger;
import java.util.*;

/**
 * Minimal JSON for the mesh: parse to Map/List/String/Long/BigInteger/Double/Boolean/null, and canonical
 * serialisation (spec 3): keys sorted by UTF-16 code units, no whitespace, JavaScript-style escapes.
 */
public final class Json {
  private Json() {}

  public static Object parse(String s) {
    Parser p = new Parser(s);
    p.ws();
    Object v = p.value();
    p.ws();
    if (p.i != s.length()) throw new MeshException("bad_json", "trailing data");
    return v;
  }

  public static Object parse(byte[] b) {
    return parse(new String(b, java.nio.charset.StandardCharsets.UTF_8));
  }

  @SuppressWarnings("unchecked")
  public static Map<String, Object> obj(Object v) {
    return (Map<String, Object>) v;
  }

  @SuppressWarnings("unchecked")
  public static List<Object> arr(Object v) {
    return (List<Object>) v;
  }

  public static String canonical(Object v) {
    StringBuilder sb = new StringBuilder();
    write(sb, v);
    return sb.toString();
  }

  public static byte[] canonicalBytes(Object v) {
    return canonical(v).getBytes(java.nio.charset.StandardCharsets.UTF_8);
  }

  static void writeString(StringBuilder sb, String s) {
    sb.append('"');
    for (int i = 0; i < s.length(); i++) {
      char c = s.charAt(i);
      switch (c) {
        case '"': sb.append("\\\""); break;
        case '\\': sb.append("\\\\"); break;
        case '\b': sb.append("\\b"); break;
        case '\f': sb.append("\\f"); break;
        case '\n': sb.append("\\n"); break;
        case '\r': sb.append("\\r"); break;
        case '\t': sb.append("\\t"); break;
        default:
          if (c < 0x20) sb.append(String.format("\\u%04x", (int) c));
          else sb.append(c);
      }
    }
    sb.append('"');
  }

  @SuppressWarnings("unchecked")
  static void write(StringBuilder sb, Object v) {
    if (v == null) sb.append("null");
    else if (v instanceof Boolean) sb.append(v.toString());
    else if (v instanceof String) writeString(sb, (String) v);
    else if (v instanceof Integer || v instanceof Long || v instanceof BigInteger) sb.append(v.toString());
    else if (v instanceof Number) {
      double d = ((Number) v).doubleValue();
      if (Double.isNaN(d) || Double.isInfinite(d)) throw new MeshException("bad_json", "non-finite number");
      if (d == Math.rint(d) && Math.abs(d) < 1e21) sb.append((long) d);
      else sb.append(Double.toString(d));
    } else if (v instanceof Map) {
      Map<String, Object> m = (Map<String, Object>) v;
      List<String> keys = new ArrayList<>(m.keySet());
      Collections.sort(keys); // String.compareTo compares UTF-16 code units
      sb.append('{');
      for (int i = 0; i < keys.size(); i++) {
        if (i > 0) sb.append(',');
        writeString(sb, keys.get(i));
        sb.append(':');
        write(sb, m.get(keys.get(i)));
      }
      sb.append('}');
    } else if (v instanceof List) {
      sb.append('[');
      List<Object> l = (List<Object>) v;
      for (int i = 0; i < l.size(); i++) {
        if (i > 0) sb.append(',');
        write(sb, l.get(i));
      }
      sb.append(']');
    } else throw new MeshException("bad_json", "unsupported type " + v.getClass());
  }

  private static final class Parser {
    final String s;
    int i;

    Parser(String s) {
      this.s = s;
    }

    void ws() {
      while (i < s.length() && Character.isWhitespace(s.charAt(i))) i++;
    }

    MeshException err() {
      return new MeshException("bad_json", "at " + i);
    }

    Object value() {
      if (i >= s.length()) throw err();
      char c = s.charAt(i);
      if (c == '{') {
        i++;
        Map<String, Object> m = new LinkedHashMap<>();
        ws();
        if (s.charAt(i) == '}') { i++; return m; }
        while (true) {
          ws();
          if (s.charAt(i) != '"') throw err();
          String k = string();
          ws();
          if (s.charAt(i++) != ':') throw err();
          ws();
          m.put(k, value());
          ws();
          char d = s.charAt(i++);
          if (d == '}') return m;
          if (d != ',') throw err();
        }
      }
      if (c == '[') {
        i++;
        List<Object> l = new ArrayList<>();
        ws();
        if (s.charAt(i) == ']') { i++; return l; }
        while (true) {
          ws();
          l.add(value());
          ws();
          char d = s.charAt(i++);
          if (d == ']') return l;
          if (d != ',') throw err();
        }
      }
      if (c == '"') return string();
      if (s.startsWith("true", i)) { i += 4; return Boolean.TRUE; }
      if (s.startsWith("false", i)) { i += 5; return Boolean.FALSE; }
      if (s.startsWith("null", i)) { i += 4; return null; }
      int start = i;
      while (i < s.length() && "+-0123456789.eE".indexOf(s.charAt(i)) >= 0) i++;
      String num = s.substring(start, i);
      if (num.isEmpty()) throw err();
      if (num.matches("-?\\d+")) {
        BigInteger b = new BigInteger(num);
        return b.bitLength() < 64 ? (Object) b.longValue() : b;
      }
      return Double.parseDouble(num);
    }

    String string() {
      i++;
      StringBuilder sb = new StringBuilder();
      while (true) {
        char c = s.charAt(i++);
        if (c == '"') return sb.toString();
        if (c != '\\') { sb.append(c); continue; }
        char e = s.charAt(i++);
        switch (e) {
          case 'n': sb.append('\n'); break;
          case 't': sb.append('\t'); break;
          case 'r': sb.append('\r'); break;
          case 'b': sb.append('\b'); break;
          case 'f': sb.append('\f'); break;
          case 'u': sb.append((char) Integer.parseInt(s.substring(i, i + 4), 16)); i += 4; break;
          default: sb.append(e);
        }
      }
    }
  }
}
