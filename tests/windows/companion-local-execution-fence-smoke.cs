using System;
using System.Threading;

internal static class ViaLocalExecutionFenceSmoke
{
    static readonly string Id = new string('a',64);
    static string N(char c) { return new string(c,64); }
    static void Check(bool ok,string reason) { if (!ok) throw new Exception(reason); }
    static ViaLocalExecutionFence NewFence() { return new ViaLocalExecutionFence(Id,"companion",7,100,1800100); }
    public static int Main()
    {
        try {
            var f=NewFence();
            var ticket=f.TryEnter(Id,"companion",7,N('b'),101);
            Check(ticket!=null,"INITIAL_VETO");
            Check(f.TryBeginExecution(ticket,101),"INITIAL_BEGIN");
            Check(!f.TryBeginExecution(ticket,101),"DOUBLE_BEGIN");
            Check(f.TryEnter(Id,"companion",7,N('c'),102)==null,"OVERLAPPING_ENTRY");
            Check(f.RequestRelease(Id,"companion",7,120100),"EARLY_RELEASE");
            Check(f.Inspect(120101).Closing && f.Inspect(120101).HasUnsettledExecution,"UNCERTAIN_LOST");
            Check(f.TryEnter(Id,"companion",7,N('d'),120102)==null,"ENTRY_AFTER_RELEASE");
            Check(!f.RecordDurableOutcome(new ViaLocalExecutionFence.Ticket(N('b'))),"FORGED_TICKET");
            Check(f.RecordDurableOutcome(ticket),"EXACT_RECEIPT_REJECTED");
            Check(!f.RecordDurableOutcome(ticket),"RECEIPT_REPLAY");
            Check(f.Inspect(120103).DrainCandidate && !f.Inspect(120103).CanFinalize,"DRAIN_IS_NOT_RELEASE");
            Check(f.TryEnter(Id,"companion",7,N('b'),120104)==null,"REOPENED");
            Console.WriteLine("PASS early release and unresolved receipt");

            f=NewFence();
            Check(!f.RequestRelease(N('f'),"companion",7,101),"WRONG_SLOT");
            Check(f.TryEnter(Id,"mel-max",7,N('b'),102)==null,"WRONG_MISSION");
            Check(f.TryEnter(Id,"companion",6,N('b'),103)==null,"WRONG_GENERATION");
            ticket=f.TryEnter(Id,"companion",7,N('b'),104);
            Check(ticket!=null && f.TryBeginExecution(ticket,104) && f.RecordDurableOutcome(ticket),"VALID_OUTCOME");
            Check(f.TryEnter(Id,"companion",7,N('b'),105)==null,"NONCE_REPLAY");
            Check(f.TryEnter(Id,"companion",7,N('c'),1800100)==null,"EXPIRED");
            Check(f.Inspect(1800101).Closing,"EXPIRY_NOT_LATCHED");
            Console.WriteLine("PASS identity, nonce, expiry");

            f=NewFence(); f.OwnerStop();
            Check(f.TryEnter(Id,"companion",7,N('b'),101)==null && f.Inspect(102).OwnerStopped,"STOP_BYPASSED");
            f=NewFence(); f.Inspect(200);
            Check(f.TryEnter(Id,"companion",7,N('b'),199)==null && f.Inspect(201).Closing,"CLOCK_REGRESSION");
            Console.WriteLine("PASS STOP and monotonic clock");

            foreach(string cause in new[]{"release","stop","expiry"}) {
                f=NewFence(); ticket=f.TryEnter(Id,"companion",7,N('b'),101);
                Check(ticket!=null && !f.RecordDurableOutcome(ticket),"UNSTARTED_RECEIPT");
                long now=102;
                if(cause=="release")Check(f.RequestRelease(Id,"companion",7,now),"RELEASE_REQUEST");
                else if(cause=="stop")f.OwnerStop();
                else now=1800100;
                Check(!f.TryBeginExecution(ticket,now),"BEGIN_AFTER_"+cause);
                Check(!f.Inspect(now).DrainCandidate,"UNSETTLED_RESERVATION");
                Check(f.CancelBeforeExecution(ticket),"CANCEL_UNSTARTED");
                Check(f.Inspect(now).DrainCandidate && !f.Inspect(now).CanFinalize,"CANCEL_IS_NOT_FINALIZATION");
            }
            f=NewFence();ticket=f.TryEnter(Id,"companion",7,N('b'),101);
            Check(f.TryBeginExecution(ticket,102),"BEGIN_BEFORE_STOP");f.OwnerStop();
            Check(!f.CancelBeforeExecution(ticket) && f.Inspect(103).HasUnsettledExecution,"STOP_DROPPED_STARTED_TICKET");
            Check(f.RecordDurableOutcome(ticket),"STOPPED_RECEIPT");
            Console.WriteLine("PASS separate pre-execution veto and cancellation");

            for (int i=0;i<100;i++) {
                f=NewFence();
                ViaLocalExecutionFence.Ticket a=null,b=null;
                using(var start=new ManualResetEvent(false)) {
                    var t1=new Thread(()=>{start.WaitOne();a=f.TryEnter(Id,"companion",7,N('b'),101);});
                    var t2=new Thread(()=>{start.WaitOne();b=f.TryEnter(Id,"companion",7,N('c'),101);});
                    t1.Start(); t2.Start(); start.Set(); t1.Join(); t2.Join();
                }
                Check((a==null)!=(b==null),"CONCURRENT_ADMISSION");
                Check(f.TryBeginExecution(a??b,102),"RACE_BEGIN");
                Check(f.RequestRelease(Id,"companion",7,102),"RACE_RELEASE");
                Check(!f.Inspect(103).DrainCandidate,"RACE_DRAIN_PREMATURE");
                Check(f.RecordDurableOutcome(a??b) && f.Inspect(104).DrainCandidate && !f.Inspect(104).CanFinalize,"RACE_RECONCILIATION");
            }
            Console.WriteLine("PASS 100 concurrent admission races");
            Console.WriteLine("LOCAL_EXECUTION_FENCE_CONTRACT_OK; isolated model, no physical input or terminal release");
            return 0;
        } catch(Exception e) { Console.Error.WriteLine(e); return 1; }
    }
}
