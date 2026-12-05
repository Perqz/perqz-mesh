package in.perqz.mesh;

import java.io.*;
import java.net.Socket;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;
import java.util.*;

/** Clients for mesh nodes over HTTP (spec 10) and TCP frames (spec 11.1). */
public final class Clients {
  private Clients() {}

  public static String requestMessage(String method, String path, String ts, byte[] body) {
    return "pm-req:1\n" + method.toUpperCase() + "\n" + path + "\n" + ts + "\n" + Mesh.hex(Mesh.sha256(body));
  }

  /** x-pm-key, x-pm-ts, x-pm-sig. nowMs = 0 uses the clock. */
  public static Map<String, String> signRequest(Mesh.Identity id, String method, String path, byte[] body, long nowMs) {
    String ts = String.valueOf(nowMs == 0 ? System.currentTimeMillis() : nowMs);
    Map<String, String> h = new LinkedHashMap<>();
    h.put("x-pm-key", id.publicKey);
    h.put("x-pm-ts", ts);
    h.put("x-pm-sig", id.sign(Mesh.utf8(requestMessage(method, path, ts, body))));
    return h;
  }

  /** Writes each block to `replication` nodes; reads from whichever returns the right bytes. */
  public static final class Http implements Files.BlockSource, Files.BlockSink {
    public final List<String> peers = new ArrayList<>();
    public final Mesh.Identity identity;
    public int replication = 2;
    private final HttpClient http = HttpClient.newBuilder().version(HttpClient.Version.HTTP_1_1).connectTimeout(Duration.ofSeconds(10)).build();

    public Http(List<String> peers, Mesh.Identity identity) {
      for (String p : peers) this.peers.add(p.replaceAll("/+$", ""));
      this.identity = identity;
    }

    private HttpResponse<byte[]> send(String peer, String method, String path, byte[] body, boolean signed, String ctype) throws IOException {
      HttpRequest.Builder b = HttpRequest.newBuilder(URI.create(peer + path)).timeout(Duration.ofSeconds(30));
      if (signed) {
        if (identity == null) throw new MeshException("identity_required", "writes need an identity");
        signRequest(identity, method, path, body == null ? new byte[0] : body, 0).forEach(b::header);
      }
      if (body != null) b.header("content-type", ctype);
      b.method(method, body == null ? HttpRequest.BodyPublishers.noBody() : HttpRequest.BodyPublishers.ofByteArray(body));
      try {
        return http.send(b.build(), HttpResponse.BodyHandlers.ofByteArray());
      } catch (InterruptedException e) {
        Thread.currentThread().interrupt();
        throw new IOException(e);
      }
    }

    private Object json(String peer, String method, String path, Object value, boolean signed) {
      try {
        HttpResponse<byte[]> r = send(peer, method, path, value == null ? null : Json.canonicalBytes(value), signed, "application/json");
        Object v = r.body().length == 0 ? new LinkedHashMap<>() : Json.parse(r.body());
        if (r.statusCode() >= 400) {
          Map<String, Object> m = Json.obj(v);
          throw new MeshException(String.valueOf(m.getOrDefault("error", "http_" + r.statusCode())), peer + ": " + m.getOrDefault("message", ""));
        }
        return v;
      } catch (IOException e) {
        throw new MeshException("network", e.getMessage());
      }
    }

    public Map<String, Object> info(String peer) {
      return Json.obj(json(peer, "GET", "/v1/info", null, false));
    }

    @Override
    public String put(byte[] data) {
      String cid = Mesh.cidOf(data);
      int stored = 0;
      List<String> errs = new ArrayList<>();
      for (String p : peers) {
        if (stored >= replication) break;
        try {
          HttpResponse<byte[]> r = send(p, "PUT", "/v1/blocks?cid=" + cid, data, true, "application/octet-stream");
          if (r.statusCode() == 200) stored++;
          else errs.add(p + ": " + r.statusCode());
        } catch (IOException e) {
          errs.add(p + ": " + e.getMessage());
        }
      }
      if (stored == 0) throw new MeshException("store_failed", String.join("; ", errs));
      return cid;
    }

    @Override
    public byte[] get(String cid) {
      for (String p : peers) {
        try {
          HttpResponse<byte[]> r = send(p, "GET", "/v1/blocks/" + cid, null, false, null);
          if (r.statusCode() == 200 && Mesh.cidOf(r.body()).equals(cid)) return r.body();
        } catch (IOException ignored) {
          // next node
        }
      }
      return null;
    }

    public String challenge(String peer, String cid, String nonce) {
      return (String) Json.obj(json(peer, "POST", "/v1/challenge", Map.of("cid", cid, "nonce", nonce), false)).get("answer");
    }

    public Map<String, Object> runJob(String peer, Map<String, Object> spec) {
      return Json.obj(Json.obj(json(peer, "POST", "/v1/jobs", Map.of("spec", spec), true)).get("result"));
    }

    public int registerLog(Map<String, Object> genesis) {
      int ok = 0;
      for (String p : peers) {
        try {
          json(p, "POST", "/v1/logs", Map.of("genesis", genesis), true);
          ok++;
        } catch (MeshException ignored) {
          // node refused or down
        }
      }
      if (ok == 0) throw new MeshException("store_failed", "no node accepted the log");
      return ok;
    }

    public int pushEntries(String logId, List<Map<String, Object>> entries) {
      int n = 0;
      for (String p : peers) {
        try {
          json(p, "POST", "/v1/logs/" + logId + "/entries", Map.of("entries", entries), false);
          n++;
        } catch (MeshException ignored) {
          // node lacks the log or is down
        }
      }
      return n;
    }

    public List<Map<String, Object>> fetchLog(Map<String, Object> genesis) {
      String id = Logs.logIdOf(genesis);
      List<List<Map<String, Object>>> copies = new ArrayList<>();
      for (String p : peers) {
        try {
          List<Map<String, Object>> all = new ArrayList<>();
          while (true) {
            List<Object> batch = Json.arr(Json.obj(json(p, "GET", "/v1/logs/" + id + "/entries?since=" + all.size(), null, false)).get("entries"));
            for (Object e : batch) all.add(Json.obj(e));
            if (batch.size() < 1000) break;
          }
          copies.add(all);
        } catch (MeshException ignored) {
          // skip
        }
      }
      return Logs.recover(genesis, copies);
    }
  }

  /** Framed connection to one node ("tcp://host:port"). */
  public static final class Tcp implements Closeable {
    private final Socket socket;
    private final DataInputStream in;
    private final OutputStream out;
    private final Mesh.Identity identity;
    private long nextId = 1;

    public Tcp(String address, Mesh.Identity identity) {
      URI u = URI.create(address);
      if (!"tcp".equals(u.getScheme())) throw new MeshException("bad_address", "expected tcp://host:port");
      try {
        socket = new Socket(u.getHost(), u.getPort());
        socket.setSoTimeout(30_000);
        socket.setTcpNoDelay(true);
        in = new DataInputStream(new BufferedInputStream(socket.getInputStream()));
        out = new BufferedOutputStream(socket.getOutputStream());
      } catch (IOException e) {
        throw new MeshException("network", e.getMessage());
      }
      this.identity = identity;
    }

    public synchronized Map<String, Object> call(String method, Map<String, Object> request) {
      Wire.Method def = Wire.METHODS.get(method);
      if (def == null) throw new MeshException("unknown_method", method);
      byte[] payload = Wire.encode(def.request(), request == null ? Map.of() : request);
      long id = nextId++;
      Map<String, Object> frame = new LinkedHashMap<>();
      frame.put("id", id);
      frame.put("method", method);
      frame.put("payload", payload);
      if (def.write()) {
        if (identity == null) throw new MeshException("identity_required", method);
        Map<String, String> h = signRequest(identity, "RPC", "/v1/rpc/" + method, payload, 0);
        frame.put("auth", Map.of("key", h.get("x-pm-key"), "ts", Long.parseLong(h.get("x-pm-ts")), "sig", h.get("x-pm-sig")));
      }
      try {
        byte[] data = Wire.encodeFrame(frame);
        ByteArrayOutputStream b = new ByteArrayOutputStream();
        Wire.putUvarint(b, data.length);
        b.writeBytes(data);
        out.write(b.toByteArray());
        out.flush();
        while (true) {
          long len = 0;
          int shift = 0;
          while (true) {
            int x = in.readUnsignedByte();
            len |= (long) (x & 0x7f) << shift;
            if ((x & 0x80) == 0) break;
            shift += 7;
          }
          if (len > 8 * 1024 * 1024) throw new MeshException("frame_too_large", String.valueOf(len));
          byte[] buf = new byte[(int) len];
          in.readFully(buf);
          Map<String, Object> reply = Wire.decodeFrame(buf);
          if (!Boolean.TRUE.equals(reply.get("response")) || !Long.valueOf(id).equals(reply.get("id"))) continue;
          Object err = reply.get("error");
          if (err != null) {
            Map<String, Object> e = Json.obj(err);
            throw new MeshException((String) e.get("code"), (String) e.get("message"));
          }
          return Wire.decode(def.response(), (byte[]) reply.get("payload"));
        }
      } catch (IOException e) {
        throw new MeshException("network", e.getMessage());
      }
    }

    public String put(byte[] data) {
      return (String) call("PutBlock", Map.of("data", data)).get("cid");
    }

    public byte[] get(String cid) {
      try {
        return (byte[]) call("GetBlock", Map.of("cid", cid)).get("data");
      } catch (MeshException e) {
        if (e.code.equals("not_found")) return null;
        throw e;
      }
    }

    @Override
    public void close() throws IOException {
      socket.close();
    }
  }
}
