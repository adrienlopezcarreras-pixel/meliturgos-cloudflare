using System;
using System.Collections.Generic;

// Local candidate only; a remote revocation still needs a reliable delivery path.
internal sealed class ViaLocalRevocationFence
{
    readonly object gate = new object();
    readonly HashSet<Lease> active = new HashSet<Lease>();
    bool revoked;
    bool inCallback;

    internal sealed class Lease : IDisposable
    {
        readonly ViaLocalRevocationFence owner;
        readonly Action stop;
        internal bool stopped;

        internal Lease(ViaLocalRevocationFence owner, Action stop) { this.owner = owner; this.stop = stop; }

        internal void StopLocked()
        {
            if (stopped) return;
            owner.InvokeLocked(stop);
            stopped = true;
            owner.active.Remove(this);
        }

        public void Dispose()
        {
            lock (owner.gate) {
                owner.CheckNotReentrant();
                StopLocked();
            }
        }
    }

    void CheckNotReentrant()
    {
        if (inCallback) throw new InvalidOperationException("LOCAL_FENCE_REENTRANT");
    }

    void InvokeLocked(Action action)
    {
        CheckNotReentrant();
        inCallback = true;
        try { action(); }
        finally { inCallback = false; }
    }

    // Both actions must be bounded and stop must confirm termination before returning.
    internal Lease Admit(Action start, Action stop)
    {
        if (start == null) throw new ArgumentNullException("start");
        if (stop == null) throw new ArgumentNullException("stop");
        lock (gate) {
            CheckNotReentrant();
            if (revoked) throw new OperationCanceledException("LOCAL_FENCE_REVOKED");
            var lease = new Lease(this, stop);
            active.Add(lease);
            try {
                InvokeLocked(start);
                return lease;
            } catch (Exception startError) {
                try { lease.StopLocked(); }
                catch (Exception stopError) {
                    throw new AggregateException("LOCAL_FENCE_START_CLEANUP_FAILED", startError, stopError);
                }
                throw;
            }
        }
    }

    internal void Revoke()
    {
        lock (gate) {
            CheckNotReentrant();
            revoked = true;
            var failures = new List<Exception>();
            foreach (var lease in new List<Lease>(active)) {
                try { lease.StopLocked(); }
                catch (Exception ex) { failures.Add(ex); }
            }
            if (failures.Count != 0) throw new AggregateException("LOCAL_FENCE_STOP_FAILED", failures);
        }
    }

    internal void ThrowIfRevoked()
    {
        lock (gate) {
            CheckNotReentrant();
            if (revoked) throw new OperationCanceledException("LOCAL_FENCE_REVOKED");
        }
    }
}
