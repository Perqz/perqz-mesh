package in.perqz.mesh;

import java.nio.charset.StandardCharsets;
import java.security.*;
import java.security.spec.PKCS8EncodedKeySpec;
import java.security.spec.X509EncodedKeySpec;
import java.util.*;
import javax.crypto.Cipher;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.SecretKeySpec;

/** Content IDs, identities, signatures and sealing (spec 1-5). Java 17 standard library only. */
public final class Mesh {
  private Mesh() {}

  public static final SecureRandom RANDOM = new SecureRandom();
  private static final String B32 = "abcdefghijklmnopqrstuvwxyz234567";

  public static byte[] utf8(String s) {
    return s.getBytes(StandardCharsets.UTF_8);
  }

  public static String b64url(byte[] b) {
    return Base64.getUrlEncoder().withoutPadding().encodeToString(b);
  }

  public static byte[] fromB64url(String s) {
    return Base64.getUrlDecoder().decode(s.replace("=", ""));
  }

  public static String hex(byte[] b) {
    return HexFormat.of().formatHex(b);
  }

  public static byte[] unhex(String s) {
    return HexFormat.of().parseHex(s);
  }

  public static String base32(byte[] b) {
    StringBuilder sb = new StringBuilder();
    int bits = 0, value = 0;
    for (byte x : b) {
      value = (value << 8) | (x & 0xff);
      bits += 8;
      while (bits >= 5) {
        sb.append(B32.charAt((value >>> (bits - 5)) & 31));
        bits -= 5;
      }
    }
    if (bits > 0) sb.append(B32.charAt((value << (5 - bits)) & 31));
    return sb.toString();
  }

  public static byte[] base32Decode(String s) {
    java.io.ByteArrayOutputStream out = new java.io.ByteArrayOutputStream();
    int bits = 0, value = 0;
    for (char c : s.toCharArray()) {
      int i = B32.indexOf(c);
      if (i < 0) throw new MeshException("bad_base32", s);
      value = (value << 5) | i;
      bits += 5;
      if (bits >= 8) {
        out.write((value >>> (bits - 8)) & 255);
        bits -= 8;
      }
    }
    return out.toByteArray();
  }

  public static byte[] sha256(byte[] b) {
    try {
      return MessageDigest.getInstance("SHA-256").digest(b);
    } catch (NoSuchAlgorithmException e) {
      throw new IllegalStateException(e);
    }
  }

  public static String cidOf(byte[] b) {
    return "pm1" + base32(sha256(b));
  }

  public static boolean isCid(Object s) {
    return s instanceof String && ((String) s).matches("pm1[a-z2-7]{52}");
  }

  // ---- identities (spec 4) ----

  private static final byte[] PKCS8_PREFIX = unhex("302e020100300506032b657004220420");
  private static final byte[] SPKI_PREFIX = unhex("302a300506032b6570032100");

  /** An ed25519 key pair. */
  public static final class Identity {
    private final PrivateKey priv;
    private final byte[] seed;
    public final String publicKey;

    private Identity(byte[] seed) {
      try {
        this.seed = seed.clone();
        KeyFactory kf = KeyFactory.getInstance("Ed25519");
        this.priv = kf.generatePrivate(new PKCS8EncodedKeySpec(concat(PKCS8_PREFIX, seed)));
        // Derive the public key: the JDK's generator turns 32 "random" bytes into the private scalar.
        KeyPairGenerator g = KeyPairGenerator.getInstance("Ed25519");
        g.initialize(255, new FixedRandom(seed));
        byte[] spki = g.generateKeyPair().getPublic().getEncoded();
        this.publicKey = b64url(Arrays.copyOfRange(spki, spki.length - 32, spki.length));
      } catch (GeneralSecurityException e) {
        throw new MeshException("bad_key", e.getMessage());
      }
    }

    public static Identity generate() {
      byte[] seed = new byte[32];
      RANDOM.nextBytes(seed);
      return new Identity(seed);
    }

    public static Identity fromSeed(byte[] seed) {
      if (seed.length != 32) throw new MeshException("bad_key", "seed must be 32 bytes");
      return new Identity(seed);
    }

    public static Identity fromPkcs8(String b64) {
      byte[] der = fromB64url(b64);
      if (der.length != 48 || !Arrays.equals(Arrays.copyOf(der, 16), PKCS8_PREFIX)) throw new MeshException("bad_key", "not an ed25519 PKCS#8 key");
      return new Identity(Arrays.copyOfRange(der, 16, 48));
    }

    public String pkcs8() {
      return b64url(concat(PKCS8_PREFIX, seed));
    }

    public String sign(byte[] data) {
      try {
        Signature s = Signature.getInstance("Ed25519");
        s.initSign(priv);
        s.update(data);
        return b64url(s.sign());
      } catch (GeneralSecurityException e) {
        throw new MeshException("sign_failed", e.getMessage());
      }
    }
  }

  private static final class FixedRandom extends SecureRandom {
    private final byte[] bytes;

    FixedRandom(byte[] b) {
      bytes = b.clone();
    }

    @Override
    public void nextBytes(byte[] out) {
      System.arraycopy(bytes, 0, out, 0, Math.min(out.length, bytes.length));
    }
  }

  static byte[] concat(byte[] a, byte[] b) {
    byte[] out = Arrays.copyOf(a, a.length + b.length);
    System.arraycopy(b, 0, out, a.length, b.length);
    return out;
  }

  public static String nodeIdOf(String publicKey) {
    return "pmn" + base32(Arrays.copyOf(sha256(fromB64url(publicKey)), 16));
  }

  public static boolean verifyBytes(String publicKey, byte[] data, String sig) {
    try {
      byte[] raw = fromB64url(publicKey);
      if (raw.length != 32) return false;
      PublicKey k = KeyFactory.getInstance("Ed25519").generatePublic(new X509EncodedKeySpec(concat(SPKI_PREFIX, raw)));
      Signature s = Signature.getInstance("Ed25519");
      s.initVerify(k);
      s.update(data);
      return s.verify(fromB64url(sig));
    } catch (Exception e) {
      return false;
    }
  }

  /** Sets signer and adds sig over the canonical JSON of the rest. */
  public static Map<String, Object> signObject(Identity id, Map<String, Object> obj) {
    Map<String, Object> body = new LinkedHashMap<>(obj);
    body.remove("sig");
    body.put("signer", id.publicKey);
    String sig = id.sign(Json.canonicalBytes(body));
    body.put("sig", sig);
    return body;
  }

  public static boolean verifyObject(Object o) {
    if (!(o instanceof Map)) return false;
    Map<String, Object> m = Json.obj(o);
    if (!(m.get("sig") instanceof String) || !(m.get("signer") instanceof String)) return false;
    Map<String, Object> rest = new LinkedHashMap<>(m);
    rest.remove("sig");
    return verifyBytes((String) m.get("signer"), Json.canonicalBytes(rest), (String) m.get("sig"));
  }

  // ---- sealing (spec 5) ----

  public static byte[] randomKey() {
    byte[] k = new byte[32];
    RANDOM.nextBytes(k);
    return k;
  }

  /** AES-256-GCM: iv(12) | ciphertext | tag(16). */
  public static byte[] seal(byte[] key, byte[] plaintext, byte[] aad) {
    if (key.length != 32) throw new MeshException("bad_key", "key must be 32 bytes");
    try {
      byte[] iv = new byte[12];
      RANDOM.nextBytes(iv);
      Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
      c.init(Cipher.ENCRYPT_MODE, new SecretKeySpec(key, "AES"), new GCMParameterSpec(128, iv));
      if (aad != null) c.updateAAD(aad);
      return concat(iv, c.doFinal(plaintext));
    } catch (GeneralSecurityException e) {
      throw new MeshException("seal_failed", e.getMessage());
    }
  }

  public static byte[] open(byte[] key, byte[] sealed, byte[] aad) {
    if (key.length != 32) throw new MeshException("bad_key", "key must be 32 bytes");
    if (sealed.length < 28) throw new MeshException("decrypt_failed", "too short");
    try {
      Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
      c.init(Cipher.DECRYPT_MODE, new SecretKeySpec(key, "AES"), new GCMParameterSpec(128, sealed, 0, 12));
      if (aad != null) c.updateAAD(aad);
      return c.doFinal(sealed, 12, sealed.length - 12);
    } catch (GeneralSecurityException e) {
      throw new MeshException("decrypt_failed", "wrong key or tampered data");
    }
  }
}
