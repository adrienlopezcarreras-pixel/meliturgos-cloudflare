using System;
using System.Collections.Generic;
using System.Globalization;
using System.Security.Cryptography;
using System.Text;

// Candidate canonical manifest encoder, NOT a reconciliation authority.
// No filesystem, IPC, signature, release or permission operation here.
// Only the future native adapter, under the shared execution-cycle lease,
// may construct the complete verified inventory. A hash alone proves nothing
// about completeness, quiescence, durable persistence or owner consent.
internal static class ViaNativeClosureManifest
{
    internal sealed class Entry
    {
        internal readonly string Lane, RequestId, Outcome, EvidenceSha256;
        internal Entry(string lane, string requestId, string outcome, string evidenceSha256)
        { Lane = lane; RequestId = requestId; Outcome = outcome; EvidenceSha256 = evidenceSha256; }
    }

    internal const int MaxEntries = 4096;
    static readonly CultureInfo Invariant = CultureInfo.InvariantCulture;
    static bool Hex(string value, int length)
    {
        if (value == null || value.Length != length) return false;
        foreach (char c in value)
            if (!((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f'))) return false;
        return true;
    }
    static bool MissionValid(string value)
    { return value == "companion" || value == "mel-max" || value == "lite" || value == "via-one"; }
    static bool RequestValid(Entry entry)
    {
        if (entry.Lane == "signed") return Hex(entry.RequestId, 32);
        if (entry.Lane != "generic") return false;
        Guid parsed;
        return Guid.TryParseExact(entry.RequestId, "D", out parsed) &&
            parsed.ToString("D") == entry.RequestId;
    }
    static bool OutcomeValid(string value)
    {
        return value == "ACKED_SUCCESS" || value == "ACKED_FAILURE" ||
            value == "CANCELLED_BEFORE_EXECUTION";
    }

    // Canonical ASCII bytes: LF only, final LF included, ordinal ordering
    // by lane then request ID. No culture-specific formatting. Reject all
    // unresolved/unknown/v1-unbound outcomes and duplicate identities.
    // The adapter must independently verify each evidence digest, the slot
    // binding, the completeness of the inventory, and the terminal semantics.
    internal static byte[] Encode(string slot, string mission, long generation,
        long revision, IEnumerable<Entry> inventory)
    {
        if (!Hex(slot, 64) || !MissionValid(mission) || generation <= 0 ||
            revision <= 0 || inventory == null)
            throw new ArgumentException("INVALID_MANIFEST_IDENTITY");
        var sorted = new SortedDictionary<string, Entry>(StringComparer.Ordinal);
        foreach (Entry entry in inventory)
        {
            if (entry == null || !RequestValid(entry) || !OutcomeValid(entry.Outcome) ||
                !Hex(entry.EvidenceSha256, 64))
                throw new ArgumentException("INVALID_OR_UNRESOLVED_ENTRY");
            string key = entry.Lane + "/" + entry.RequestId;
            if (sorted.Count >= MaxEntries || sorted.ContainsKey(key))
                throw new ArgumentException("DUPLICATE_OR_OVERSIZED_MANIFEST");
            sorted.Add(key, entry);
        }
        var body = new StringBuilder();
        body.Append("via.companion.closure-manifest.v1\n").Append(slot).Append('\n')
            .Append(mission).Append('\n').Append(generation.ToString(Invariant)).Append('\n')
            .Append(revision.ToString(Invariant)).Append('\n')
            .Append(sorted.Count.ToString(Invariant)).Append('\n');
        foreach (Entry entry in sorted.Values)
            body.Append(entry.Lane).Append('/').Append(entry.RequestId).Append('/')
                .Append(entry.Outcome).Append('/').Append(entry.EvidenceSha256).Append('\n');
        return Encoding.ASCII.GetBytes(body.ToString());
    }
    internal static string Sha256Hex(byte[] canonical)
    {
        if (canonical == null) throw new ArgumentNullException("canonical");
        using (var sha = SHA256.Create())
            return BitConverter.ToString(sha.ComputeHash(canonical)).Replace("-", "").ToLowerInvariant();
    }
}
