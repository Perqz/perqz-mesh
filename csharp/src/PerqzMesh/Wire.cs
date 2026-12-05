using System.Text;

namespace Perqz.Mesh;

/// <summary>Protobuf codec for mesh.proto without generated code, and Frame encoding (spec 11).</summary>
public static class Wire
{
    /// <summary>Type: string | bytes | uint64 | int64 | uint32 | bool | message:Auth | message:Error.</summary>
    public sealed record Field(int No, string Name, string Type, bool Repeated = false);
    public sealed record Method(Field[] Request, Field[] Response, bool Write);

    public static readonly Dictionary<string, Field[]> Schemas = new()
    {
        ["Auth"] = [new(1, "key", "string"), new(2, "ts", "int64"), new(3, "sig", "string")],
        ["Error"] = [new(1, "code", "string"), new(2, "message", "string")],
        ["Frame"] = [new(1, "id", "uint64"), new(2, "method", "string"), new(3, "payload", "bytes"), new(4, "auth", "message:Auth"), new(5, "error", "message:Error"), new(6, "response", "bool")],
    };

    public static readonly Dictionary<string, Method> Methods = new()
    {
        ["Info"] = new([], [new(1, "protocol", "uint32"), new(2, "version", "string"), new(3, "nodeId", "string"), new(4, "publicKey", "string"),
            new(5, "storage", "bool"), new(6, "logs", "bool"), new(7, "compute", "bool"), new(8, "open", "bool")], false),
        ["Peers"] = new([], [new(1, "peers", "string", true)], false),
        ["GetBlock"] = new([new(1, "cid", "string")], [new(1, "data", "bytes")], false),
        ["PutBlock"] = new([new(1, "data", "bytes"), new(2, "expectedCid", "string")], [new(1, "cid", "string")], true),
        ["Challenge"] = new([new(1, "cid", "string"), new(2, "nonce", "string")], [new(1, "answer", "string")], false),
        ["RunJob"] = new([new(1, "specJson", "bytes")], [new(1, "resultJson", "bytes")], true),
        ["RegisterLog"] = new([new(1, "genesisJson", "bytes")], [new(1, "log", "string")], true),
        ["GetLog"] = new([new(1, "log", "string")], [new(1, "genesisJson", "bytes"), new(2, "length", "uint64"), new(3, "headJson", "bytes")], false),
        ["GetEntries"] = new([new(1, "log", "string"), new(2, "since", "uint64")], [new(1, "entriesJson", "bytes", true)], false),
        ["AppendEntries"] = new([new(1, "log", "string"), new(2, "entriesJson", "bytes", true)], [new(1, "added", "uint64"), new(2, "length", "uint64")], false),
    };

    public static void PutUvarint(Stream o, ulong n)
    {
        while (n >= 0x80) { o.WriteByte((byte)(n | 0x80)); n >>= 7; }
        o.WriteByte((byte)n);
    }

    static Field[] Sub(string type) => Schemas[type["message:".Length..]];

    static void PutValue(MemoryStream o, Field f, object v)
    {
        switch (f.Type)
        {
            case "bool": PutUvarint(o, (ulong)f.No << 3); o.WriteByte(v is true ? (byte)1 : (byte)0); break;
            case "string" or "bytes":
                var b = f.Type == "string" ? Encoding.UTF8.GetBytes((string)v) : (byte[])v;
                PutUvarint(o, ((ulong)f.No << 3) | 2); PutUvarint(o, (ulong)b.Length); o.Write(b); break;
            default:
                if (f.Type.StartsWith("message"))
                {
                    var m = Encode(Sub(f.Type), (Dictionary<string, object?>)v);
                    PutUvarint(o, ((ulong)f.No << 3) | 2); PutUvarint(o, (ulong)m.Length); o.Write(m);
                }
                else { PutUvarint(o, (ulong)f.No << 3); PutUvarint(o, unchecked((ulong)Convert.ToInt64(v))); }
                break;
        }
    }

    public static byte[] Encode(Field[] schema, IReadOnlyDictionary<string, object?> m)
    {
        using var o = new MemoryStream();
        foreach (var f in schema)
        {
            if (!m.TryGetValue(f.Name, out var v) || v == null) continue;
            if (f.Repeated) { foreach (var x in (System.Collections.IEnumerable)v) PutValue(o, f, x!); continue; }
            if (v is string { Length: 0 } || v is byte[] { Length: 0 } || v is false) continue;
            if (v is int or long or uint or ulong && Convert.ToInt64(v) == 0) continue;
            PutValue(o, f, v);
        }
        return o.ToArray();
    }

    public static Dictionary<string, object?> Decode(Field[] schema, byte[] buf)
    {
        var o = new Dictionary<string, object?>();
        var byNo = schema.ToDictionary(f => f.No);
        foreach (var f in schema)
        {
            if (f.Repeated) o[f.Name] = new List<object?>();
            else if (f.Type == "string") o[f.Name] = "";
            else if (f.Type == "bytes") o[f.Name] = Array.Empty<byte>();
            else if (f.Type == "bool") o[f.Name] = false;
            else if (!f.Type.StartsWith("message")) o[f.Name] = 0L;
        }
        int i = 0;
        ulong Varint()
        {
            ulong v = 0;
            for (int shift = 0; shift < 64; shift += 7)
            {
                if (i >= buf.Length) throw new MeshException("bad_message", "truncated varint");
                byte b = buf[i++];
                v |= (ulong)(b & 0x7f) << shift;
                if ((b & 0x80) == 0) return v;
            }
            throw new MeshException("bad_message", "varint too long");
        }
        while (i < buf.Length)
        {
            var key = Varint();
            int no = (int)(key >> 3), wire = (int)(key & 7);
            byNo.TryGetValue(no, out var f);
            object v;
            if (wire == 0)
            {
                var n = Varint();
                if (f == null) continue;
                v = f.Type == "bool" ? n != 0 : (long)n;
            }
            else if (wire == 2)
            {
                int len = (int)Varint();
                if (i + len > buf.Length) throw new MeshException("bad_message", "truncated field");
                var b = buf[i..(i + len)];
                i += len;
                if (f == null) continue;
                v = f.Type switch { "string" => Encoding.UTF8.GetString(b), "bytes" => b, _ => Decode(Sub(f.Type), b) };
            }
            else if (wire == 1) { i += 8; continue; }
            else if (wire == 5) { i += 4; continue; }
            else throw new MeshException("bad_message", $"wire type {wire}");
            if (f.Repeated) ((List<object?>)o[f.Name]!).Add(v);
            else o[f.Name] = v;
        }
        return o;
    }

    public static byte[] EncodeFrame(IReadOnlyDictionary<string, object?> f) => Encode(Schemas["Frame"], f);
    public static Dictionary<string, object?> DecodeFrame(byte[] b) => Decode(Schemas["Frame"], b);
}
