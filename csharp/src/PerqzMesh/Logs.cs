namespace Perqz.Mesh;

using Entry = Dictionary<string, object?>;

/// <summary>Single-writer encrypted logs (spec 8).</summary>
public static class Logs
{
    public static string LogIdOf(Entry genesis) => Mesh.CidOf(Json.CanonicalBytes(genesis));
    public static string EntryIdOf(Entry e) => Mesh.CidOf(Json.CanonicalBytes(e));
    static byte[] Aad(string log, long seq) => Mesh.Utf8($"pm-log:{log}:{seq}");
    static long? Num(object? o) => o is long l ? l : o is double d && d == Math.Floor(d) ? (long)d : null;

    public static Entry Genesis(Mesh.Identity writer, string name) => new()
    {
        ["v"] = 1L, ["type"] = "pm-log", ["name"] = name, ["writer"] = writer.PublicKey, ["created"] = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(),
    };

    public static Entry Op(string table, string key, object? value) => new() { ["t"] = table, ["k"] = key, ["v"] = value };

    /// <summary>null when e validly follows prev (null for the first entry), else an error code.</summary>
    public static string? CheckEntry(Entry genesis, Entry e, Entry? prev)
    {
        if (Num(e.GetValueOrDefault("v")) != 1) return "bad_entry";
        if (e.GetValueOrDefault("log") as string != LogIdOf(genesis)) return "wrong_log";
        if (e.GetValueOrDefault("signer") as string != genesis.GetValueOrDefault("writer") as string) return "not_writer";
        if (!Mesh.VerifyObject(e)) return "bad_signature";
        long want = prev == null ? 1 : Num(prev["seq"])!.Value + 1;
        if (Num(e.GetValueOrDefault("seq")) != want) return "bad_seq";
        if (e.GetValueOrDefault("prev") as string != (prev == null ? null : EntryIdOf(prev))) return "bad_prev";
        if (e.GetValueOrDefault("data") is not string || Num(e.GetValueOrDefault("ts")) == null) return "bad_entry";
        return null;
    }

    public sealed class Writer
    {
        readonly Mesh.Identity id;
        readonly byte[] key;
        readonly string logId;
        public Entry? Last { get; private set; }

        public Writer(Mesh.Identity id, Entry genesis, byte[] key, Entry? last = null)
        {
            if (genesis.GetValueOrDefault("writer") as string != id.PublicKey) throw new MeshException("not_writer", "identity is not this log's writer");
            (this.id, this.key, logId, Last) = (id, key, LogIdOf(genesis), last);
        }

        public Entry Append(IEnumerable<Entry> ops)
        {
            long seq = Last == null ? 1 : Num(Last["seq"])!.Value + 1;
            var body = new Entry
            {
                ["v"] = 1L, ["log"] = logId, ["seq"] = seq, ["prev"] = Last == null ? null : EntryIdOf(Last),
                ["ts"] = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(),
                ["data"] = Mesh.B64Url(Mesh.Seal(key, Json.CanonicalBytes(ops.ToList()), Aad(logId, seq))),
            };
            Last = Mesh.SignObject(id, body);
            return Last;
        }
    }

    public static List<object?> DecryptEntry(Entry e, byte[] key) =>
        Json.Arr(Json.Parse(Mesh.Open(key, Mesh.FromB64Url((string)e["data"]!), Aad((string)e["log"]!, Num(e["seq"])!.Value))));

    public static SortedDictionary<string, SortedDictionary<string, object?>> Materialize(Entry genesis, IEnumerable<Entry> entries, byte[] key)
    {
        var tables = new SortedDictionary<string, SortedDictionary<string, object?>>(StringComparer.Ordinal);
        Entry? prev = null;
        foreach (var e in entries)
        {
            var err = CheckEntry(genesis, e, prev);
            if (err != null) throw new MeshException(err, $"seq {e.GetValueOrDefault("seq")}");
            foreach (var o in DecryptEntry(e, key))
            {
                var op = Json.Obj(o);
                var t = (string)op["t"]!;
                if (!tables.TryGetValue(t, out var tbl)) tables[t] = tbl = new SortedDictionary<string, object?>(StringComparer.Ordinal);
                if (op.GetValueOrDefault("v") == null) tbl.Remove((string)op["k"]!);
                else tbl[(string)op["k"]!] = op["v"];
            }
            prev = e;
        }
        return tables;
    }

    public static List<Entry> ValidPrefix(Entry genesis, IEnumerable<Entry> entries)
    {
        var o = new List<Entry>();
        foreach (var e in entries.OrderBy(x => Num(x.GetValueOrDefault("seq")) ?? 0))
        {
            if (CheckEntry(genesis, e, o.Count == 0 ? null : o[^1]) != null) break;
            o.Add(e);
        }
        return o;
    }

    /// <summary>The longest valid copy among replicas; throws "fork" when they disagree.</summary>
    public static List<Entry> Recover(Entry genesis, IEnumerable<IEnumerable<Entry>> candidates)
    {
        var chains = candidates.Select(c => ValidPrefix(genesis, c)).ToList();
        var best = chains.OrderByDescending(c => c.Count).FirstOrDefault() ?? [];
        foreach (var c in chains)
        {
            int n = Math.Min(c.Count, best.Count);
            if (n > 0 && EntryIdOf(c[n - 1]) != EntryIdOf(best[n - 1])) throw new MeshException("fork", $"replicas disagree at seq {n}");
        }
        return best;
    }
}
