using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Org.BouncyCastle.Crypto.Parameters;
using Org.BouncyCastle.Crypto.Signers;

namespace Perqz.Mesh;

public sealed class MeshException(string code, string message) : Exception($"{code}: {message}")
{
    public string Code { get; } = code;
}

/// <summary>JSON as plain values: Dictionary&lt;string, object?&gt;, List&lt;object?&gt;, string, long, double, bool, null.</summary>
public static class Json
{
    public static object? Parse(byte[] utf8)
    {
        try
        {
            using var doc = JsonDocument.Parse(utf8);
            return From(doc.RootElement);
        }
        catch (JsonException e) { throw new MeshException("bad_json", e.Message); }
    }

    public static object? Parse(string s) => Parse(Encoding.UTF8.GetBytes(s));

    static object? From(JsonElement e) => e.ValueKind switch
    {
        JsonValueKind.Object => e.EnumerateObject().Aggregate(new Dictionary<string, object?>(), (d, p) => { d[p.Name] = From(p.Value); return d; }),
        JsonValueKind.Array => e.EnumerateArray().Select(From).ToList(),
        JsonValueKind.String => e.GetString(),
        JsonValueKind.Number => e.TryGetInt64(out var l) ? (object)l : e.GetDouble(),
        JsonValueKind.True => true,
        JsonValueKind.False => false,
        _ => null,
    };

    public static Dictionary<string, object?> Obj(object? v) => v as Dictionary<string, object?> ?? throw new MeshException("bad_json", "expected object");
    public static List<object?> Arr(object? v) => v as List<object?> ?? throw new MeshException("bad_json", "expected array");

    public static string Canonical(object? v)
    {
        var sb = new StringBuilder();
        Write(sb, v);
        return sb.ToString();
    }

    public static byte[] CanonicalBytes(object? v) => Encoding.UTF8.GetBytes(Canonical(v));

    static void Write(StringBuilder sb, object? v)
    {
        switch (v)
        {
            case null: sb.Append("null"); break;
            case bool b: sb.Append(b ? "true" : "false"); break;
            case string s: Str(sb, s); break;
            case int or long or uint or ulong or short: sb.Append(Convert.ToInt64(v).ToString(CultureInfo.InvariantCulture)); break;
            case double d:
                if (d != Math.Floor(d) || Math.Abs(d) > 9007199254740991) throw new MeshException("bad_json", "only integers in signed structures");
                sb.Append(((long)d).ToString(CultureInfo.InvariantCulture)); break;
            case System.Collections.IDictionary m:
                var keys = m.Keys.Cast<string>().ToList();
                keys.Sort(string.CompareOrdinal);
                sb.Append('{');
                for (int i = 0; i < keys.Count; i++)
                {
                    if (i > 0) sb.Append(',');
                    Str(sb, keys[i]);
                    sb.Append(':');
                    Write(sb, m[keys[i]]);
                }
                sb.Append('}');
                break;
            case System.Collections.IEnumerable list:
                sb.Append('[');
                bool first = true;
                foreach (var x in list) { if (!first) sb.Append(','); first = false; Write(sb, x); }
                sb.Append(']');
                break;
            default: throw new MeshException("bad_json", "unsupported " + v.GetType());
        }
    }

    static void Str(StringBuilder sb, string s)
    {
        sb.Append('"');
        foreach (var c in s)
        {
            switch (c)
            {
                case '"': sb.Append("\\\""); break;
                case '\\': sb.Append("\\\\"); break;
                case '\b': sb.Append("\\b"); break;
                case '\f': sb.Append("\\f"); break;
                case '\n': sb.Append("\\n"); break;
                case '\r': sb.Append("\\r"); break;
                case '\t': sb.Append("\\t"); break;
                default:
                    if (c < 0x20) sb.Append("\\u").Append(((int)c).ToString("x4"));
                    else sb.Append(c);
                    break;
            }
        }
        sb.Append('"');
    }
}

public static class Mesh
{
    public static byte[] Utf8(string s) => Encoding.UTF8.GetBytes(s);
    public static string B64Url(byte[] b) => Convert.ToBase64String(b).TrimEnd('=').Replace('+', '-').Replace('/', '_');

    public static byte[] FromB64Url(string s)
    {
        var t = s.Replace('-', '+').Replace('_', '/');
        return Convert.FromBase64String(t + new string('=', (4 - t.Length % 4) % 4));
    }

    public static string Hex(byte[] b) => Convert.ToHexString(b).ToLowerInvariant();
    public static byte[] Unhex(string s) => Convert.FromHexString(s);

    const string Alphabet = "abcdefghijklmnopqrstuvwxyz234567";

    public static string Base32(byte[] b)
    {
        var sb = new StringBuilder();
        int buf = 0, bits = 0;
        foreach (var x in b)
        {
            buf = (buf << 8) | x; bits += 8;
            while (bits >= 5) { sb.Append(Alphabet[(buf >> (bits - 5)) & 31]); bits -= 5; }
        }
        if (bits > 0) sb.Append(Alphabet[(buf << (5 - bits)) & 31]);
        return sb.ToString();
    }

    public static byte[] Base32Decode(string s)
    {
        var o = new List<byte>();
        int buf = 0, bits = 0;
        foreach (var c in s)
        {
            int v = Alphabet.IndexOf(c);
            if (v < 0) throw new MeshException("bad_base32", s);
            buf = (buf << 5) | v; bits += 5;
            if (bits >= 8) { o.Add((byte)(buf >> (bits - 8))); bits -= 8; }
        }
        return o.ToArray();
    }

    public static byte[] Sha256(byte[] b) => SHA256.HashData(b);
    public static string CidOf(byte[] b) => "pm1" + Base32(Sha256(b));
    public static bool IsCid(object? s) => s is string t && t.Length == 55 && t.StartsWith("pm1") && t.Skip(3).All(c => Alphabet.Contains(c));
    public static string NodeIdOf(string publicKey) => "pmn" + Base32(Sha256(FromB64Url(publicKey))[..16]);

    static readonly byte[] Pkcs8Prefix = Convert.FromHexString("302e020100300506032b657004220420");

    public sealed class Identity
    {
        readonly Ed25519PrivateKeyParameters priv;
        public string PublicKey { get; }
        public byte[] Seed => priv.GetEncoded();

        Identity(byte[] seed)
        {
            if (seed.Length != 32) throw new MeshException("bad_key", "seed must be 32 bytes");
            priv = new Ed25519PrivateKeyParameters(seed, 0);
            PublicKey = B64Url(priv.GeneratePublicKey().GetEncoded());
        }

        public static Identity FromSeed(byte[] seed) => new(seed);
        public static Identity Generate() => new(RandomNumberGenerator.GetBytes(32));

        public static Identity FromPkcs8(string b64)
        {
            var d = FromB64Url(b64);
            if (d.Length != 48 || !d[..16].SequenceEqual(Pkcs8Prefix)) throw new MeshException("bad_key", "not an ed25519 PKCS#8 key");
            return new(d[16..]);
        }

        public string Pkcs8() => B64Url([.. Pkcs8Prefix, .. Seed]);

        public string Sign(byte[] data)
        {
            var s = new Ed25519Signer();
            s.Init(true, priv);
            s.BlockUpdate(data, 0, data.Length);
            return B64Url(s.GenerateSignature());
        }
    }

    public static bool VerifyBytes(string publicKey, byte[] data, string sig)
    {
        try
        {
            var pk = FromB64Url(publicKey);
            var sg = FromB64Url(sig);
            if (pk.Length != 32 || sg.Length != 64) return false;
            var v = new Ed25519Signer();
            v.Init(false, new Ed25519PublicKeyParameters(pk, 0));
            v.BlockUpdate(data, 0, data.Length);
            return v.VerifySignature(sg);
        }
        catch (Exception) { return false; }
    }

    public static Dictionary<string, object?> SignObject(Identity id, Dictionary<string, object?> body)
    {
        var o = new Dictionary<string, object?>(body);
        o.Remove("sig");
        o["signer"] = id.PublicKey;
        o["sig"] = id.Sign(Json.CanonicalBytes(o));
        return o;
    }

    public static bool VerifyObject(object? v)
    {
        if (v is not Dictionary<string, object?> o || o.GetValueOrDefault("signer") is not string signer || o.GetValueOrDefault("sig") is not string sig) return false;
        var rest = new Dictionary<string, object?>(o);
        rest.Remove("sig");
        try { return VerifyBytes(signer, Json.CanonicalBytes(rest), sig); }
        catch (MeshException) { return false; }
    }

    public static byte[] RandomKey() => RandomNumberGenerator.GetBytes(32);

    public static byte[] Seal(byte[] key, byte[] plain, byte[]? aad = null)
    {
        var iv = RandomNumberGenerator.GetBytes(12);
        var ct = new byte[plain.Length];
        var tag = new byte[16];
        using var g = new AesGcm(key, 16);
        g.Encrypt(iv, plain, ct, tag, aad);
        return [.. iv, .. ct, .. tag];
    }

    public static byte[] Open(byte[] key, byte[] sealedData, byte[]? aad = null)
    {
        if (sealedData.Length < 28) throw new MeshException("decrypt_failed", "too short");
        var plain = new byte[sealedData.Length - 28];
        try
        {
            using var g = new AesGcm(key, 16);
            g.Decrypt(sealedData[..12], sealedData[12..^16], sealedData[^16..], plain, aad);
            return plain;
        }
        catch (CryptographicException) { throw new MeshException("decrypt_failed", "wrong key, data or context"); }
    }
}
