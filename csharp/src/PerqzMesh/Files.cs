using System.Security.Cryptography;

namespace Perqz.Mesh;

public interface IBlockSource { byte[]? Get(string cid); }
public interface IBlockSink { string Put(byte[] data); }

public sealed class MemoryStore : IBlockSource, IBlockSink
{
    public Dictionary<string, byte[]> Blocks { get; } = new();
    public string Put(byte[] d) { var c = Mesh.CidOf(d); Blocks.TryAdd(c, (byte[])d.Clone()); return c; }
    public byte[]? Get(string c) => Blocks.GetValueOrDefault(c);
}

public sealed record AddedFile(string Root, Dictionary<string, object?> Manifest, List<string> Blocks);

/// <summary>Files, manifests and storage proofs (spec 6).</summary>
public static class Files
{
    public const int DefaultChunkSize = 256 * 1024;

    public static AddedFile AddFile(IBlockSink sink, byte[] data, byte[]? key = null, int chunkSize = DefaultChunkSize, string? name = null, string? mime = null)
    {
        if (chunkSize < 1 || chunkSize > 1024 * 1024) throw new MeshException("bad_chunk_size", chunkSize.ToString());
        var chunks = new List<object?>();
        var ids = new List<string>();
        for (int at = 0; at < data.Length; at += chunkSize)
        {
            var part = data[at..Math.Min(data.Length, at + chunkSize)];
            var c = sink.Put(key != null ? Mesh.Seal(key, part) : part);
            chunks.Add(c);
            ids.Add(c);
        }
        var m = new Dictionary<string, object?> { ["v"] = 1L, ["type"] = "file", ["size"] = (long)data.Length, ["chunkSize"] = (long)chunkSize, ["chunks"] = chunks };
        if (key != null) m["encrypted"] = true;
        else
        {
            if (name != null) m["name"] = name;
            if (mime != null) m["mime"] = mime;
        }
        var root = sink.Put(Json.CanonicalBytes(m));
        return new AddedFile(root, m, [root, .. ids]);
    }

    public static byte[] GetVerified(IBlockSource src, string cid)
    {
        var b = src.Get(cid) ?? throw new MeshException("not_found", cid);
        if (Mesh.CidOf(b) != cid) throw new MeshException("bad_hash", cid);
        return b;
    }

    public static byte[] ReadFile(IBlockSource src, string root, byte[]? key = null)
    {
        var m = Json.Obj(Json.Parse(GetVerified(src, root)));
        if (m.GetValueOrDefault("v") is not 1L || m.GetValueOrDefault("type") as string != "file") throw new MeshException("bad_manifest", "");
        bool enc = m.GetValueOrDefault("encrypted") is true;
        if (enc && key == null) throw new MeshException("key_required", "this file is encrypted");
        using var ms = new MemoryStream();
        foreach (var c in Json.Arr(m["chunks"]))
        {
            if (!Mesh.IsCid(c)) throw new MeshException("bad_manifest", "chunk id");
            var b = GetVerified(src, (string)c!);
            ms.Write(enc ? Mesh.Open(key!, b) : b);
        }
        if (ms.Length != Convert.ToInt64(m["size"])) throw new MeshException("bad_size", "");
        return ms.ToArray();
    }

    public static string NewNonce() => Mesh.B64Url(RandomNumberGenerator.GetBytes(16));
    public static string AnswerChallenge(byte[] block, string nonce) => Mesh.B64Url(Mesh.Sha256([.. Mesh.FromB64Url(nonce), .. block]));
}
