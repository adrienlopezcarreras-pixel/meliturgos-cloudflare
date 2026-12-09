using System;
using System.Threading;
using System.IO;
using System.Diagnostics;

internal static class ViaLocalExecutionFenceSmoke
{
    static readonly string Id = new string('a',64);
    static string N(char c) { return new string(c,64); }
    static void Check(bool ok,string reason) { if (!ok) throw new Exception(reason); }
    static ViaLocalExecutionFence NewFence() { return new ViaLocalExecutionFence(Id,"companion",7,100,1800100); }
    public static int Main(string[] args)
    {
        try {
            if(args.Length==2 && args[0]=="--marker-child")
                return ViaLocalSlotRecoveryMarker.TryCreate(args[1],Id,"companion",7)?0:3;
            if(args.Length!=0)return 9;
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

            // Cancellation consumes the reservation nonce even without input.
            f=NewFence();
            ticket=f.TryEnter(Id,"companion",7,N('b'),101);
            Check(ticket!=null && f.CancelBeforeExecution(ticket),"CANCEL_RESERVATION");
            Check(!f.CancelBeforeExecution(ticket),"DOUBLE_CANCEL");
            Check(f.TryEnter(Id,"companion",7,N('b'),102)==null,"CANCELLED_NONCE_REPLAY");
            var replacement=f.TryEnter(Id,"companion",7,N('c'),103);
            Check(replacement!=null && !f.TryBeginExecution(ticket,103),"STALE_TICKET_BEGIN");
            Check(!f.CancelBeforeExecution(ticket),"STALE_TICKET_CANCEL");
            Check(f.TryBeginExecution(replacement,104),"REPLACEMENT_BEGIN");
            Check(!f.RecordDurableOutcome(ticket),"STALE_TICKET_RECEIPT");
            Check(f.RecordDurableOutcome(replacement),"REPLACEMENT_RECEIPT");

            // Exhaustion must latch closure, never evict a consumed nonce.
            f=NewFence();
            for(int i=0;i<4096;i++) {
                string nonce=i.ToString("x64",System.Globalization.CultureInfo.InvariantCulture);
                ticket=f.TryEnter(Id,"companion",7,nonce,101+i);
                Check(ticket!=null && f.CancelBeforeExecution(ticket),"NONCE_CAP_PREMATURE");
            }
            Check(f.TryEnter(Id,"companion",7,N('f'),5000)==null,"NONCE_CAP_BYPASS");
            Check(f.Inspect(5001).Closing && !f.Inspect(5001).CanFinalize,"NONCE_CAP_NOT_LATCHED");
            Check(f.TryEnter(Id,"companion",7,new string('0',64),5002)==null,"NONCE_CAP_REOPENED");
            Console.WriteLine("PASS cancellation replay, stale tickets and nonce exhaustion");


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
            // Actual filesystem persistence across independent process starts.
            string root=Path.Combine(Path.GetTempPath(),"via-marker-"+Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(root);
            try {
                string exe=Process.GetCurrentProcess().MainModule.FileName;
                string marker=Path.Combine(root,ViaLocalSlotRecoveryMarker.FileName);
                var psi=new ProcessStartInfo(exe,"--marker-child \""+root+"\""){UseShellExecute=false,CreateNoWindow=true};
                using(var p1=Process.Start(psi))
                using(var p2=Process.Start(psi)) {
                    Check(p1.WaitForExit(10000) && p2.WaitForExit(10000),"MARKER_CHILD_TIMEOUT");
                    Check((p1.ExitCode==0 && p2.ExitCode==3)||(p1.ExitCode==3 && p2.ExitCode==0),"MARKER_TWO_WINNERS_OR_NO_WINNER");
                }
                Check(File.ReadAllText(marker)=="via.local-slot-recovery.v1\n"+Id+"\ncompanion\n7\n","MARKER_CONTENT");
                using(var p3=Process.Start(psi)) {
                    Check(p3.WaitForExit(10000)&&p3.ExitCode==3,"RESTART_REOPENED_SLOT");
                }
                Check(!ViaLocalSlotRecoveryMarker.TryCreate(root,N('f'),"mel-max",8),"NEW_GENERATION_BYPASS");
                // Fault fixture only: a truncated marker is still a veto.
                File.WriteAllBytes(marker,new byte[0]);
                Check(!ViaLocalSlotRecoveryMarker.TryCreate(root,Id,"companion",7),"EMPTY_MARKER_BYPASS");
                Check(!ViaLocalSlotRecoveryMarker.TryCreate(Path.Combine(root,"missing"),Id,"companion",7),"MISSING_STORAGE_BYPASS");
                Check(!ViaLocalSlotRecoveryMarker.TryCreate(root,Id,"companion",0),"INVALID_GENERATION");
                Check(!ViaLocalSlotRecoveryMarker.TryCreate("relative",Id,"companion",7),"RELATIVE_STORAGE");
                string physical=Path.Combine(root,"physical");
                string nested=Path.Combine(physical,"nested");
                string junction=Path.Combine(root,"junction");
                Directory.CreateDirectory(nested);
                // Windows junction fixture; no administrator privilege or network
                // required. Remove junction without traversing it during cleanup.
                try {
                    var mk=new ProcessStartInfo(Path.Combine(Environment.SystemDirectory,"cmd.exe"),
                        "/d /c mklink /J \""+junction+"\" \""+physical+"\""){UseShellExecute=false,CreateNoWindow=true};
                    using(var child=Process.Start(mk)){
                        Check(child.WaitForExit(10000),"JUNCTION_FIXTURE_TIMEOUT");
                        Check(child.ExitCode==0,"JUNCTION_FIXTURE_FAILED");
                    }
                    Check((File.GetAttributes(junction)&FileAttributes.ReparsePoint)!=0,"JUNCTION_FIXTURE_NOT_REPARSE");
                    Check(!ViaLocalSlotRecoveryMarker.TryCreate(junction,Id,"companion",7),"JUNCTION_LEAF_ACCEPTED");
                    Check(!ViaLocalSlotRecoveryMarker.TryCreate(Path.Combine(junction,"nested"),Id,"companion",7),"JUNCTION_ANCESTOR_ACCEPTED");
                    Check(!File.Exists(Path.Combine(physical,ViaLocalSlotRecoveryMarker.FileName)),"JUNCTION_WRITE");
                    Check(!File.Exists(Path.Combine(nested,ViaLocalSlotRecoveryMarker.FileName)),"JUNCTION_CHILD_WRITE");
                    Check(ViaLocalSlotRecoveryMarker.TryCreate(nested,Id,"companion",7),"FIXED_PHYSICAL_CHILD_REJECTED");
                } finally {
                    if(Directory.Exists(junction))Directory.Delete(junction);
                }
                Console.WriteLine("PASS local path preflight: relative path, junction leaf and ancestor, direct fixed directory");
                Console.WriteLine("PASS persistent recovery marker: competing processes, restart, new generation and incomplete marker");
            } finally { Directory.Delete(root,true); }
            Console.WriteLine("LOCAL_EXECUTION_FENCE_CONTRACT_OK; isolated model, no physical input or terminal release");
            return 0;
        } catch(Exception e) { Console.Error.WriteLine(e); return 1; }
    }
}
