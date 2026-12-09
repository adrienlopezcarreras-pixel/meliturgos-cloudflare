using System;
using System.Collections.Generic;
using System.IO;
using System.Text;
using System.Globalization;

// Isolated execution-fence candidate. NOT an IPC server or permission grant.
// One instance represents one already-authenticated local slot. The future
// engine integration must own this instance, validate identity and consent,
// and use the same fence at every physical execution entry point.
// Never create an instance from an untrusted LITE receipt or a chat title.
internal sealed class ViaLocalExecutionFence
{
    internal sealed class Ticket
    {
        internal readonly string Nonce;
        internal Ticket(string nonce) { Nonce = nonce; }
    }

    internal sealed class Observation
    {
        internal readonly bool Closing, OwnerStopped, HasUnsettledExecution;
        internal readonly bool CanFinalize = false;
        internal Observation(bool closing, bool stopped, bool unsettled)
        { Closing = closing; OwnerStopped = stopped; HasUnsettledExecution = unsettled; }
        // Diagnostic only: a drained in-process fence is not proof of global
        // native quiescence, durable receipt reconciliation or safe reassignment.
        internal bool DrainCandidate { get { return Closing && !HasUnsettledExecution; } }
    }

    readonly object sync = new object();
    readonly string slotId, mission;
    readonly long generation, deadlineMs;
    readonly HashSet<string> consumed = new HashSet<string>(StringComparer.Ordinal);
    long lastMs;
    bool closing, stopped;
    Ticket outstanding;
    bool executionStarted;
    const int MaxNonces = 4096;
    const long MaxDurationMs = 1800000;

    static bool Hex64(string value)
    {
        if (value == null || value.Length != 64) return false;
        foreach (char c in value)
            if (!((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f'))) return false;
        return true;
    }

    static bool MissionValid(string value)
    { return value == "companion" || value == "mel-max" || value == "lite" || value == "via-one"; }

    // nowMs and expiryMs are from the same trusted monotonic clock, not a
    // request field or wall-clock timestamp. Startup/recovery and generation
    // persistence belong to the future authenticated integration.
    internal ViaLocalExecutionFence(string id, string ownerMission, long gen, long nowMs, long expiryMs)
    {
        if (!Hex64(id) || !MissionValid(ownerMission) || gen <= 0 ||
            nowMs < 0 || expiryMs <= nowMs || expiryMs - nowMs > MaxDurationMs)
            throw new ArgumentException("INVALID_LOCAL_SLOT");
        slotId = id; mission = ownerMission; generation = gen;
        lastMs = nowMs; deadlineMs = expiryMs;
    }

    bool Matches(string id, string ownerMission, long gen)
    { return id == slotId && ownerMission == mission && gen == generation; }

    void AdvanceClock(long nowMs)
    {
        if (nowMs < lastMs) { closing = true; return; }
        lastMs = nowMs;
        if (nowMs >= deadlineMs) closing = true;
    }

    // A non-null ticket is only a local veto check, never sufficient to
    // authorize input. Keep all existing owner, permission, and context gates.
    internal Ticket TryEnter(string id, string ownerMission, long gen, string nonce, long nowMs)
    {
        lock (sync)
        {
            AdvanceClock(nowMs);
            if (closing || stopped || outstanding != null || !Matches(id, ownerMission, gen) ||
                !Hex64(nonce) || consumed.Contains(nonce)) return null;
            if (consumed.Count >= MaxNonces) { closing = true; return null; }
            consumed.Add(nonce);
            outstanding = new Ticket(nonce);
            executionStarted = false;
            return outstanding;
        }
    }

    // Second veto at the execution boundary. The future engine must place
    // this check at its serialized input boundary, retain all existing guards,
    // and reconcile any action authorized before a concurrent STOP/release.
    internal bool TryBeginExecution(Ticket ticket, long nowMs)
    {
        lock (sync)
        {
            AdvanceClock(nowMs);
            if (closing || stopped || executionStarted || ticket == null ||
                !Object.ReferenceEquals(ticket, outstanding)) return false;
            executionStarted = true;
            return true;
        }
    }

    // Reserved but never started: only the trusted execution adapter may
    // cancel its exact ticket. Its nonce stays consumed for this generation.
    internal bool CancelBeforeExecution(Ticket ticket)
    {
        lock (sync)
        {
            if (executionStarted || ticket == null || !Object.ReferenceEquals(ticket, outstanding)) return false;
            outstanding = null;
            return true;
        }
    }

    // Call only from the actual execution path after its terminal outcome is
    // durably recorded and verified. Failed/uncertain writes keep the ticket
    // outstanding. A caller-provided idle flag is not accepted.
    internal bool RecordDurableOutcome(Ticket ticket)
    {
        lock (sync)
        {
            if (!executionStarted || ticket == null || !Object.ReferenceEquals(ticket, outstanding)) return false;
            outstanding = null;
            executionStarted = false;
            return true;
        }
    }

    // The slot owner requests closure immediately, not at expiry. No renewal,
    // re-open, or terminal release operation exists on this isolated fence.
    internal bool RequestRelease(string id, string ownerMission, long gen, long nowMs)
    {
        lock (sync)
        {
            AdvanceClock(nowMs);
            if (!Matches(id, ownerMission, gen)) return false;
            closing = true;
            return true;
        }
    }

    internal void OwnerStop()
    {
        lock (sync) { stopped = true; closing = true; }
    }

    internal Observation Inspect(long nowMs)
    {
        lock (sync)
        {
            AdvanceClock(nowMs);
            return new Observation(closing, stopped, outstanding != null);
        }
    }
}

// Persistent, fail-closed slot recovery marker. Candidate only, no clear or
// finalization API. The native integration must supply an owner-protected,
// fixed local directory, enforce SID/ACL/reparse checks and ensure this is
// the single marker path used by every execution entry point. This does not
// defend against malicious code running as the same trusted owner/admin.
internal static class ViaLocalSlotRecoveryMarker
{
    internal const string FileName = "via-local-slot-unreconciled.v1";
    static bool Hex64(string value)
    {
        if (value == null || value.Length != 64) return false;
        foreach (char c in value)
            if (!((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f'))) return false;
        return true;
    }

    // Create before admitting any action. CreateNew is the atomic winner
    // selection even when another process has the same path. Never overwrite,
    // delete, or interpret an old/incomplete marker as a completed release.
    internal static bool TryCreate(string trustedDirectory, string requestId, string mission, long createdRevision)
    {
        if (!Hex64(requestId) || createdRevision <= 0 ||
            !(mission == "companion" || mission == "mel-max" || mission == "lite" || mission == "via-one"))
            return false;
        try {
            if (String.IsNullOrEmpty(trustedDirectory) || !Path.IsPathRooted(trustedDirectory)) return false;
            string directory = Path.GetFullPath(trustedDirectory);
            // Reject UNC/device paths and non-fixed volumes. Check every
            // ancestor, not just the leaf: a normal child under a junction
            // is not an independently trusted local directory.
            string root = Path.GetPathRoot(directory);
            if (String.IsNullOrEmpty(root) || root.Length != 3 || root[1] != ':' ||
                root[2] != Path.DirectorySeparatorChar || new DriveInfo(root).DriveType != DriveType.Fixed)
                return false;
            for (DirectoryInfo part = new DirectoryInfo(directory); part != null; part = part.Parent)
                if (!part.Exists || (part.Attributes & FileAttributes.ReparsePoint) != 0) return false;
            // These are preflight checks, not a handle-bound guarantee against
            // directory replacement. The trusted adapter must protect the
            // directory and its ancestors against concurrent mutation.
            string path = Path.Combine(directory, FileName);
            byte[] data = Encoding.ASCII.GetBytes("via.local-slot-recovery.v1\n" + requestId + "\n" +
                mission + "\n" + createdRevision.ToString(CultureInfo.InvariantCulture) + "\n");
            using (var stream = new FileStream(path, FileMode.CreateNew, FileAccess.Write, FileShare.None, 4096, FileOptions.WriteThrough))
            {
                stream.Write(data, 0, data.Length);
                stream.Flush(true);
            }
            return true;
        } catch { return false; }
        // On failed write/flush the marker may remain. Do not remove it.
        // An existing marker, invalid directory or unavailable storage vetoes
        // new control. A successful marker is not a permission grant.
    }
}
