using System;
using System.IO;
using System.Text;
using System.Security.Cryptography;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Threading;
using System.Reflection;

internal static class ViaLocalActionJournalSmoke
{
    static int checks;
    static string H(char c) { return new string(c,64); }
    static void Check(bool ok,string label)
    { if(!ok)throw new Exception(label);checks++;Console.WriteLine("PASS "+label); }
    static void Reject(Action action,string label)
    {
        try { action(); }
        catch(ArgumentException) { Check(true,label);return; }
        catch(InvalidOperationException) { Check(true,label);return; }
        catch(InvalidDataException) { Check(true,label);return; }
        catch(IOException) { Check(true,label);return; }
        catch(CryptographicException) { Check(true,label);return; }
        catch(FormatException) { Check(true,label);return; }
        throw new Exception(label);
    }
    static ViaLocalActionJournal.Binding Binding(char action,int attempt,long revision,char nonce='0')
    { return new ViaLocalActionJournal.Binding(H(action),attempt,H('c'),H('d'),H('e'),new string(nonce=='0'?(action=='b'?'f':action):nonce,32),H('1'),H('2'),revision); }
    static ViaLocalActionReceiptContract.Query Query(char action,int attempt,string payload=null)
    { return new ViaLocalActionReceiptContract.Query(H('a'),H(action),attempt,payload??H('c'),H('d'),H('e')); }
    static string Snapshot(string path)
    {
        string[] entries=Directory.GetFiles(path);
        Array.Sort(entries,StringComparer.Ordinal);
        var text=new StringBuilder();
        using(var sha=SHA256.Create())
            foreach(string entry in entries)text.Append(Path.GetFileName(entry)).Append(':').Append(Convert.ToBase64String(sha.ComputeHash(File.ReadAllBytes(entry)))).Append('\n');
        return text.ToString();
    }
    static FileStream OpenLane(string path)
    { return new FileStream(path,FileMode.OpenOrCreate,FileAccess.ReadWrite,FileShare.None); }

    // Test-only minting of the private one-use approval token. It bypasses the
    // interactive dialog so CI can qualify DPAPI, ACL, path/pin binding and
    // failure semantics; it never creates an owner grant or runs an action.
    static ViaLocalActionJournal ProvisionProducerStoreFixture(string directory,string lane,string device,
        string nativeHash,string engineHash,char identity,FileStream held)
    {
        string ownerSid;
        using(var owner=WindowsIdentity.GetCurrent())ownerSid=owner.User.Value;
        Type approvalType=typeof(ViaLocalActionJournal).GetNestedType("OwnerProvisioningApproval",
            BindingFlags.Public|BindingFlags.NonPublic);
        Type[] signature={typeof(string),typeof(string),typeof(string),typeof(string),typeof(string),
            typeof(string),typeof(string),typeof(FileStream),typeof(int),typeof(long)};
        object approval=InvokePrivate(approvalType,null,"Create",new object[]{Path.GetFullPath(directory),
            Path.GetFullPath(lane),device,nativeHash,engineHash,H(identity),ownerSid,held,
            Thread.CurrentThread.ManagedThreadId,DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()+30000});
        return (ViaLocalActionJournal)InvokePrivate(typeof(ViaLocalActionJournal),null,
            "ProvisionProducerStore",new object[]{approval});
    }
    static ViaLocalActionJournal OpenProducerStoreFixture(string directory,string lane,string device,
        string nativeHash,string engineHash,FileStream held)
    {
        return (ViaLocalActionJournal)InvokePrivate(typeof(ViaLocalActionJournal),null,
            "OpenExistingProducerStore",new object[]{directory,lane,device,nativeHash,engineHash,held});
    }

    // Invoke the actual private phase boundary to simulate termination at
    // an exact durable write boundary without exposing a production fault hook.
    static void InvokePhase(ViaLocalActionJournal journal,string method,FileStream held,long revision,string phase,byte[] record)
    {
        var entry=typeof(ViaLocalActionJournal).GetMethod(method,BindingFlags.Instance|BindingFlags.NonPublic);
        if(entry==null)throw new Exception("MISSING_PHASE_BOUNDARY");
        try { entry.Invoke(journal,new object[]{held,revision,phase,record}); }
        catch(TargetInvocationException ex) { if(ex.InnerException==null)throw;throw ex.InnerException; }
    }



    static ViaLocalImmediateActionRequestV2 ImmediateRequest(string phase,string nonce,long revision,string receipt,long issued)
    {
        return new ViaLocalImmediateActionRequestV2(
            ViaLocalImmediateActionRequestV2.ProtocolName,phase,H('c'),H('a'),1,H('1'),H('2'),H('3'),
            nonce,42,1,134000000000000000L,H('4'),H('5'),H('6'),revision,receipt,issued);
    }

    static ViaLocalImmediateActionReceiptV2 ImmediateTerminalFixture(ViaLocalImmediateActionRequestV2 r,
        long issued,string outcome="completed",string context=null,string nonce=null,string engine=null)
    {
        return new ViaLocalImmediateActionReceiptV2(r.Challenge,r.ActionId,r.Attempt,
            r.PayloadSha256,r.TargetSha256,context??r.ContextSha256,nonce??r.NativeNonce,
            outcome,outcome!="completed",H('7'),outcome=="completed"?H('f'):"",11,
            r.Pid,r.Session,r.ProcessCreationFiletime,r.ClientSha256,r.NativeSha256,
            engine??r.EngineSha256,"LOCAL_ONLY",issued);
    }

    static ViaLocalImmediateActionAttestationV2 BeforeFixture(ViaLocalImmediateActionRequestV2 r,
        long issued,string outcome="READY",string challenge=null)
    {
        return new ViaLocalImmediateActionAttestationV2("BEFORE",challenge??r.Challenge,
            r.ActionId,r.Attempt,r.PayloadSha256,r.TargetSha256,r.ContextSha256,outcome,
            outcome=="READY"?r.ContextSha256:"","","",false,"",0,r.Pid,r.Session,
            r.ProcessCreationFiletime,r.ClientSha256,r.NativeSha256,r.EngineSha256,issued);
    }

    static void RunImmediateActionSequenceGuard()
    {
        long now=DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        var guard=new ViaLocalImmediateActionSequenceGuard();
        var before=ImmediateRequest("BEFORE","",0,"",now-3000);
        byte[] beforeFrame=before.EncodeFrame();
        var parsed=ViaLocalImmediateActionRequestV2.ParseFrame(beforeFrame);
        var joined=new byte[beforeFrame.Length+3];
        Array.Copy(beforeFrame,joined,beforeFrame.Length);
        joined[beforeFrame.Length]=(byte)'x';joined[beforeFrame.Length+1]=10;joined[beforeFrame.Length+2]=10;
        using(var stream=new System.IO.MemoryStream(joined)) {
            byte[] one=ViaLocalImmediateActionRequestV2.ReadFrame(stream,ViaLocalImmediateActionRequestV2.MaxFrame);
            Check(System.Linq.Enumerable.SequenceEqual(one,beforeFrame),"IMMEDIATE_V2_READ_ONE_FRAME");
            Check(stream.Position==beforeFrame.Length&&stream.ReadByte()==(byte)'x',
                "IMMEDIATE_V2_READ_NO_AHEAD");
        }
        using(var truncated=new System.IO.MemoryStream(new byte[]{(byte)'{',(byte)'}'}))
            Reject(()=>ViaLocalImmediateActionRequestV2.ReadFrame(truncated,16),"IMMEDIATE_V2_READ_TRUNCATED");
        using(var empty=new System.IO.MemoryStream(new byte[]{10}))
            Reject(()=>ViaLocalImmediateActionRequestV2.ReadFrame(empty,16),"IMMEDIATE_V2_READ_EMPTY");
        using(var overStream=new System.IO.MemoryStream(new byte[]{(byte)'a',(byte)'b',(byte)'c',(byte)'d',10}))
            Reject(()=>ViaLocalImmediateActionRequestV2.ReadFrame(overStream,4),"IMMEDIATE_V2_READ_OVERSIZE");
        Check(ViaLocalImmediateActionRequestV2.PipeName==@"\\.\pipe\VIA.Companion.ImmediateActivation.v2"&&
            ViaLocalImmediateActionRequestV2.PipeName!=@"\\.\pipe\VIA.Companion.LocalStatus.v1"&&
            ViaLocalImmediateActionRequestV2.PipeName!=@"\\.\pipe\VIA.Companion.LocalActionReceipt.v1",
            "IMMEDIATE_V2_PIPE_DEDICATED");
        Check(parsed.Phase=="BEFORE"&&parsed.Challenge==before.Challenge,"IMMEDIATE_V2_WIRE_ROUNDTRIP");

        parsed.RequireAuthenticatedPeer(42,1,134000000000000000L,H('4'),H('5'),H('6'));
        Check(true,"IMMEDIATE_V2_AUTHENTICATED_PEER_BINDING_MATCH");
        Reject(()=>parsed.RequireAuthenticatedPeer(43,1,134000000000000000L,H('4'),H('5'),H('6')),
            "IMMEDIATE_V2_AUTHENTICATED_PID_MISMATCH");
        Reject(()=>parsed.RequireAuthenticatedPeer(42,2,134000000000000000L,H('4'),H('5'),H('6')),
            "IMMEDIATE_V2_AUTHENTICATED_SESSION_MISMATCH");
        Reject(()=>parsed.RequireAuthenticatedPeer(42,1,134000000000000001L,H('4'),H('5'),H('6')),
            "IMMEDIATE_V2_AUTHENTICATED_CREATION_MISMATCH");
        Reject(()=>parsed.RequireAuthenticatedPeer(42,1,134000000000000000L,H('9'),H('5'),H('6')),
            "IMMEDIATE_V2_AUTHENTICATED_CLIENT_PIN_MISMATCH");
        Reject(()=>parsed.RequireAuthenticatedPeer(42,1,134000000000000000L,H('4'),H('9'),H('6')),
            "IMMEDIATE_V2_AUTHENTICATED_NATIVE_PIN_MISMATCH");
        Reject(()=>parsed.RequireAuthenticatedPeer(42,1,134000000000000000L,H('4'),H('5'),H('9')),
            "IMMEDIATE_V2_AUTHENTICATED_ENGINE_PIN_MISMATCH");
        string wire=Encoding.ASCII.GetString(beforeFrame);
        Reject(()=>ViaLocalImmediateActionRequestV2.ParseFrame(Encoding.ASCII.GetBytes(wire.Replace("\"phase\":\"BEFORE\"","\"phase\":\"BEFORE\",\"phase\":\"BEFORE\""))),"IMMEDIATE_V2_WIRE_DUPLICATE");
        Reject(()=>ViaLocalImmediateActionRequestV2.ParseFrame(Encoding.ASCII.GetBytes(wire.Replace("}\n",",\"command\":\"x\"}\n"))),"IMMEDIATE_V2_WIRE_UNKNOWN_FIELD");
        Reject(()=>ViaLocalImmediateActionRequestV2.ParseFrame(Encoding.ASCII.GetBytes(wire.Replace("\"native_nonce\":\"\"","\"native_nonce\":null"))),"IMMEDIATE_V2_WIRE_NULL");
        Reject(()=>ViaLocalImmediateActionRequestV2.ParseFrame(Encoding.ASCII.GetBytes(wire.Replace("\"attempt\":1","\"attempt\":\"1\""))),"IMMEDIATE_V2_WIRE_NUMBER_AS_STRING");
        Reject(()=>ViaLocalImmediateActionRequestV2.ParseFrame(Encoding.ASCII.GetBytes(wire.Replace("\"attempt\":1","\"attempt\":01"))),"IMMEDIATE_V2_WIRE_NONCANONICAL_NUMBER");
        Reject(()=>ViaLocalImmediateActionRequestV2.ParseFrame(Encoding.ASCII.GetBytes(wire.Replace("}\n","}\n{}\n"))),"IMMEDIATE_V2_WIRE_TRAILING_FRAME");
        Reject(()=>ViaLocalImmediateActionRequestV2.ParseFrame(Encoding.ASCII.GetBytes(wire.Replace("\n","\r\n"))),"IMMEDIATE_V2_WIRE_CRLF");
        Reject(()=>ViaLocalImmediateActionRequestV2.ParseFrame(Encoding.ASCII.GetBytes(wire.Substring(0,wire.Length-1))),"IMMEDIATE_V2_WIRE_MISSING_LF");
        var over=new byte[4097];Array.Copy(beforeFrame,over,Math.Min(beforeFrame.Length,over.Length-1));over[over.Length-1]=10;
        Reject(()=>ViaLocalImmediateActionRequestV2.ParseFrame(over),"IMMEDIATE_V2_WIRE_OVERSIZE");

        var attempt=ImmediateRequest("TRY_ONCE",new string('b',32),8,"",now-2000);
        Reject(()=>guard.Accept(attempt),"IMMEDIATE_V2_SEQUENCE_REJECT_TRY_BEFORE");
        Check(guard.CurrentPhase=="","IMMEDIATE_V2_SEQUENCE_REJECT_NO_ADVANCE");
        guard.Accept(before);
        Check(guard.CurrentPhase=="BEFORE","IMMEDIATE_V2_SEQUENCE_BEFORE");
        var signFailure=new ViaLocalImmediateActionSequenceGuard();
        signFailure.Accept(before);
        Reject(()=>signFailure.SignPreparedBeforeReady(ImmediateRequest("BEFORE","",0,"",now-3000),
            null,"",null,H('5'),H('6'),8,null,H('4'),H('1'),H('2'),H('3'),H('4'),H('5'),H('6')),
            "IMMEDIATE_V2_READY_SIGN_RECONSTRUCTED_REQUEST_REFUSED");
        Reject(()=>signFailure.SignPreparedBeforeReady(before,null,"",null,H('5'),H('6'),8,null,
            H('4'),H('1'),H('2'),H('3'),H('4'),H('5'),H('6')),"IMMEDIATE_V2_READY_SIGN_INVALID_PREPARATION_REFUSED");
        Reject(()=>signFailure.SignPreparedBeforeReady(before,null,"",null,H('5'),H('6'),8,null,
            H('4'),H('1'),H('2'),H('3'),H('4'),H('5'),H('6')),"IMMEDIATE_V2_READY_SIGN_SECOND_ATTEMPT_REFUSED");
        Reject(()=>signFailure.BindBeforeAttestation(BeforeFixture(before,now-2500)),
            "IMMEDIATE_V2_READY_SIGN_FAILURE_NO_FALLBACK");
        Reject(()=>signFailure.Accept(attempt),"IMMEDIATE_V2_READY_SIGN_FAILURE_NO_TRY");

        var ready=BeforeFixture(before,now-2500);
        Reject(()=>guard.Accept(attempt),"IMMEDIATE_V2_TRY_WITHOUT_READY_REFUSED");
        Reject(()=>guard.BindBeforeAttestation(BeforeFixture(before,now-2500,challenge:H('9'))),"IMMEDIATE_V2_READY_OTHER_CHALLENGE_REFUSED");
        Reject(()=>guard.BindBeforeAttestation(BeforeFixture(before,now-3500)),"IMMEDIATE_V2_READY_PRECEDES_BEFORE_REFUSED");
        var refused=new ViaLocalImmediateActionSequenceGuard();
        refused.Accept(before);
        refused.BindBeforeAttestation(BeforeFixture(before,now-2500,"NOT_ADMITTED_DENIED"));
        Reject(()=>refused.Accept(attempt),"IMMEDIATE_V2_TRY_AFTER_DENIAL_REFUSED");
        Reject(()=>refused.BindBeforeAttestation(ready),"IMMEDIATE_V2_DENIAL_CANNOT_BECOME_READY");
        guard.BindBeforeAttestation(ready);
        Reject(()=>guard.BindBeforeAttestation(ready),"IMMEDIATE_V2_READY_REBIND_REFUSED");
        Reject(()=>guard.Accept(ImmediateRequest("TRY_ONCE",new string('b',32),8,"",now-2700)),"IMMEDIATE_V2_TRY_PRECEDES_READY_REFUSED");

        Reject(()=>guard.RequirePendingTerminalRequest(attempt),"IMMEDIATE_V2_SIGN_PENDING_BEFORE_TRY_REFUSED");
        var terminalFixture=ImmediateTerminalFixture(ImmediateRequest("TRY_ONCE",new string('b',32),8,"",now-2000),now-1500);
        Reject(()=>guard.BindTerminalReceiptDigest(terminalFixture,H('7'),10),"IMMEDIATE_V2_TERMINAL_BIND_BEFORE_TRY_REFUSED");
        var rebound=ImmediateRequest("TRY_ONCE",new string('b',32),8,"",now-2000);
        rebound=new ViaLocalImmediateActionRequestV2(rebound.Protocol,rebound.Phase,rebound.Challenge,rebound.ActionId,
            rebound.Attempt,rebound.PayloadSha256,rebound.TargetSha256,H('9'),rebound.NativeNonce,rebound.Pid,
            rebound.Session,rebound.ProcessCreationFiletime,rebound.ClientSha256,rebound.NativeSha256,
            rebound.EngineSha256,rebound.ConsentRevision,rebound.ReceiptSha256,rebound.IssuedUnixMs);
        Reject(()=>guard.Accept(rebound),"IMMEDIATE_V2_SEQUENCE_REJECT_CONTEXT_REBIND");
        Check(guard.CurrentPhase=="BEFORE","IMMEDIATE_V2_SEQUENCE_REBIND_NO_ADVANCE");

        int wins=0;
        var workers=new System.Threading.Thread[32];
        for(int i=0;i<workers.Length;i++) {
            workers[i]=new System.Threading.Thread(new System.Threading.ThreadStart(delegate {
                try { guard.Accept(attempt);System.Threading.Interlocked.Increment(ref wins); }
                catch(InvalidOperationException) { }
            }));
            workers[i].Start();
        }
        foreach(var worker in workers)worker.Join();
        Check(wins==1,"IMMEDIATE_V2_SEQUENCE_CONCURRENT_TRY_ONCE_SINGLE_WINNER");
        Check(guard.CurrentPhase=="TRY_ONCE","IMMEDIATE_V2_SEQUENCE_TRY_ONCE");
        Reject(()=>guard.BeginPreparedAdmissionAttempt(attempt),
            "IMMEDIATE_V2_PRODUCTION_ADMISSION_REJECTS_RAW_READY");
        Reject(()=>guard.BeginPreparedAdmissionAttempt(ImmediateRequest("TRY_ONCE",new string('b',32),8,"",now-2000)),
            "IMMEDIATE_V2_PRODUCTION_ADMISSION_REJECTS_RECONSTRUCTED_REQUEST");
        Reject(()=>signFailure.BeginPreparedAdmissionAttempt(attempt),
            "IMMEDIATE_V2_PRODUCTION_ADMISSION_REJECTS_FAILED_READY");
        Reject(()=>refused.BeginPreparedAdmissionAttempt(attempt),
            "IMMEDIATE_V2_PRODUCTION_ADMISSION_REJECTS_REFUSED_READY");

        guard.RequirePendingTerminalRequest(attempt);
        Check(true,"IMMEDIATE_V2_SIGN_PENDING_ORIGINAL_REQUEST");
        Reject(()=>guard.RequirePendingTerminalRequest(ImmediateRequest("TRY_ONCE",new string('b',32),8,"",now-2000)),
            "IMMEDIATE_V2_SIGN_PENDING_RECONSTRUCTED_REQUEST_REFUSED");

        var wrongNonce=ImmediateRequest("AFTER",new string('d',32),8,H('7'),now-1000);
        Reject(()=>guard.Accept(wrongNonce),"IMMEDIATE_V2_SEQUENCE_REJECT_NONCE_REBIND");
        var wrongRevision=ImmediateRequest("AFTER",new string('b',32),9,H('7'),now-1000);
        Reject(()=>guard.Accept(wrongRevision),"IMMEDIATE_V2_SEQUENCE_REJECT_REVISION_REBIND");
        Check(guard.CurrentPhase=="TRY_ONCE","IMMEDIATE_V2_SEQUENCE_AFTER_REJECTIONS_NO_ADVANCE");
        var after=ImmediateRequest("AFTER",new string('b',32),8,H('7'),now-1000);
        Reject(()=>guard.Accept(after),"IMMEDIATE_V2_AFTER_WITHOUT_BOUND_RECEIPT_REFUSED");
        Check(guard.CurrentPhase=="TRY_ONCE","IMMEDIATE_V2_UNBOUND_AFTER_NO_ADVANCE");
        Reject(()=>guard.BindTerminalReceiptDigest(terminalFixture,new string('0',64),10),"IMMEDIATE_V2_ZERO_RECEIPT_DIGEST_REFUSED");
        Reject(()=>guard.BindTerminalReceiptDigest(null,H('7'),10),"IMMEDIATE_V2_NULL_TERMINAL_REFUSED");
        Reject(()=>guard.BindTerminalReceiptDigest(ImmediateTerminalFixture(attempt,now-1500,"denied"),H('7'),10),
            "IMMEDIATE_V2_NONADMISSION_CANNOT_AUTHORIZE_AFTER");
        Reject(()=>guard.BindTerminalReceiptDigest(ImmediateTerminalFixture(attempt,now-1500,context:H('9')),H('7'),10),
            "IMMEDIATE_V2_TERMINAL_CONTEXT_REBOUND");
        Reject(()=>guard.BindTerminalReceiptDigest(ImmediateTerminalFixture(attempt,now-1500,nonce:new string('d',32)),H('7'),10),
            "IMMEDIATE_V2_TERMINAL_NONCE_REBOUND");
        Reject(()=>guard.BindTerminalReceiptDigest(ImmediateTerminalFixture(attempt,now-1500,engine:H('9')),H('7'),10),
            "IMMEDIATE_V2_TERMINAL_ENGINE_PIN_REBOUND");
        Reject(()=>guard.BindTerminalReceiptDigest(ImmediateTerminalFixture(attempt,now-2500),H('7'),10),
            "IMMEDIATE_V2_TERMINAL_PRECEDES_TRY");
        Reject(()=>guard.BindTerminalReceiptDigest(ImmediateTerminalFixture(attempt,now+10000),H('7'),10),
            "IMMEDIATE_V2_TERMINAL_FUTURE_REFUSED");
        Reject(()=>guard.BindTerminalReceiptDigest(terminalFixture,H('7'),11),"IMMEDIATE_V2_TERMINAL_REVISION_NOT_ADVANCED");
        Check(guard.CurrentPhase=="TRY_ONCE","IMMEDIATE_V2_INVALID_TERMINAL_NO_ADVANCE");
        Reject(()=>guard.BindTerminalReceiptDigest(terminalFixture,H('8'),10),
            "IMMEDIATE_V2_TERMINAL_EVIDENCE_DIGEST_MISMATCH_REFUSED");
        Check(guard.CurrentPhase=="TRY_ONCE","IMMEDIATE_V2_TERMINAL_EVIDENCE_MISMATCH_NO_ADVANCE");
        guard.BindTerminalReceiptDigest(terminalFixture,H('7'),10);
        Reject(()=>guard.RequirePendingTerminalRequest(attempt),"IMMEDIATE_V2_SIGN_PENDING_ALREADY_BOUND_REFUSED");
        Reject(()=>guard.BindTerminalReceiptDigest(terminalFixture,H('8'),10),"IMMEDIATE_V2_TERMINAL_REBIND_REFUSED");
        Reject(()=>guard.Accept(ImmediateRequest("AFTER",new string('b',32),8,H('7'),now-1700)),
            "IMMEDIATE_V2_AFTER_PRECEDES_TERMINAL_REFUSED");
        var wrongReceipt=ImmediateRequest("AFTER",new string('b',32),8,H('8'),now-1000);
        Reject(()=>guard.Accept(wrongReceipt),"IMMEDIATE_V2_WRONG_TERMINAL_DIGEST_REFUSED");
        Check(guard.CurrentPhase=="TRY_ONCE","IMMEDIATE_V2_WRONG_TERMINAL_NO_ADVANCE");
        guard.Accept(after);
        Check(guard.CurrentPhase=="AFTER","IMMEDIATE_V2_SEQUENCE_AFTER");
        Reject(()=>guard.BindTerminalReceiptDigest(terminalFixture,H('7'),10),"IMMEDIATE_V2_TERMINAL_REBIND_AFTER_REFUSED");
        Reject(()=>guard.Accept(after),"IMMEDIATE_V2_SEQUENCE_REJECT_DUPLICATE_AFTER");
        Check(guard.CurrentPhase=="AFTER","IMMEDIATE_V2_SEQUENCE_TERMINAL_STABLE");

        var stale=new ViaLocalImmediateActionSequenceGuard();
        Reject(()=>stale.Accept(ImmediateRequest("BEFORE","",0,"",now-10000)),"IMMEDIATE_V2_SEQUENCE_STALE_REQUEST");
        Check(stale.CurrentPhase=="","IMMEDIATE_V2_SEQUENCE_STALE_NO_ADVANCE");
    }


    static void RunImmediateActionReceiptEncoder()
    {
        const long issued=1796820000000L;
        var completed=new ViaLocalImmediateActionReceiptV2(H('a'),H('b'),1,H('c'),H('d'),H('e'),
            new string('f',32),"completed",false,H('1'),H('2'),8,42,1,134000000000000000L,
            H('3'),H('4'),H('5'),"LOCAL_ONLY",issued);
        byte[] canonical=completed.Canonical(7);
        string[] fields=Encoding.ASCII.GetString(canonical).Split('\n');
        Check(fields.Length==22&&fields[0]==ViaLocalImmediateActionReceiptV2.ProtocolName&&
            fields[8]=="completed"&&fields[9]=="false"&&fields[10]==H('1')&&fields[11]==H('2')&&
            fields[12]=="8"&&fields[20]==issued.ToString(System.Globalization.CultureInfo.InvariantCulture)&&fields[21]=="",
            "IMMEDIATE_V2_RECEIPT_CANONICAL_FIELD_ORDER");
        using(var sha=System.Security.Cryptography.SHA256.Create()) {
            string digest=BitConverter.ToString(sha.ComputeHash(canonical)).Replace("-","").ToLowerInvariant();
            Check(digest=="690c930e0723ed0c4d5d57d4aad3a84ae59da821a0b59ad2f2877b1315b8ca45",
                "IMMEDIATE_V2_RECEIPT_GO_CSHARP_GOLDEN_SHA256");
        }
        byte[] signature=new byte[64];for(int i=0;i<signature.Length;i++)signature[i]=(byte)i;
        byte[] frame=completed.Encode(signature,7);
        string wire=Encoding.ASCII.GetString(frame);
        Check(wire.StartsWith("{\"protocol\":\""+ViaLocalImmediateActionReceiptV2.ProtocolName+"\",",StringComparison.Ordinal)&&
            wire.Contains("\"never_admitted\":false")&&wire.Contains("\"signature\":\""+BitConverter.ToString(signature).Replace("-","").ToLowerInvariant()+"\"}\n"),
            "IMMEDIATE_V2_RECEIPT_EXACT_WIRE_P1363");

        foreach(string outcome in new[]{"busy","unavailable","denied"}) {
            var notAdmitted=new ViaLocalImmediateActionReceiptV2(H('a'),H('b'),1,H('c'),H('d'),H('e'),
                new string('f',32),outcome,true,H('1'),"",8,42,1,134000000000000000L,
                H('3'),H('4'),H('5'),"LOCAL_ONLY",issued);
            Check(notAdmitted.Canonical(7).Length>0,"IMMEDIATE_V2_RECEIPT_"+outcome.ToUpperInvariant());
        }
        Reject(()=>completed.Canonical(8),"IMMEDIATE_V2_RECEIPT_REVISION_NOT_ADVANCED");
        var missingEffect=new ViaLocalImmediateActionReceiptV2(H('a'),H('b'),1,H('c'),H('d'),H('e'),
            new string('f',32),"completed",false,H('1'),"",8,42,1,134000000000000000L,
            H('3'),H('4'),H('5'),"LOCAL_ONLY",issued);
        Reject(()=>missingEffect.Canonical(7),"IMMEDIATE_V2_RECEIPT_COMPLETED_REQUIRES_EFFECT");
        var falseBusy=new ViaLocalImmediateActionReceiptV2(H('a'),H('b'),1,H('c'),H('d'),H('e'),
            new string('f',32),"busy",false,H('1'),"",8,42,1,134000000000000000L,
            H('3'),H('4'),H('5'),"LOCAL_ONLY",issued);
        Reject(()=>falseBusy.Canonical(7),"IMMEDIATE_V2_RECEIPT_BUSY_REQUIRES_NEVER_ADMITTED");
        Reject(()=>completed.Encode(new byte[63],7),"IMMEDIATE_V2_RECEIPT_SIGNATURE_P1363_LENGTH");
        var zeroEffect=new ViaLocalImmediateActionReceiptV2(H('a'),H('b'),1,H('c'),H('d'),H('e'),
            new string('f',32),"completed",false,H('1'),new string('0',64),8,42,1,134000000000000000L,
            H('3'),H('4'),H('5'),"LOCAL_ONLY",issued);
        Reject(()=>zeroEffect.Canonical(7),"IMMEDIATE_V2_RECEIPT_ZERO_EFFECT_REJECTED");

        string fixtureName="VIA.ImmediateReceipt.Fixture."+Guid.NewGuid().ToString("N");
        var parameters=new CngKeyCreationParameters {
            Provider=CngProvider.MicrosoftSoftwareKeyStorageProvider,
            ExportPolicy=CngExportPolicies.None,
            KeyUsage=CngKeyUsages.Signing
        };
        using(var fixture=CngKey.Create(CngAlgorithm.ECDsaP256,fixtureName,parameters)) {
            try {
                byte[] blobForSign=fixture.Export(CngKeyBlobFormat.EccPublicBlob);
                string publicX=BitConverter.ToString(blobForSign,8,32).Replace("-","").ToLowerInvariant();
                string publicY=BitConverter.ToString(blobForSign,40,32).Replace("-","").ToLowerInvariant();
                byte[] signedFrame=completed.EncodeSignedWithKey(fixture,fixtureName,H('3'),
                    publicX,publicY,H('7'),H('8'),7,issued);
                string signedWire=Encoding.ASCII.GetString(signedFrame);
                Check(signedWire.Contains("\"protocol\":\""+ViaLocalImmediateActionReceiptV2.ProtocolName+"\"")&&
                    signedWire.Contains("\"signature\":\"")&&signedWire.EndsWith("}\n"),
                    "IMMEDIATE_V2_RECEIPT_SIGNED_HELPER_FRAME");
                int sigStart=signedWire.IndexOf("\"signature\":\"",StringComparison.Ordinal)+"\"signature\":\"".Length;
                string signedHex=signedWire.Substring(sigStart,128);
                byte[] helperSignature=new byte[64];
                for(int i=0;i<64;i++)helperSignature[i]=Convert.ToByte(signedHex.Substring(i*2,2),16);
                using(var publicKey=CngKey.Import(blobForSign,CngKeyBlobFormat.EccPublicBlob))
                using(var verifier=new ECDsaCng(publicKey))
                    Check(verifier.VerifyHash(ViaLocalActionReceiptContract.Digest(completed.Canonical(7)),helperSignature),
                        "IMMEDIATE_V2_RECEIPT_SIGNED_HELPER_SIGNATURE_VALID");
                Reject(()=>completed.EncodeSignedWithKey(fixture,fixtureName,H('9'),
                    publicX,publicY,H('7'),H('8'),7,issued),
                    "IMMEDIATE_V2_RECEIPT_SIGNED_HELPER_CLIENT_PIN_REJECTED");
                Reject(()=>completed.EncodeSignedWithKey(fixture,fixtureName,H('3'),
                    publicX,publicY,H('7'),H('8'),7,issued-6000),
                    "IMMEDIATE_V2_RECEIPT_SIGNED_HELPER_STALE_REJECTED");
                byte[] canonicalReceipt=completed.Canonical(7);
                byte[] digest=ViaLocalActionReceiptContract.Digest(canonicalReceipt);
                byte[] sig;
                using(var signer=new ECDsaCng(fixture))sig=signer.SignHash(digest);
                byte[] pub=fixture.Export(CngKeyBlobFormat.EccPublicBlob);
                using(var publicKey=CngKey.Import(pub,CngKeyBlobFormat.EccPublicBlob))
                using(var verifier=new ECDsaCng(publicKey))
                    Check(sig.Length==64&&verifier.VerifyHash(digest,sig),
                        "IMMEDIATE_V2_RECEIPT_CNG_P1363_VERIFY");
                byte[] altered=(byte[])canonicalReceipt.Clone();altered[0]^=1;
                using(var publicKey=CngKey.Import(pub,CngKeyBlobFormat.EccPublicBlob))
                using(var verifier=new ECDsaCng(publicKey))
                    Check(!verifier.VerifyHash(ViaLocalActionReceiptContract.Digest(altered),sig),
                        "IMMEDIATE_V2_RECEIPT_CNG_ALTERED_REJECTED");
            } finally { fixture.Delete(); }
        }
    }


    static void RunImmediateActionAttestationV2()
    {
        const long now=1796820000000L;
        var before=new ViaLocalImmediateActionAttestationV2("BEFORE",H('a'),H('b'),1,H('c'),H('d'),H('e'),
            "READY",H('e'),"","",false,"",0,42,1,134000000000000000L,H('1'),H('2'),H('3'),now);
        byte[] canonical=before.Canonical(now);
        using(var sha=System.Security.Cryptography.SHA256.Create())
            Check(BitConverter.ToString(sha.ComputeHash(canonical)).Replace("-","").ToLowerInvariant()==
                "fd5f09b552c05732ebdd54a6744c8c07f4036505ec00aaf4f08f36f25b2433d8",
                "IMMEDIATE_V2_ATTEST_BEFORE_GO_CSHARP_GOLDEN_SHA256");
        string[] fields=Encoding.ASCII.GetString(canonical).Split('\n');
        Check(fields.Length==24&&fields[0]==ViaLocalImmediateActionAttestationV2.ProtocolName&&
            fields[1]=="BEFORE"&&fields[8]=="READY"&&fields[9]==H('e')&&fields[10]==""&&
            fields[11]==""&&fields[12]=="false"&&fields[13]==""&&fields[14]=="0"&&fields[23]=="",
            "IMMEDIATE_V2_ATTEST_BEFORE_CANONICAL");
        byte[] signature=new byte[64];for(int i=0;i<signature.Length;i++)signature[i]=(byte)(255-i);
        byte[] frame=before.Encode(signature,now);
        string wire=Encoding.ASCII.GetString(frame);
        Check(wire.StartsWith("{\"protocol\":\""+ViaLocalImmediateActionAttestationV2.ProtocolName+"\",\"phase\":\"BEFORE\"",StringComparison.Ordinal)&&
            wire.Contains("\"outcome\":\"READY\"")&&wire.Contains("\"effect_verified\":false")&&
            wire.EndsWith("\"signature\":\""+BitConverter.ToString(signature).Replace("-","").ToLowerInvariant()+"\"}\n"),
            "IMMEDIATE_V2_ATTEST_BEFORE_P1363_FRAME");
        string fixtureName="VIA.Attestation.Fixture."+Guid.NewGuid().ToString("N");
        var parameters=new CngKeyCreationParameters {
            Provider=CngProvider.MicrosoftSoftwareKeyStorageProvider,
            ExportPolicy=CngExportPolicies.None,
            KeyUsage=CngKeyUsages.Signing
        };
        using(var fixture=CngKey.Create(CngAlgorithm.ECDsaP256,fixtureName,parameters)) {
            try {
                byte[] digest=ViaLocalActionReceiptContract.Digest(canonical);
                byte[] publicBlob=fixture.Export(CngKeyBlobFormat.EccPublicBlob);
                string x=BitConverter.ToString(publicBlob,8,32).Replace("-","").ToLowerInvariant();
                string y=BitConverter.ToString(publicBlob,40,32).Replace("-","").ToLowerInvariant();
                byte[] signedFrame=before.EncodeSignedWithKey(fixture,fixtureName,H('1'),
                    x,y,H('7'),H('8'),H('9'),H('a'),now);
                string signedWire=Encoding.ASCII.GetString(signedFrame);

                var deliveryRequest=new ViaLocalImmediateActionRequestV2(ViaLocalImmediateActionRequestV2.ProtocolName,
                    "BEFORE",before.Challenge,before.ActionId,1,before.PayloadSha256,before.TargetSha256,before.ContextSha256,
                    "",before.Pid,before.Session,before.ProcessCreationFiletime,before.ClientSha256,before.NativeSha256,
                    before.EngineSha256,0,"",now-1);
                var verifiedFrame=ViaLocalImmediateResponseFrame.Verify(deliveryRequest,signedFrame,H('7'),H('8'),x,y,0,now);
                Check(!Object.ReferenceEquals(verifiedFrame,signedFrame)&&System.Linq.Enumerable.SequenceEqual(verifiedFrame,signedFrame),
                    "IMMEDIATE_V2_DELIVERY_VERIFIED_COPY");
                Reject(()=>ViaLocalImmediateResponseFrame.Verify(deliveryRequest,signedFrame,x,y,x,y,0,now),
                    "IMMEDIATE_V2_DELIVERY_KEY_PURPOSE_REUSE");
                Reject(()=>ViaLocalImmediateResponseFrame.Verify(deliveryRequest,signedFrame,H('7'),H('8'),x,y,0,now+6000),
                    "IMMEDIATE_V2_DELIVERY_EXPIRED");
                var anotherRequest=new ViaLocalImmediateActionRequestV2(deliveryRequest.Protocol,"BEFORE",H('9'),
                    deliveryRequest.ActionId,1,deliveryRequest.PayloadSha256,deliveryRequest.TargetSha256,deliveryRequest.ContextSha256,
                    "",deliveryRequest.Pid,deliveryRequest.Session,deliveryRequest.ProcessCreationFiletime,deliveryRequest.ClientSha256,
                    deliveryRequest.NativeSha256,deliveryRequest.EngineSha256,0,"",now-1);
                Reject(()=>ViaLocalImmediateResponseFrame.Verify(anotherRequest,signedFrame,H('7'),H('8'),x,y,0,now),
                    "IMMEDIATE_V2_DELIVERY_WRONG_CHALLENGE");
                Reject(()=>ViaLocalImmediateResponseFrame.Verify(deliveryRequest,
                    Encoding.ASCII.GetBytes(signedWire.Replace("\"attempt\":1","\"attempt\":\"1\"")),H('7'),H('8'),x,y,0,now),
                    "IMMEDIATE_V2_DELIVERY_NONCANONICAL_TYPE");
                var corruptFrame=(byte[])signedFrame.Clone();
                corruptFrame[corruptFrame.Length-4]=(byte)(corruptFrame[corruptFrame.Length-4]==(byte)'0'?'1':'0');
                Reject(()=>ViaLocalImmediateResponseFrame.Verify(deliveryRequest,corruptFrame,H('7'),H('8'),x,y,0,now),
                    "IMMEDIATE_V2_DELIVERY_SIGNATURE_TAMPERED");
                Reject(()=>ViaLocalImmediateResponseFrame.Verify(deliveryRequest,
                    Encoding.ASCII.GetBytes(signedWire.Replace("}\n",",\"extra\":true}\n")),H('7'),H('8'),x,y,0,now),
                    "IMMEDIATE_V2_DELIVERY_EXTRA_FIELD");
                var terminalRequest=new ViaLocalImmediateActionRequestV2(deliveryRequest.Protocol,"TRY_ONCE",deliveryRequest.Challenge,
                    deliveryRequest.ActionId,1,deliveryRequest.PayloadSha256,deliveryRequest.TargetSha256,deliveryRequest.ContextSha256,
                    new string('b',32),deliveryRequest.Pid,deliveryRequest.Session,deliveryRequest.ProcessCreationFiletime,
                    deliveryRequest.ClientSha256,deliveryRequest.NativeSha256,deliveryRequest.EngineSha256,8,"",now-1);
                var terminalReceipt=ImmediateTerminalFixture(terminalRequest,now);
                byte[] terminalSignature;
                using(var signer=new ECDsaCng(fixture))terminalSignature=signer.SignHash(ViaLocalActionReceiptContract.Digest(terminalReceipt.Canonical(10)));
                byte[] terminalFrame=terminalReceipt.Encode(terminalSignature,10);
                Check(System.Linq.Enumerable.SequenceEqual(terminalFrame,
                    ViaLocalImmediateResponseFrame.Verify(terminalRequest,terminalFrame,x,y,H('7'),H('8'),10,now)),
                    "IMMEDIATE_V2_DELIVERY_RECEIPT_SIGNATURE");
                Reject(()=>ViaLocalImmediateResponseFrame.Verify(terminalRequest,terminalFrame,x,y,H('7'),H('8'),11,now),
                    "IMMEDIATE_V2_DELIVERY_RECEIPT_REVISION");
                Reject(()=>ViaLocalImmediateResponseFrame.Verify(terminalRequest,signedFrame,H('7'),H('8'),x,y,0,now),
                    "IMMEDIATE_V2_DELIVERY_PHASE_MISMATCH");

                string signatureHex=signedWire.Substring(signedWire.IndexOf("\"signature\":\"",StringComparison.Ordinal)+13,128);
                byte[] signed=new byte[64];
                for(int i=0;i<signed.Length;i++)signed[i]=Convert.ToByte(signatureHex.Substring(i*2,2),16);
                Reject(()=>before.EncodeSignedWithKey(fixture,fixtureName,H('1'),
                    x,y,x,y,H('9'),H('a'),now),"IMMEDIATE_V2_ATTEST_RECEIPT_KEY_REUSE_REFUSED");
                Reject(()=>before.EncodeSignedWithKey(fixture,fixtureName,H('1'),
                    x,y,H('7'),H('8'),x,y,now),"IMMEDIATE_V2_ATTEST_STATUS_KEY_REUSE_REFUSED");
                Reject(()=>before.EncodeSignedWithKey(fixture,ViaLocalActionReceiptContract.ReceiptKeyName,H('1'),
                    x,y,H('7'),H('8'),H('9'),H('a'),now),"IMMEDIATE_V2_ATTEST_RECEIPT_PURPOSE_REFUSED");
                Reject(()=>before.EncodeSignedWithKey(fixture,ViaLocalActionReceiptContract.StatusKeyName,H('1'),
                    x,y,H('7'),H('8'),H('9'),H('a'),now),"IMMEDIATE_V2_ATTEST_STATUS_PURPOSE_REFUSED");
                Reject(()=>before.EncodeSignedWithKey(fixture,fixtureName,H('9'),
                    x,y,H('7'),H('8'),H('9'),H('a'),now),"IMMEDIATE_V2_ATTEST_WRONG_CLIENT_REFUSED");
                Reject(()=>before.EncodeSignedWithKey(fixture,fixtureName,H('1'),
                    x,y,H('7'),H('8'),H('9'),H('a'),now-6000),"IMMEDIATE_V2_ATTEST_SIGNER_STALE_REFUSED");
                Check(signedWire.StartsWith("{\"protocol\":\""+ViaLocalImmediateActionAttestationV2.ProtocolName+"\"",StringComparison.Ordinal),
                    "IMMEDIATE_V2_ATTEST_SIGNED_HELPER_FRAME");
                using(var publicKey=CngKey.Import(publicBlob,CngKeyBlobFormat.EccPublicBlob))
                using(var verifier=new ECDsaCng(publicKey))
                    Check(signed.Length==64&&verifier.VerifyHash(digest,signed),
                        "IMMEDIATE_V2_ATTEST_CNG_P1363_VERIFY");
                byte[] changed=(byte[])canonical.Clone();changed[0]^=1;
                using(var publicKey=CngKey.Import(publicBlob,CngKeyBlobFormat.EccPublicBlob))
                using(var verifier=new ECDsaCng(publicKey))
                    Check(!verifier.VerifyHash(ViaLocalActionReceiptContract.Digest(changed),signed),
                        "IMMEDIATE_V2_ATTEST_CNG_ALTERED_REJECTED");
            } finally { fixture.Delete(); }
        }

        var busy=new ViaLocalImmediateActionAttestationV2("BEFORE",H('a'),H('b'),1,H('c'),H('d'),H('e'),
            "NOT_ADMITTED_BUSY","","","",false,"",0,42,1,134000000000000000L,H('1'),H('2'),H('3'),now);
        Check(busy.Canonical(now).Length>0,"IMMEDIATE_V2_ATTEST_BEFORE_BUSY");
        var after=new ViaLocalImmediateActionAttestationV2("AFTER",H('a'),H('b'),1,H('c'),H('d'),H('e'),
            "POST_OBSERVED","",H('f'),H('4'),true,new string('5',32),9,42,1,134000000000000000L,
            H('1'),H('2'),H('3'),now);
        byte[] afterCanonical=after.Canonical(now);
        using(var sha=System.Security.Cryptography.SHA256.Create())
            Check(BitConverter.ToString(sha.ComputeHash(afterCanonical)).Replace("-","").ToLowerInvariant()==
                "c27684e194265fb0f78e33763eb5949bd22846a710037aef14de464357a47885",
                "IMMEDIATE_V2_ATTEST_AFTER_GO_CSHARP_GOLDEN_SHA256");
        string[] afterFields=Encoding.ASCII.GetString(afterCanonical).Split('\n');
        Check(afterFields[1]=="AFTER"&&afterFields[8]=="POST_OBSERVED"&&afterFields[10]==H('f')&&
            afterFields[11]==H('4')&&afterFields[12]=="true"&&afterFields[13]==new string('5',32)&&afterFields[14]=="9",
            "IMMEDIATE_V2_ATTEST_AFTER_CANONICAL");
        byte[] afterFrame=after.Encode(signature,now);
        Check(Encoding.ASCII.GetString(afterFrame).Contains("\"outcome\":\"POST_OBSERVED\"")&&
            Encoding.ASCII.GetString(afterFrame).Contains("\"effect_verified\":true"),
            "IMMEDIATE_V2_ATTEST_AFTER_FRAME");
        Reject(()=>new ViaLocalImmediateActionAttestationV2("BEFORE",H('a'),H('b'),1,H('c'),H('d'),H('e'),
            "READY","","","",false,"",0,42,1,134000000000000000L,H('1'),H('2'),H('3'),now).Canonical(now),
            "IMMEDIATE_V2_ATTEST_READY_REQUIRES_CONTEXT_TOKEN");
        Reject(()=>new ViaLocalImmediateActionAttestationV2("AFTER",H('a'),H('b'),1,H('c'),H('d'),H('e'),
            "POST_OBSERVED","",H('f'),H('e'),true,new string('5',32),9,42,1,134000000000000000L,
            H('1'),H('2'),H('3'),now).Canonical(now),"IMMEDIATE_V2_ATTEST_AFTER_REJECTS_CONTEXT_REPLAY");
        Reject(()=>before.Encode(new byte[63],now),"IMMEDIATE_V2_ATTEST_SIGNATURE_LENGTH");
        Reject(()=>busy.Canonical(now-6000),"IMMEDIATE_V2_ATTEST_STALE");
        var falseEffect=new ViaLocalImmediateActionAttestationV2("AFTER",H('a'),H('b'),1,H('c'),H('d'),H('e'),
            "POST_OBSERVED","",H('f'),H('4'),false,new string('5',32),9,42,1,134000000000000000L,
            H('1'),H('2'),H('3'),now);
        Reject(()=>falseEffect.Canonical(now),"IMMEDIATE_V2_ATTEST_AFTER_REQUIRES_EFFECT_VERIFIED");
    }

    // Exact cross-language LITE v2 vector and real native journal primitives.
    // These are synthetic data and a new isolated fixture only, not a PC action.
    static void RunImmediateV2(string root)
    {
        var t=new ViaLocalOnDemandActivation.Target { Window=12345,PID=42,Thread=43,Session=1,
            CreationFiletime=134000000000000000L,Process="notepad",ImageHash=H('1'),TitleHash=H('2') };
        var p=new ViaLocalOnDemandActivation.Preparation { ActionId=H('a'),Attempt=1,Nonce=new string('b',32),
            Observed=1796820000000L,ValidUntil=1796820005000L,ClientHash=H('e'),NativeHash=H('f'),EngineHash=H('3'),
            ForegroundWindow=54321,ForegroundPID=51,ForegroundThread=52,ForegroundCreation=134000000000000100L };
        var i=ViaLocalOnDemandActivation.Intent(t,p.ActionId);
        Check(i[0]=="18820c410fd4e8818af1ec0ad40c05b31575eb1952f13e7ce4bb2c4dc2bae3cc","V2_GO_PAYLOAD_VECTOR");
        Check(i[1]=="055f2f29464da24f8696e9467dca608801f185a59b1c8b527c6d1cf892dffa68","V2_GO_TARGET_VECTOR");
        var c=new ViaLocalOnDemandActivation.Consent { ApprovalId=H('4'),OwnerHash=H('5'),DeviceHash=H('6'),
            ActionId=p.ActionId,PayloadHash=i[0],TargetHash=i[1],Attempt=1,Approved=p.Observed-10000,Expires=p.Observed+20000,
            ClientHash=p.ClientHash,NativeHash=p.NativeHash,EngineHash=p.EngineHash,Revision=8 };
        long now=p.Observed+100;
        var evidence=ViaLocalOnDemandActivation.ConsentEvidence(t,p,c,H('5'),H('6'),8,now);
        Check(evidence[0]=="f20cd2896f3d2feafff94119441b0eba43dce709c8a4292ef7c0eafe7cfd69ff","V2_GO_APPROVAL_VECTOR");
        Check(evidence[1]=="068b2e33b4767f51ac93d369eb29bbf10ec8ab1e42b16a3b62395f265c701305","V2_GO_CONSENT_VECTOR");
        p.GrantEvidence=evidence[1];
        const string context="4017d399c06993271e4adb743c36458e185892ffcb6cf1b1ee15ff5785a307f7";
        Func<ViaLocalOnDemandActivation.Bound> verify=()=>ViaLocalOnDemandActivation.CheckPrepared(t,p,c,H('5'),H('6'),8,now,context);
        var b=verify();
        Check(b.ContextHash==context,"V2_GO_CONTEXT_VECTOR");
        string[] prepFields={"12345","42","43","1","134000000000000000",H('1'),H('2'),H('a'),"1",
            "1796820000000","1796820005000",evidence[1],H('e'),H('f'),H('3'),"54321","51","52","134000000000000100"};
        Func<byte[]> preparationCanonicalFactory=()=>ViaLocalImmediatePreparationV2.Canonical(prepFields,p.Nonce,context,c,H('5'),H('6'),8,now,H('7'),71,1,134000000000000030L,9);
        byte[] prepCanonical=preparationCanonicalFactory();
        Check(BitConverter.ToString(ViaLocalActionReceiptContract.Digest(prepCanonical)).Replace("-","").ToLowerInvariant()==
            "3a2a7559d618a9275e4cfe2d4035ef2babd8a4096e221545eb33c6b608237ab0","V2_PREPARATION_CROSS_LANGUAGE_GOLDEN");
        Check(Encoding.ASCII.GetString(prepCanonical).Split('\n').Length==34,"V2_PREPARATION_EXACT_FIELDS");
        Reject(()=>ViaLocalImmediatePreparationV2.Canonical(prepFields,p.Nonce,context,c,H('5'),H('6'),9,now,H('7'),71,1,134000000000000030L,9),"V2_PREPARATION_REVOKED");
        Reject(()=>ViaLocalImmediatePreparationV2.Canonical(prepFields,p.Nonce,context,c,H('5'),H('6'),8,p.ValidUntil,H('7'),71,1,134000000000000030L,9),"V2_PREPARATION_EXPIRED");
        Reject(()=>ViaLocalImmediatePreparationV2.Canonical(prepFields,p.Nonce,context,c,H('5'),H('6'),8,now,H('7'),71,2,134000000000000030L,9),"V2_PREPARATION_WRONG_SESSION");
        Reject(()=>ViaLocalImmediatePreparationV2.Canonical(prepFields,p.Nonce,context,c,H('5'),H('6'),8,now,H('7'),71,1,134000000000000030L,-1),"V2_PREPARATION_NEGATIVE_REVISION");
        string prepFixtureName="VIA.Preparation.Fixture."+Guid.NewGuid().ToString("N");
        var keyParams=new CngKeyCreationParameters{Provider=CngProvider.MicrosoftSoftwareKeyStorageProvider,
            ExportPolicy=CngExportPolicies.None,KeyUsage=CngKeyUsages.Signing};
        using(var key=CngKey.Create(CngAlgorithm.ECDsaP256,prepFixtureName,keyParams)) {
            try {
                byte[] pub=key.Export(CngKeyBlobFormat.EccPublicBlob);
                string x=BitConverter.ToString(pub,8,32).Replace("-","").ToLowerInvariant();
                string y=BitConverter.ToString(pub,40,32).Replace("-","").ToLowerInvariant();
                byte[] frame=ViaLocalImmediatePreparationV2.EncodeSignedWithKey(key,prepFixtureName,H('e'),x,y,H('7'),H('8'),H('9'),H('a'),
                    prepFields,p.Nonce,context,c,H('5'),H('6'),8,now,H('7'),71,1,134000000000000030L,9);
                Check(frame.Length==prepCanonical.Length+129,"V2_PREPARATION_P1363_LENGTH");
                Check(System.Linq.Enumerable.SequenceEqual(prepCanonical,System.Linq.Enumerable.Take(frame,prepCanonical.Length)),
                    "V2_PREPARATION_SIGNED_PREFIX");
                string sh=Encoding.ASCII.GetString(frame,prepCanonical.Length,128);
                var signature=new byte[64];
                for(int n=0;n<64;n++)signature[n]=Convert.ToByte(sh.Substring(n*2,2),16);
                using(var publicKey=CngKey.Import(pub,CngKeyBlobFormat.EccPublicBlob))
                using(var verifier=new ECDsaCng(publicKey))
                    Check(verifier.VerifyHash(ViaLocalActionReceiptContract.Digest(prepCanonical),signature),"V2_PREPARATION_SIGNATURE_VERIFIED");
                Reject(()=>ViaLocalImmediatePreparationV2.EncodeSignedWithKey(key,prepFixtureName,H('9'),x,y,H('7'),H('8'),H('9'),H('a'),
                    prepFields,p.Nonce,context,c,H('5'),H('6'),8,now,H('7'),71,1,134000000000000030L,9),"V2_PREPARATION_WRONG_CLIENT");
                Reject(()=>ViaLocalImmediatePreparationV2.EncodeSignedWithKey(key,prepFixtureName,H('e'),x,y,x,y,H('9'),H('a'),
                    prepFields,p.Nonce,context,c,H('5'),H('6'),8,now,H('7'),71,1,134000000000000030L,9),"V2_PREPARATION_KEY_PURPOSE_REUSE");
            } finally {key.Delete();}
        }

        Reject(()=>ViaLocalOnDemandActivation.CheckPrepared(t,p,c,H('5'),H('6'),9,now,context),"V2_REVOKED_REVISION");
        Reject(()=>ViaLocalOnDemandActivation.CheckPrepared(t,p,c,H('5'),H('6'),8,p.ValidUntil,context),"V2_EXPIRED");
        Reject(()=>ViaLocalOnDemandActivation.CheckPrepared(t,p,c,H('5'),H('6'),8,p.Observed-1,context),"V2_BEFORE_OBSERVATION");
        Reject(()=>ViaLocalOnDemandActivation.CheckPrepared(t,p,c,H('5'),H('7'),8,now,context),"V2_DEVICE_MISMATCH");
        Reject(()=>ViaLocalOnDemandActivation.CheckPrepared(t,p,c,H('7'),H('6'),8,now,context),"V2_OWNER_MISMATCH");
        Reject(()=>ViaLocalOnDemandActivation.CheckPrepared(t,p,c,H('5'),H('6'),8,now,"b291f9e53832c5c22ac834ecd6daaff5a935679f0f848ac4e0c8d50b1ba4ba18"),"V2_REFUSES_LEGACY_CONTEXT");
        p.Attempt=2;Reject(()=>verify(),"V2_REFUSES_SECOND_ATTEMPT");p.Attempt=1;
        p.Nonce=new string('9',32);Reject(()=>verify(),"V2_REFUSES_REPLACEMENT_NONCE");p.Nonce=new string('b',32);
        p.EngineHash=H('9');Reject(()=>verify(),"V2_REFUSES_REPLACEMENT_ENGINE");p.EngineHash=H('3');
        p.ForegroundWindow=t.Window;Reject(()=>verify(),"V2_REFUSES_ALREADY_FOREGROUND");p.ForegroundWindow=54321;
        p.ValidUntil++;Reject(()=>verify(),"V2_REFUSES_OVERLONG_OBSERVATION");p.ValidUntil--;
        p.GrantEvidence=H('9');Reject(()=>verify(),"V2_REFUSES_SUBSTITUTED_GRANT");p.GrantEvidence=evidence[1];
        t.CreationFiletime++;Reject(()=>verify(),"V2_REFUSES_REUSED_WINDOW_HANDLE");t.CreationFiletime--;
        b=verify();
        string dir=Path.Combine(root,"immediate-v2-fixture");
        string lane=Path.Combine(root,"immediate-v2-fixture.lane-lock");
        ViaLocalActionJournal journal=null;
        byte[] synthetic=Encoding.ASCII.GetBytes("SYNTHETIC V2 terminal observation; not a physical action");
        var q=new ViaLocalActionReceiptContract.Query(H('d'),b.ActionId,b.Attempt,b.PayloadHash,b.TargetHash,b.ContextHash);
        using(var held=OpenLane(lane)) {
            journal=ProvisionProducerStoreFixture(dir,lane,"fixture-device",p.NativeHash,p.EngineHash,'8',held);
            string genesis=Snapshot(dir);
            Func<ViaLocalActionJournal.ProducerAdmission> begin=()=>ViaLocalActionJournal.ProducerAdmission.BeginPrepared(
                journal,held,t,p,c,H('5'),H('6'),8,now,context);
            Reject(()=>ViaLocalActionJournal.ProducerAdmission.BeginPrepared(journal,null,t,p,c,H('5'),H('6'),8,now,context),"V2_PREPARED_NO_LANE");
            Reject(()=>ViaLocalActionJournal.ProducerAdmission.BeginPrepared(journal,held,t,p,c,H('5'),H('6'),9,now,context),"V2_PREPARED_REVOKED_NO_ADMISSION");
            Reject(()=>ViaLocalActionJournal.ProducerAdmission.BeginPrepared(journal,held,t,p,c,H('5'),H('6'),8,p.ValidUntil,context),"V2_PREPARED_EXPIRED_NO_ADMISSION");
            Reject(()=>ViaLocalActionJournal.ProducerAdmission.BeginPrepared(journal,held,t,p,c,H('5'),H('6'),8,now,H('9')),"V2_PREPARED_WRONG_CONTEXT");
            Check(genesis==Snapshot(dir),"V2_PREPARED_REJECTIONS_NO_WRITE");
            string[] engineFields={"12345","42","43","1","134000000000000000",H('1'),H('2'),H('a'),"1",
                "1796820000000","1796820005000",evidence[1],H('e'),H('f'),H('3'),"54321","51","52","134000000000000100"};

            var unsealed=(string[])engineFields.Clone();unsealed[11]="";
            var observation=ViaLocalOnDemandActivation.ParseUnsealedEngineFields(unsealed,p.Nonce);
            Check(String.IsNullOrEmpty(observation.Item2.GrantEvidence)&&
                ViaLocalOnDemandActivation.Intent(observation.Item1,observation.Item2.ActionId)[1]==i[1],
                "V2_UNSEALED_OBSERVATION_EXACT_TARGET");
            Reject(()=>ViaLocalOnDemandActivation.ParseUnsealedEngineFields(engineFields,p.Nonce),
                "V2_UNSEALED_REJECT_SUPPLIED_GRANT");
            Reject(()=>ViaLocalOnDemandActivation.ParseEngineFields(unsealed,p.Nonce),
                "V2_SEALED_REJECT_MISSING_GRANT");
            string missing=Path.Combine(root,"absent-consent-preparation");
            long missingRevision=0;
            Reject(()=>ViaLocalImmediateConsentStore.PrepareObservedFieldsFromStore(missing,"fixture-device",
                unsealed,p.Nonce,out missingRevision),"V2_PREPARATION_STALE");
            long preparationNow=DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
            unsealed[9]=preparationNow.ToString(System.Globalization.CultureInfo.InvariantCulture);
            unsealed[10]=(preparationNow+5000).ToString(System.Globalization.CultureInfo.InvariantCulture);
            Reject(()=>ViaLocalImmediateConsentStore.PrepareObservedFieldsFromStore(missing,"fixture-device",
                unsealed,p.Nonce,out missingRevision),"V2_PREPARATION_MISSING_STORE");
            Check(missingRevision==0&&!Directory.Exists(missing)&&unsealed[11]=="",
                "V2_PREPARATION_REFUSAL_NO_PROVISIONING_OR_MUTATION");

            long postNow=DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
            Func<string,string,long,string,long,ViaLocalImmediateActionRequestV2> postRequest=(phase,nonce,rev,digest,issued)=>
                new ViaLocalImmediateActionRequestV2(ViaLocalImmediateActionRequestV2.ProtocolName,phase,H('d'),
                    b.ActionId,1,b.PayloadHash,b.TargetHash,b.ContextHash,nonce,77,1,134000000000000000L,
                    p.ClientHash,b.NativeHash,b.EngineHash,rev,digest,issued);
            var postGuard=new ViaLocalImmediateActionSequenceGuard();
            var postBefore=postRequest("BEFORE","",0,"",postNow-1000);
            var postTry=postRequest("TRY_ONCE",p.Nonce,8,"",postNow-700);
            var postAfter=postRequest("AFTER",p.Nonce,8,H('7'),postNow-100);
            postGuard.Accept(postBefore);
            postGuard.BindBeforeAttestation(BeforeFixture(postBefore,postNow-900));
            postGuard.Accept(postTry);
            postGuard.BindTerminalReceiptDigest(ImmediateTerminalFixture(postTry,postNow-500),H('7'),10);
            postGuard.Accept(postAfter);
            postGuard.RequirePendingAfterRequest(postAfter);
            Check(true,"IMMEDIATE_V2_AFTER_PENDING_ORIGINAL_REQUEST");
            Reject(()=>postGuard.RequirePendingAfterRequest(postRequest("AFTER",p.Nonce,8,H('7'),postNow-100)),
                "IMMEDIATE_V2_AFTER_PENDING_RECONSTRUCTED_REFUSED");
            string[] postFields={"12345","42","43","1","134000000000000000",H('1'),H('2'),
                DateTimeOffset.UtcNow.ToUnixTimeMilliseconds().ToString(System.Globalization.CultureInfo.InvariantCulture)};
            var postAttestation=postGuard.PrepareObservedAfter(postAfter,engineFields,p.Nonce,postFields);
            Check(postAttestation.Outcome=="POST_OBSERVED"&&postAttestation.EffectVerified&&
                postAttestation.ReceiptSha256==H('7')&&postAttestation.ObservationSha256!=H('7')&&
                postAttestation.ObservationSha256!=b.ContextHash,"IMMEDIATE_V2_AFTER_OBSERVATION_INDEPENDENT_DIGEST");
            Reject(()=>postGuard.PrepareObservedAfter(postRequest("AFTER",p.Nonce,8,H('7'),postNow-100),
                engineFields,p.Nonce,postFields),"IMMEDIATE_V2_AFTER_OBSERVATION_RECONSTRUCTED_REQUEST");
            Reject(()=>postGuard.PrepareObservedAfter(postAfter,engineFields,new string('9',32),postFields),
                "IMMEDIATE_V2_AFTER_OBSERVATION_WRONG_NONCE");
            string[] wrongPostFields=(string[])postFields.Clone();wrongPostFields[1]="43";
            Reject(()=>postGuard.PrepareObservedAfter(postAfter,engineFields,p.Nonce,wrongPostFields),
                "IMMEDIATE_V2_AFTER_OBSERVATION_WRONG_TARGET");
            wrongPostFields=(string[])postFields.Clone();wrongPostFields[7]=(postNow-600).ToString(System.Globalization.CultureInfo.InvariantCulture);
            Reject(()=>postGuard.PrepareObservedAfter(postAfter,engineFields,p.Nonce,wrongPostFields),
                "IMMEDIATE_V2_AFTER_OBSERVATION_BEFORE_RECEIPT");
            Reject(()=>postGuard.SignObservedAfter(postAfter,engineFields,p.Nonce,wrongPostFields,null,
                p.ClientHash,H('1'),H('2'),H('3'),H('4'),H('5'),H('6')),"IMMEDIATE_V2_AFTER_SIGN_INVALID_OBSERVATION");
            Reject(()=>postGuard.SignObservedAfter(postAfter,engineFields,p.Nonce,postFields,null,
                p.ClientHash,H('1'),H('2'),H('3'),H('4'),H('5'),H('6')),"IMMEDIATE_V2_AFTER_SIGN_SECOND_ATTEMPT_REFUSED");

            // Exercise the production adapter itself, not just its sequence guard.
            // No consent store is provisioned in this fixture and no action is dispatched.
            var rawAdmissionGuard=new ViaLocalImmediateActionSequenceGuard();
            rawAdmissionGuard.Accept(postBefore);
            rawAdmissionGuard.BindBeforeAttestation(BeforeFixture(postBefore,postNow-900));
            rawAdmissionGuard.Accept(postTry);
            ViaLocalImmediateConsentStore.ConsentLease rejectedLease=null;
            Action<Action,string,string> rejectAdmission=(invoke,expected,label)=>{
                try { invoke(); }
                catch(InvalidOperationException ex) { Check(ex.Message==expected,label);return; }
                throw new Exception(label);
            };
            rejectAdmission(()=>ViaLocalActionJournal.ProducerAdmission.BeginPreparedWithCurrentConsent(
                journal,held,rawAdmissionGuard,postTry,engineFields,p.Nonce,root,"wrong-device",out rejectedLease),
                "IMMEDIATE_V2_ADMISSION_STORE_BINDING","V2_PRODUCTION_ADAPTER_WRONG_DEVICE");
            rejectAdmission(()=>ViaLocalActionJournal.ProducerAdmission.BeginPreparedWithCurrentConsent(
                journal,held,rawAdmissionGuard,postTry,engineFields,p.Nonce,dir,"fixture-device",out rejectedLease),
                "IMMEDIATE_V2_ADMISSION_STORE_BINDING","V2_PRODUCTION_ADAPTER_WRONG_DIRECTORY");
            rejectAdmission(()=>ViaLocalActionJournal.ProducerAdmission.BeginPreparedWithCurrentConsent(
                journal,held,rawAdmissionGuard,postTry,engineFields,new string('9',32),root,"fixture-device",out rejectedLease),
                "IMMEDIATE_V2_ADMISSION_PREPARATION_BINDING","V2_PRODUCTION_ADAPTER_WRONG_NONCE");
            rejectAdmission(()=>ViaLocalActionJournal.ProducerAdmission.BeginPreparedWithCurrentConsent(
                journal,held,rawAdmissionGuard,postTry,engineFields,p.Nonce,root,"fixture-device",out rejectedLease),
                "IMMEDIATE_V2_PREPARED_ADMISSION_STATE","V2_PRODUCTION_ADAPTER_RAW_READY");
            Check(rejectedLease==null&&genesis==Snapshot(dir)&&journal.NextRevision(held)==1,
                "V2_PRODUCTION_ADAPTER_REJECTIONS_NO_JOURNAL_WRITE_OR_LEASE");

            Func<ViaLocalActionJournal.ProducerAdmission> engineBegin=()=>ViaLocalActionJournal.ProducerAdmission.BeginPreparedFields(
                journal,held,engineFields,p.Nonce,c,H('5'),H('6'),8,now,context);
            Reject(()=>ViaLocalActionJournal.ProducerAdmission.BeginPreparedFields(journal,held,new string[22],p.Nonce,c,H('5'),H('6'),8,now,context),"V2_ENGINE_REJECT_LEGACY_SHAPE");
            engineFields[0]="012345";Reject(()=>engineBegin(),"V2_ENGINE_REJECT_NONCANONICAL_DECIMAL");engineFields[0]="12345";
            engineFields[1]="2147483648";Reject(()=>engineBegin(),"V2_ENGINE_REJECT_INT_OVERFLOW");engineFields[1]="42";
            engineFields[8]="2";Reject(()=>engineBegin(),"V2_ENGINE_REJECT_RETRY");engineFields[8]="1";
            engineFields[11]=H('9');Reject(()=>engineBegin(),"V2_ENGINE_REJECT_CONSENT_SUBSTITUTION");engineFields[11]=evidence[1];
            Check(genesis==Snapshot(dir),"V2_ENGINE_REJECTIONS_NO_WRITE");
            var admitted=engineBegin();
            Reject(()=>begin(),"V2_PREPARED_SECOND_ADMISSION_REFUSED");
            Check(admitted.Intent.Revision==1,"V2_NATIVE_BEGIN_DURABLE");
            Reject(()=>journal.PrepareProducerTerminal(q,b.NativeHash,b.EngineHash,77,1,now/1000),"V2_PENDING_NOT_TERMINAL");
            Check(admitted.CompleteVerified(synthetic,(intent,bytes)=>{
                bool exact=intent.ContextHash==context&&Convert.ToBase64String(bytes)==Convert.ToBase64String(synthetic);
                bytes[0]=0;
                return exact;
            })==2,"V2_NATIVE_COMPLETE_DURABLE");
            Check(Convert.ToBase64String(journal.ReadTerminal(q,b.NativeHash,b.EngineHash).CopyEvidence())==
                Convert.ToBase64String(synthetic),"V2_COMPLETE_VERIFIER_CANNOT_MUTATE_EVIDENCE");
            string committed=Snapshot(dir);
            var canon=journal.PrepareProducerTerminal(q,b.NativeHash,b.EngineHash,77,1,now/1000);
            string[] fields=Encoding.ASCII.GetString(canon).Split('\n');
            Check(fields.Length==18&&fields[6]==context&&fields[7]=="TERMINAL_DURABLE"&&fields[8]=="false"&&fields[10]=="2"&&fields[15]=="LOCAL_ONLY","V2_NATIVE_CANONICAL_RECEIPT");
            Reject(()=>admitted.Complete(synthetic),"V2_NATIVE_SECOND_TERMINAL_REFUSED");
            Reject(()=>journal.PrepareProducerTerminal(q,H('9'),b.EngineHash,77,1,now/1000),"V2_NATIVE_WRONG_BINARY_REFUSED");
            Check(Snapshot(dir)==committed,"V2_NATIVE_READ_ONLY_AND_NO_REWRITE");
            int calls=0;
            Func<ViaLocalActionJournal.TerminalCandidate,bool> verifier=candidate=>{
                calls++;
                byte[] copy=candidate.CopyEvidence();
                bool same=Convert.ToBase64String(copy)==Convert.ToBase64String(synthetic);
                copy[0]=0;
                return same&&candidate.Revision==2&&candidate.Intent.ContextHash==context;
            };
            var verified=journal.ReadVerifiedProducerTerminal(q,b.NativeHash,b.EngineHash,verifier);
            Check(calls==1&&verified.Revision==2&&Convert.ToBase64String(verified.CopyEvidence())==Convert.ToBase64String(synthetic),"V2_VERIFIED_SOURCE_EXACT_IMMUTABLE");
            Reject(()=>journal.ReadVerifiedProducerTerminal(q,b.NativeHash,b.EngineHash,null),"V2_SOURCE_REQUIRES_VERIFIER");
            Reject(()=>journal.ReadVerifiedProducerTerminal(q,b.NativeHash,b.EngineHash,_=>false),"V2_SOURCE_REJECTS_UNVERIFIED");
            Reject(()=>journal.ReadVerifiedProducerTerminal(q,H('9'),b.EngineHash,verifier),"V2_SOURCE_REJECTS_WRONG_PIN");
            var wrongQuery=new ViaLocalActionReceiptContract.Query(H('d'),b.ActionId,b.Attempt,b.PayloadHash,b.TargetHash,H('9'));
            Reject(()=>journal.ReadVerifiedProducerTerminal(wrongQuery,b.NativeHash,b.EngineHash,verifier),"V2_SOURCE_REJECTS_WRONG_CONTEXT");
            Check(calls==1&&Snapshot(dir)==committed,"V2_SOURCE_REJECTIONS_NO_WRITE_OR_VERIFIER_BYPASS");
            var history=journal.ReadVerifiedPreparedTerminal(engineFields,p.Nonce,q,b.NativeHash,b.EngineHash,verifier);
            Check(calls==2&&history.Revision==2,"V2_HISTORICAL_ORIGINAL_PREPARATION_VERIFIED");
            Reject(()=>journal.ReadVerifiedPreparedTerminal(engineFields,new string('9',32),q,b.NativeHash,b.EngineHash,verifier),"V2_HISTORICAL_WRONG_NONCE");
            Reject(()=>journal.ReadVerifiedPreparedTerminal(engineFields,p.Nonce,wrongQuery,b.NativeHash,b.EngineHash,verifier),"V2_HISTORICAL_WRONG_CONTEXT");
            Reject(()=>journal.ReadVerifiedPreparedTerminal(engineFields,p.Nonce,q,b.NativeHash,H('9'),verifier),"V2_HISTORICAL_WRONG_ENGINE");
            engineFields[11]=H('9');
            Reject(()=>journal.ReadVerifiedPreparedTerminal(engineFields,p.Nonce,q,b.NativeHash,b.EngineHash,verifier),"V2_HISTORICAL_ALTERED_PREPARATION");
            engineFields[11]=evidence[1];
            Reject(()=>journal.ReadVerifiedPreparedTerminal(engineFields,p.Nonce,q,b.NativeHash,b.EngineHash,_=>false),"V2_HISTORICAL_UNVERIFIED_EVIDENCE");
            Check(calls==2&&Snapshot(dir)==committed,"V2_HISTORICAL_READ_ONLY_NO_REPLAY");

            string deniedDir=Path.Combine(root,"immediate-v2-denied-terminal");
            var deniedJournal=ProvisionProducerStoreFixture(deniedDir,lane,"fixture-device",p.NativeHash,p.EngineHash,'7',held);
            var denied=ViaLocalActionJournal.ProducerAdmission.BeginPreparedFields(deniedJournal,held,engineFields,p.Nonce,c,H('5'),H('6'),8,now,context);
            string pending=Snapshot(deniedDir);
            Reject(()=>denied.CompleteVerified(synthetic,(intent,bytes)=>false),"V2_COMPLETE_REFUSES_UNVERIFIED");
            Reject(()=>denied.Complete(synthetic),"V2_COMPLETE_CANNOT_RETRY_REJECTED_EVIDENCE");
            Reject(()=>deniedJournal.PrepareProducerTerminal(q,b.NativeHash,b.EngineHash,77,1,now/1000),"V2_COMPLETE_REJECTION_NOT_TERMINAL");
            Check(pending==Snapshot(deniedDir),"V2_COMPLETE_REJECTION_PRESERVES_ADMISSION");
            string effectDir=Path.Combine(root,"immediate-v2-effect");
            var effectJournal=ProvisionProducerStoreFixture(effectDir,lane,"fixture-device",p.NativeHash,p.EngineHash,'6',held);
            var effect=ViaLocalActionJournal.ProducerAdmission.BeginPreparedFields(effectJournal,held,engineFields,p.Nonce,c,H('5'),H('6'),8,now,context);
            Reject(()=>effect.BeginImmediateEffectAttempt(null,null,engineFields,p.Nonce),"V2_EFFECT_REQUIRES_REAL_CONSUMED_CONSENT");
            string[] after={"12345","42","43","1","134000000000000000",H('1'),H('2'),"1796820000400"};
            byte[] effectBytes=ViaLocalActivationEffect.Build(effect.Intent,engineFields,p.Nonce,1796820000200L,after);
            using(var effectSha=System.Security.Cryptography.SHA256.Create()) {
                string effectHash=BitConverter.ToString(effectSha.ComputeHash(effectBytes)).Replace("-","").ToLowerInvariant();
                Check(effectHash=="eee91f2427c2980db0065c66d43e263a7746d49d172dd1e0decca78464cfbc7c","V2_EFFECT_GO_CSHARP_EXACT_SHA256");
            }
            var fixture=new ViaLocalActionJournal.TerminalCandidate(effect.Intent,2,H('9'),effectBytes);
            Check(ViaLocalActivationEffect.Verify(fixture,engineFields,p.Nonce),"V2_EFFECT_EXACT_CANONICAL");
            byte[] altered=(byte[])effectBytes.Clone();altered[0]=0;
            Check(!ViaLocalActivationEffect.Verify(new ViaLocalActionJournal.TerminalCandidate(effect.Intent,2,H('9'),altered),engineFields,p.Nonce),"V2_EFFECT_ALTERED_REJECTED");
            after[1]="43";Reject(()=>ViaLocalActivationEffect.Build(effect.Intent,engineFields,p.Nonce,1796820000200L,after),"V2_EFFECT_PID_CHANGED");after[1]="42";
            Reject(()=>ViaLocalActivationEffect.Build(effect.Intent,engineFields,p.Nonce,1796820005000L,after),"V2_EFFECT_EXPIRED_START");
            after[7]="1796820001300";Reject(()=>ViaLocalActivationEffect.Build(effect.Intent,engineFields,p.Nonce,1796820000200L,after),"V2_EFFECT_LATE_OBSERVATION");after[7]="1796820000400";
            Check(effect.CompleteObservedActivation(engineFields,p.Nonce,1796820000200L,after)==2,"V2_EFFECT_DURABLE_COMPLETE");
            string effectSnapshot=Snapshot(effectDir);
            var effectHistory=effectJournal.ReadVerifiedPreparedTerminal(engineFields,p.Nonce,q,b.NativeHash,b.EngineHash,x=>ViaLocalActivationEffect.Verify(x,engineFields,p.Nonce));
            Check(effectHistory.Revision==2&&Convert.ToBase64String(effectHistory.CopyEvidence())==Convert.ToBase64String(effectBytes),"V2_EFFECT_DURABLE_HISTORICAL_VERIFY");

            var receiptRequest=new ViaLocalImmediateActionRequestV2(ViaLocalImmediateActionRequestV2.ProtocolName,
                "TRY_ONCE",H('d'),b.ActionId,1,b.PayloadHash,b.TargetHash,b.ContextHash,p.Nonce,
                77,1,134000000000000000L,p.ClientHash,b.NativeHash,b.EngineHash,8,"",1796820000100L);
            var durableReceipt=effect.PrepareCompletedImmediateReceipt(receiptRequest,engineFields,p.Nonce,1,1796820000500L);
            Check(durableReceipt.Outcome=="completed"&&!durableReceipt.NeverAdmitted&&
                durableReceipt.Revision==2&&durableReceipt.EvidenceSha256==effectHistory.EvidenceHash&&
                durableReceipt.EffectSha256==effectHistory.EvidenceHash&&durableReceipt.Challenge==receiptRequest.Challenge&&
                durableReceipt.Pid==77&&durableReceipt.ClientSha256==p.ClientHash,"V2_DURABLE_RECEIPT_EXACT_EFFECT_AND_PEER");
            Reject(()=>admitted.PrepareCompletedImmediateReceipt(receiptRequest,engineFields,p.Nonce,1,1796820000500L),
                "V2_DURABLE_RECEIPT_UNTYPED_EFFECT_REFUSED");
            Reject(()=>denied.PrepareCompletedImmediateReceipt(receiptRequest,engineFields,p.Nonce,1,1796820000500L),
                "V2_DURABLE_RECEIPT_PENDING_REFUSED");
            Reject(()=>effect.PrepareCompletedImmediateReceipt(receiptRequest,engineFields,p.Nonce,2,1796820000500L),
                "V2_DURABLE_RECEIPT_STALE_REVISION_REFUSED");
            Reject(()=>effect.PrepareCompletedImmediateReceipt(receiptRequest,engineFields,new string('9',32),1,1796820000500L),
                "V2_DURABLE_RECEIPT_NONCE_SUBSTITUTION_REFUSED");
            Reject(()=>effect.PrepareCompletedImmediateReceipt(receiptRequest,engineFields,p.Nonce,1,1796820000300L),
                "V2_DURABLE_RECEIPT_PRECEDES_OBSERVATION_REFUSED");
            var mismatchedReceiptRequest=new ViaLocalImmediateActionRequestV2(receiptRequest.Protocol,
                receiptRequest.Phase,receiptRequest.Challenge,receiptRequest.ActionId,1,receiptRequest.PayloadSha256,
                receiptRequest.TargetSha256,receiptRequest.ContextSha256,receiptRequest.NativeNonce,77,1,
                receiptRequest.ProcessCreationFiletime,H('9'),receiptRequest.NativeSha256,receiptRequest.EngineSha256,8,"",1796820000100L);
            Reject(()=>effect.PrepareCompletedImmediateReceipt(mismatchedReceiptRequest,engineFields,p.Nonce,1,1796820000500L),
                "V2_DURABLE_RECEIPT_CLIENT_SUBSTITUTION_REFUSED");

            var wrongConsentReceiptRequest=new ViaLocalImmediateActionRequestV2(receiptRequest.Protocol,
                receiptRequest.Phase,receiptRequest.Challenge,receiptRequest.ActionId,1,receiptRequest.PayloadSha256,
                receiptRequest.TargetSha256,receiptRequest.ContextSha256,receiptRequest.NativeNonce,77,1,
                receiptRequest.ProcessCreationFiletime,p.ClientHash,receiptRequest.NativeSha256,receiptRequest.EngineSha256,9,"",1796820000100L);
            Reject(()=>effect.PrepareCompletedImmediateReceipt(wrongConsentReceiptRequest,engineFields,p.Nonce,1,1796820000500L),
                "V2_DURABLE_RECEIPT_CONSENT_REVISION_REFUSED");
            bool wrongReceiptThread=false;
            var receiptThread=new Thread(new ThreadStart(delegate {
                try { effect.PrepareCompletedImmediateReceipt(receiptRequest,engineFields,p.Nonce,1,1796820000500L); }
                catch(InvalidOperationException) { wrongReceiptThread=true; }
            }));
            receiptThread.Start();receiptThread.Join();
            Check(wrongReceiptThread,"V2_DURABLE_RECEIPT_WRONG_THREAD_REFUSED");
            Check(effectSnapshot==Snapshot(effectDir),"V2_DURABLE_RECEIPT_READ_ONLY");

            string signFixtureName="VIA.DurableReceipt.Fixture."+Guid.NewGuid().ToString("N");
            var signParameters=new CngKeyCreationParameters {
                Provider=CngProvider.MicrosoftSoftwareKeyStorageProvider,
                ExportPolicy=CngExportPolicies.None,KeyUsage=CngKeyUsages.Signing
            };
            using(var signFixture=CngKey.Create(CngAlgorithm.ECDsaP256,signFixtureName,signParameters)) {
                try {
                    byte[] pub=signFixture.Export(CngKeyBlobFormat.EccPublicBlob);
                    string sx=BitConverter.ToString(pub,8,32).Replace("-","").ToLowerInvariant();
                    string sy=BitConverter.ToString(pub,40,32).Replace("-","").ToLowerInvariant();
                    ViaLocalImmediateActionReceiptV2 signedReceipt=null;
                    Reject(()=>admitted.SignCompletedImmediateReceiptWithKey(signFixture,signFixtureName,
                        receiptRequest,engineFields,p.Nonce,p.ClientHash,sx,sy,H('7'),H('8'),1,
                        1796820000500L,1796820000500L,out signedReceipt),"V2_SIGN_DURABLE_UNTYPED_REFUSED");
                    Check(signedReceipt==null,"V2_SIGN_REFUSAL_NO_RECEIPT");
                    byte[] signedFrame=effect.SignCompletedImmediateReceiptWithKey(signFixture,signFixtureName,
                        receiptRequest,engineFields,p.Nonce,p.ClientHash,sx,sy,H('7'),H('8'),1,
                        1796820000500L,1796820000500L,out signedReceipt);
                    string wire=Encoding.ASCII.GetString(signedFrame);
                    string sigHex=wire.Substring(wire.IndexOf("\"signature\":\"",StringComparison.Ordinal)+13,128);
                    byte[] sigBytes=new byte[64];
                    for(int signatureIndex=0;signatureIndex<sigBytes.Length;signatureIndex++)
                        sigBytes[signatureIndex]=Convert.ToByte(sigHex.Substring(signatureIndex*2,2),16);
                    using(var pubKey=CngKey.Import(pub,CngKeyBlobFormat.EccPublicBlob))
                    using(var verifierKey=new ECDsaCng(pubKey))
                        Check(signedReceipt.EvidenceSha256==effectHistory.EvidenceHash&&
                            verifierKey.VerifyHash(ViaLocalActionReceiptContract.Digest(signedReceipt.Canonical(1)),sigBytes),
                            "V2_SIGN_DURABLE_EXACT_SIGNATURE");
                    Reject(()=>effect.SignCompletedImmediateReceiptWithKey(signFixture,signFixtureName,
                        receiptRequest,engineFields,p.Nonce,p.ClientHash,sx,sy,H('7'),H('8'),1,
                        1796820000500L,1796820000500L,out signedReceipt),"V2_SIGN_DURABLE_SECOND_ATTEMPT_REFUSED");
                    Check(effectSnapshot==Snapshot(effectDir),"V2_SIGN_DURABLE_NO_JOURNAL_WRITE");
                    Reject(()=>effect.RequireSignedReceiptAfterRequest(postGuard,postAfter),
                        "V2_AFTER_FIXTURE_SIGNER_NOT_PRODUCTION_HANDOFF");
                    Reject(()=>effect.SignCompletedAfterAttestation(postGuard,postAfter,engineFields,p.Nonce,postFields,
                        null,p.ClientHash,H('1'),H('2'),H('3'),H('4'),H('5'),H('6')),
                        "V2_AFTER_UNSIGNED_SEQUENCE_CANNOT_ACCESS_KEY");
                } finally { signFixture.Delete(); }
            }


            Reject(()=>effect.CompleteObservedActivation(engineFields,p.Nonce,1796820000200L,after),"V2_EFFECT_SECOND_TERMINAL_REFUSED");
            Check(effectSnapshot==Snapshot(effectDir),"V2_EFFECT_HISTORICAL_NO_WRITE");
            // Actual create-only DPAPI fixture in the original lane directory.
            string markerPath=Path.Combine(Path.GetDirectoryName(lane),"via-local-slot-unreconciled.v1");
            string[] markerNames={"hwnd","pid","thread","session","creation_filetime","image_sha256","title_sha256","action_id","attempt",
                "observed_unix_ms","valid_until_unix_ms","grant_evidence_sha256","client_sha256","native_sha256","engine_sha256",
                "foreground_hwnd","foreground_pid","foreground_thread","foreground_creation_filetime"};
            var markerJson=new System.Text.StringBuilder();
            markerJson.Append("{\"schema\":\"via.native-local-pending-binding.v2\",\"state\":\"PREPARED_UNCERTAIN_NO_REPLAY\",\"device_id\":\"fixture-device\",\"action_id\":\"");
            markerJson.Append(b.ActionId).Append("\",\"attempt\":1,\"payload_sha256\":\"").Append(b.PayloadHash)
                .Append("\",\"target_sha256\":\"").Append(b.TargetHash).Append("\",\"context_sha256\":\"").Append(b.ContextHash)
                .Append("\",\"native_nonce\":\"").Append(p.Nonce).Append("\",\"engine_pid\":77,\"engine_session\":1,\"issued_unix\":1796820000,\"mode\":\"LOCAL_ONLY\",\"activation_fields\":{");
            for(int markerIndex=0;markerIndex<markerNames.Length;markerIndex++) {
                if(markerIndex!=0)markerJson.Append(",");
                markerJson.Append("\"").Append(markerNames[markerIndex]).Append("\":\"").Append(engineFields[markerIndex]).Append("\"");
            }
            markerJson.Append("}}");
            byte[] markerCipher=System.Security.Cryptography.ProtectedData.Protect(System.Text.Encoding.ASCII.GetBytes(markerJson.ToString()),
                null,System.Security.Cryptography.DataProtectionScope.CurrentUser);
            using(var markerFile=new FileStream(markerPath,FileMode.CreateNew,FileAccess.Write,FileShare.None))
            { markerFile.Write(markerCipher,0,markerCipher.Length);markerFile.Flush(true); }
            string markerHash;
            using(var markerSha=System.Security.Cryptography.SHA256.Create())
                markerHash=BitConverter.ToString(markerSha.ComputeHash(markerCipher)).Replace("-","").ToLowerInvariant();
            var markerTerminal=effectJournal.ReadImmediateMarkerTerminal(markerHash,"fixture-device",77,1,p.ClientHash,q,b.NativeHash,b.EngineHash);
            Check(markerTerminal.Revision==2&&Convert.ToBase64String(markerTerminal.CopyEvidence())==Convert.ToBase64String(effectBytes),"V2_MARKER_NATIVE_TYPED_SOURCE");
            Reject(()=>effectJournal.ReadImmediateMarkerTerminal(H('9'),"fixture-device",77,1,p.ClientHash,q,b.NativeHash,b.EngineHash),"V2_MARKER_NATIVE_BAD_PIN");
            Reject(()=>effectJournal.ReadImmediateMarkerTerminal(markerHash,"different-device",77,1,p.ClientHash,q,b.NativeHash,b.EngineHash),"V2_MARKER_NATIVE_BAD_DEVICE");
            Reject(()=>effectJournal.ReadImmediateMarkerTerminal(markerHash,"fixture-device",78,1,p.ClientHash,q,b.NativeHash,b.EngineHash),"V2_MARKER_NATIVE_BAD_PID");
            Reject(()=>effectJournal.ReadImmediateMarkerTerminal(markerHash,"fixture-device",77,2,p.ClientHash,q,b.NativeHash,b.EngineHash),"V2_MARKER_NATIVE_BAD_SESSION");
            Reject(()=>effectJournal.ReadImmediateMarkerTerminal(markerHash,"fixture-device",77,1,p.ClientHash,wrongQuery,b.NativeHash,b.EngineHash),"V2_MARKER_NATIVE_BAD_QUERY");
            Reject(()=>journal.ReadImmediateMarkerTerminal(markerHash,"fixture-device",77,1,p.ClientHash,q,b.NativeHash,b.EngineHash),"V2_MARKER_NATIVE_UNTYPED_EFFECT_REJECTED");
            Reject(()=>effectJournal.ReadImmediateMarkerTerminal(markerHash,"fixture-device",77,1,H('9'),q,b.NativeHash,b.EngineHash),"V2_MARKER_NATIVE_BAD_CLIENT");
            Check(Convert.ToBase64String(File.ReadAllBytes(markerPath))==Convert.ToBase64String(markerCipher)&&effectSnapshot==Snapshot(effectDir),"V2_MARKER_NATIVE_READ_ONLY");
            // All mutations are confined to this synthetic temporary marker.
            // Recompute the pin for each malformed plaintext so rejection
            // exercises the parser/binding rather than the ciphertext hash.
            string originalMarkerJson=markerJson.ToString();
            Action<string,string> rejectMarker=(badJson,testName)=>{
                byte[] badCipher=System.Security.Cryptography.ProtectedData.Protect(
                    System.Text.Encoding.ASCII.GetBytes(badJson),null,
                    System.Security.Cryptography.DataProtectionScope.CurrentUser);
                string badHash;
                using(var badSha=System.Security.Cryptography.SHA256.Create())
                    badHash=BitConverter.ToString(badSha.ComputeHash(badCipher)).Replace("-","").ToLowerInvariant();
                File.WriteAllBytes(markerPath,badCipher);
                try {
                    Reject(()=>effectJournal.ReadImmediateMarkerTerminal(badHash,"fixture-device",77,1,p.ClientHash,q,b.NativeHash,b.EngineHash),testName);
                    Check(Convert.ToBase64String(File.ReadAllBytes(markerPath))==Convert.ToBase64String(badCipher)&&
                        effectSnapshot==Snapshot(effectDir),testName+"_NO_WRITE");
                } finally { File.WriteAllBytes(markerPath,markerCipher); }
            };
            rejectMarker(originalMarkerJson+"\n","V2_MARKER_TRAILING_BYTES");
            rejectMarker(originalMarkerJson.Replace("\"attempt\":1,","\"attempt\":01,"),"V2_MARKER_NONCANONICAL_NUMBER");
            rejectMarker(originalMarkerJson.Replace("\"attempt\":1,","\"attempt\":1,\"attempt\":1,"),"V2_MARKER_DUPLICATE_FIELD");
            rejectMarker(originalMarkerJson.Replace("PREPARED_UNCERTAIN_NO_REPLAY","TERMINAL_DURABLE"),"V2_MARKER_WRONG_STATE");
            rejectMarker(originalMarkerJson.Replace("\"mode\":\"LOCAL_ONLY\"","\"mode\":\"REMOTE\""),"V2_MARKER_WRONG_MODE");
            rejectMarker(originalMarkerJson.Replace("\"issued_unix\":1796820000","\"issued_unix\":1796820005"),"V2_MARKER_OUTSIDE_ORIGINAL_INTERVAL");
            rejectMarker(originalMarkerJson.Replace("\"foreground_pid\":\"51\"","\"foreground_pid\":\"52\""),"V2_MARKER_CHANGED_PREPARATION");
            var restoredMarker=effectJournal.ReadImmediateMarkerTerminal(markerHash,"fixture-device",77,1,p.ClientHash,q,b.NativeHash,b.EngineHash);
            Check(restoredMarker.Revision==2&&restoredMarker.EvidenceHash==markerTerminal.EvidenceHash&&
                effectSnapshot==Snapshot(effectDir),"V2_MARKER_VALID_AFTER_NEGATIVE_CASES");

            string failedEffectDir=Path.Combine(root,"immediate-v2-effect-failed");
            var failedEffectJournal=ProvisionProducerStoreFixture(failedEffectDir,lane,"fixture-device",p.NativeHash,p.EngineHash,'5',held);
            var failedEffect=ViaLocalActionJournal.ProducerAdmission.BeginPreparedFields(failedEffectJournal,held,engineFields,p.Nonce,c,H('5'),H('6'),8,now,context);
            string failedSnapshot=Snapshot(failedEffectDir);
            after[1]="43";
            Reject(()=>failedEffect.CompleteObservedActivation(engineFields,p.Nonce,1796820000200L,after),"V2_EFFECT_INVALID_TARGET_NO_TERMINAL");after[1]="42";
            Reject(()=>failedEffect.CompleteObservedActivation(engineFields,p.Nonce,1796820000200L,after),"V2_EFFECT_FAILED_ATTEMPT_NOT_RETRIED");
            Check(failedSnapshot==Snapshot(failedEffectDir),"V2_EFFECT_FAILED_ADMISSION_PRESERVED");
        }
    }

    static object InvokePrivate(Type type, object instance, string name, object[] args)
    {
        if(args==null)args=new object[0];
        BindingFlags flags=BindingFlags.NonPublic|BindingFlags.Public|BindingFlags.DeclaredOnly;
        flags|=instance==null?BindingFlags.Static:BindingFlags.Instance;
        MethodInfo method=null;
        MethodInfo[] methods=type.GetMethods(flags);
        for(int i=0;i<methods.Length;i++)
        {
            MethodInfo candidate=methods[i];
            if(candidate.Name!=name)continue;
            ParameterInfo[] parameters=candidate.GetParameters();
            if(parameters.Length!=args.Length)continue;
            bool compatible=true;
            for(int p=0;p<parameters.Length;p++)
            {
                Type expected=parameters[p].ParameterType;
                if(expected.IsByRef)expected=expected.GetElementType();
                object value=args[p];
                if(value==null)
                {
                    if(expected.IsValueType&&Nullable.GetUnderlyingType(expected)==null){compatible=false;break;}
                    continue;
                }
                if(!expected.IsInstanceOfType(value)){compatible=false;break;}
            }
            if(compatible){method=candidate;break;}
        }
        if(method==null)throw new MissingMethodException(type.FullName,name);
        try{return method.Invoke(instance,args);}
        catch(TargetInvocationException error)
        {
            if(error.InnerException!=null)throw error.InnerException;
            throw;
        }
    }
    static string PrivateString(object instance, string name)
    {
        FieldInfo field=instance.GetType().GetField(name,BindingFlags.Instance|BindingFlags.NonPublic);
        if(field==null)throw new MissingFieldException(instance.GetType().FullName,name);
        return (string)field.GetValue(instance);
    }

    static void RunImmediateConsentStore(string root)
    {
        Type st=typeof(ViaLocalActionJournal).Assembly.GetType("ViaLocalImmediateConsentStore",true);
        string mel=Path.Combine(root,"consent-mel");Directory.CreateDirectory(mel);
        const string device="LITE-CONSENT-SMOKE-DEVICE";
        object store=InvokePrivate(st,null,"OpenInternal",new object[]{mel,device,true});
        string owner=PrivateString(store,"ownerHash"),deviceHash=PrivateString(store,"deviceHash");
        long now=DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(),approved=now-300;
        var target=new ViaLocalOnDemandActivation.Target{Window=12345,PID=42,Thread=43,Session=1,
            CreationFiletime=134000000000000000L,Process="notepad",ImageHash=H('1'),TitleHash=H('2')};
        var pair=ViaLocalOnDemandActivation.Intent(target,H('a'));
        var consent=new ViaLocalOnDemandActivation.Consent{ApprovalId=H('4'),OwnerHash=owner,DeviceHash=deviceHash,
            ActionId=H('a'),PayloadHash=pair[0],TargetHash=pair[1],Attempt=1,Approved=approved,
            Expires=now+20000,Revision=1,ClientHash=H('e'),NativeHash=H('f'),EngineHash=H('3')};
        var prep=new ViaLocalOnDemandActivation.Preparation{ActionId=H('a'),Attempt=1,Nonce=new string('b',32),
            Observed=now-100,ValidUntil=now+3500,ClientHash=H('e'),NativeHash=H('f'),EngineHash=H('3'),
            ForegroundWindow=8888,ForegroundPID=44,ForegroundThread=45,ForegroundCreation=134000000000000001L};
        string[] evidence=ViaLocalOnDemandActivation.ConsentEvidence(target,prep,consent,owner,deviceHash,1,now);
        prep.GrantEvidence=evidence[1];
        string context=ViaLocalOnDemandActivation.Build(target,prep).ContextHash;
        object approval=InvokePrivate(st,null,"NewEvent",new object[]{"APPROVE",consent.ApprovalId,owner,deviceHash,
            consent.ActionId,1,pair[0],pair[1],H('e'),H('f'),H('3'),approved,consent.Expires,approved,1L});
        string beforeApproval=Snapshot(Path.Combine(mel,"via-local-action-consent-v2"));
        Reject(()=>InvokePrivate(st,store,"AppendRecord",new object[]{approval}),
            "OWNER_CONSENT_APPROVAL_RAW_APPEND_REFUSED");
        Reject(()=>InvokePrivate(st,store,"AppendRecordBeforeDeadline",new object[]{approval,consent.Expires,null}),
            "OWNER_CONSENT_APPROVAL_WITHOUT_OBSERVATION_REFUSED");
        Check(beforeApproval==Snapshot(Path.Combine(mel,"via-local-action-consent-v2")),
            "OWNER_CONSENT_APPROVAL_REFUSALS_NO_WRITE");
        int observedBeforeAppend=0;
        InvokePrivate(st,store,"AppendRecordBeforeDeadline",new object[]{approval,consent.Expires,
            (Action)(()=>{ViaLocalImmediateConsentStore.RequireUnchangedAttendedTarget(consent.ActionId,pair,()=>target);observedBeforeAppend++;})});
        Check(observedBeforeAppend==1,"OWNER_CONSENT_APPROVAL_FINAL_OBSERVATION_CALLED");
        ((IDisposable)store).Dispose();
        Reject(()=>InvokePrivate(st,null,"AcquireCurrent",new object[]{mel,device,target,prep,H('9')}),
            "OWNER_CONSENT_WRONG_CONTEXT_NO_CONSUME");
        Reject(()=>InvokePrivate(st,null,"AcquireCurrent",new object[]{mel,"OTHER-CONSENT-SMOKE-DEVICE",target,prep,context}),
            "OWNER_CONSENT_WRONG_DEVICE_NO_CONSUME");
        string absentMel=Path.Combine(root,"consent-not-provisioned");
        Reject(()=>InvokePrivate(st,null,"AcquireCurrent",new object[]{absentMel,device,target,prep,context}),
            "OWNER_CONSENT_UNPROVISIONED_STORE_REFUSED");
        Check(!Directory.Exists(absentMel),"OWNER_CONSENT_UNPROVISIONED_STORE_NOT_CREATED");
        // READY is read-only even when a caller substitutes a bound field.
        string consentRoot=Path.Combine(mel,"via-local-action-consent-v2");
        string consentBeforeRead=Snapshot(consentRoot);
        long readRevision;
        var exactRead=ViaLocalImmediateConsentStore.ReadCurrent(mel,device,H('a'),pair[0],pair[1],1,
            H('e'),H('f'),H('3'),now,out readRevision);
        Check(exactRead!=null&&readRevision==1&&exactRead.ApprovalId==consent.ApprovalId,
            "OWNER_CONSENT_READY_EXACT_READ");
        Check(ViaLocalImmediateConsentStore.ReadCurrent(mel,device,H('9'),pair[0],pair[1],1,
            H('e'),H('f'),H('3'),now,out readRevision)==null,"OWNER_CONSENT_READY_WRONG_ACTION");
        Check(ViaLocalImmediateConsentStore.ReadCurrent(mel,device,H('a'),H('9'),pair[1],1,
            H('e'),H('f'),H('3'),now,out readRevision)==null,"OWNER_CONSENT_READY_WRONG_PAYLOAD");
        Check(ViaLocalImmediateConsentStore.ReadCurrent(mel,device,H('a'),pair[0],H('9'),1,
            H('e'),H('f'),H('3'),now,out readRevision)==null,"OWNER_CONSENT_READY_WRONG_TARGET");
        Check(ViaLocalImmediateConsentStore.ReadCurrent(mel,device,H('a'),pair[0],pair[1],2,
            H('e'),H('f'),H('3'),now,out readRevision)==null,"OWNER_CONSENT_READY_WRONG_ATTEMPT");
        Check(ViaLocalImmediateConsentStore.ReadCurrent(mel,device,H('a'),pair[0],pair[1],1,
            H('9'),H('f'),H('3'),now,out readRevision)==null,"OWNER_CONSENT_READY_WRONG_CLIENT");
        Check(ViaLocalImmediateConsentStore.ReadCurrent(mel,device,H('a'),pair[0],pair[1],1,
            H('e'),H('9'),H('3'),now,out readRevision)==null,"OWNER_CONSENT_READY_WRONG_NATIVE");
        Check(ViaLocalImmediateConsentStore.ReadCurrent(mel,device,H('a'),pair[0],pair[1],1,
            H('e'),H('f'),H('9'),now,out readRevision)==null,"OWNER_CONSENT_READY_WRONG_ENGINE");
        Check(ViaLocalImmediateConsentStore.ReadCurrent(mel,device,H('a'),pair[0],pair[1],1,
            H('e'),H('f'),H('3'),consent.Expires,out readRevision)==null,"OWNER_CONSENT_READY_EXPIRED_BOUNDARY");
        Check(consentBeforeRead==Snapshot(consentRoot),"OWNER_CONSENT_READY_READS_NO_LEDGER_WRITE");

        // Qualification-only key and retained lane; never open a production key.
        long sealNow=DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        string[] sealFields={"12345","42","43","1","134000000000000000",H('1'),H('2'),H('a'),"1",
            sealNow.ToString(System.Globalization.CultureInfo.InvariantCulture),
            (sealNow+5000).ToString(System.Globalization.CultureInfo.InvariantCulture),"",H('e'),H('f'),H('3'),
            "8888","44","45","134000000000000001"};
        long sealRevision;
        sealFields=ViaLocalImmediateConsentStore.PrepareObservedFieldsFromStore(mel,device,sealFields,prep.Nonce,out sealRevision);
        string sealLane=Path.Combine(root,"preparation-publisher.lane-lock");
        string keyName="VIA.Preparation.Publisher.Fixture."+Guid.NewGuid().ToString("N");
        var parameters=new CngKeyCreationParameters{Provider=CngProvider.MicrosoftSoftwareKeyStorageProvider,
            ExportPolicy=CngExportPolicies.None,KeyUsage=CngKeyUsages.Signing};
        using(var key=CngKey.Create(CngAlgorithm.ECDsaP256,keyName,parameters))
        using(var held=OpenLane(sealLane))
        using(var stop=new ManualResetEvent(false)) {
            try {
                byte[] pub=key.Export(CngKeyBlobFormat.EccPublicBlob);
                string x=BitConverter.ToString(pub,8,32).Replace("-","").ToLowerInvariant();
                string y=BitConverter.ToString(pub,40,32).Replace("-","").ToLowerInvariant();
                bool live=true;
                Func<ViaLocalImmediatePreparationPublisher> make=()=>new ViaLocalImmediatePreparationPublisher(sealLane,held,stop,()=>live);
                Func<ViaLocalImmediatePreparationPublisher,long,byte[]> sign=(instance,rev)=>instance.SignFromStoreWithKey(key,keyName,
                    mel,device,sealFields,prep.Nonce,owner,deviceHash,rev,H('7'),71,1,134000000000000030L,9,
                    H('e'),x,y,H('7'),H('8'),H('9'),H('a'));
                var publisher=make();
                byte[] sealedFrame=sign(publisher,sealRevision);
                Check(sealedFrame.Length>129,"PREPARATION_PUBLISHER_EXISTING_CONSENT_SIGNED");
                Reject(()=>sign(publisher,sealRevision),"PREPARATION_PUBLISHER_REPLAY_REFUSED");
                Reject(()=>sign(make(),sealRevision+1),"PREPARATION_PUBLISHER_WRONG_REVISION_REFUSED");
                publisher=make();live=false;
                Reject(()=>sign(publisher,sealRevision),"PREPARATION_PUBLISHER_LOST_SCOPE_REFUSED");
                live=true;
                Reject(()=>sign(publisher,sealRevision),"PREPARATION_PUBLISHER_FAILED_ATTEMPT_CONSUMED");
                int scopeChecks=0;
                publisher=new ViaLocalImmediatePreparationPublisher(sealLane,held,stop,()=>++scopeChecks<4);
                Reject(()=>sign(publisher,sealRevision),"PREPARATION_PUBLISHER_POST_SIGN_SCOPE_REFUSED");
                publisher=make();stop.Set();
                Reject(()=>sign(publisher,sealRevision),"PREPARATION_PUBLISHER_STOP_REFUSED");
                stop.Reset();
                publisher=make();held.Dispose();
                Reject(()=>sign(publisher,sealRevision),"PREPARATION_PUBLISHER_LOST_LANE_REFUSED");
                using(var secondLane=OpenLane(Path.Combine(root,"publisher-thread.lane-lock"))) {
                    var crossThreadPublisher=new ViaLocalImmediatePreparationPublisher(secondLane.Name,secondLane,stop,()=>true);
                    Exception denied=null;
                    var worker=new System.Threading.Thread(()=>{try{sign(crossThreadPublisher,sealRevision);}catch(Exception ex){denied=ex;}});
                    worker.Start();
                    Check(worker.Join(3000)&&denied is InvalidOperationException,"PREPARATION_PUBLISHER_CROSS_THREAD_DENIED");
                    Reject(()=>sign(crossThreadPublisher,sealRevision),"PREPARATION_PUBLISHER_CROSS_THREAD_ATTEMPT_CONSUMED");
                }
                Check(consentBeforeRead==Snapshot(consentRoot),"PREPARATION_PUBLISHER_CONSENT_UNCHANGED");
            } finally {key.Delete();}
        }
        // READY is read-only and cannot provision a missing owner store.
        long readyTime=DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        var readyRequest=new ViaLocalImmediateActionRequestV2(ViaLocalImmediateActionRequestV2.ProtocolName,
            "BEFORE",H('c'),H('a'),1,pair[0],pair[1],context,"",77,1,134000000000000000L,
            prep.ClientHash,prep.NativeHash,prep.EngineHash,0,"",readyTime);
        var readyGuard=new ViaLocalImmediateActionSequenceGuard();
        readyGuard.Accept(readyRequest);
        Reject(()=>readyGuard.SignPreparedBeforeReadyFromStore(readyRequest,null,prep.Nonce,
            absentMel,device,prep.ClientHash,H('1'),H('2'),H('3'),H('4'),H('5'),H('6')),
            "OWNER_CONSENT_READY_MISSING_STORE_REFUSED");
        Check(!Directory.Exists(absentMel),"OWNER_CONSENT_READY_NO_STORE_CREATION");
        Reject(()=>readyGuard.SignPreparedBeforeReadyFromStore(readyRequest,null,prep.Nonce,
            mel,device,prep.ClientHash,H('1'),H('2'),H('3'),H('4'),H('5'),H('6')),
            "OWNER_CONSENT_READY_FAILED_ATTEMPT_NOT_REUSED");
        Reject(()=>readyGuard.BindBeforeAttestation(BeforeFixture(readyRequest,readyTime)),
            "OWNER_CONSENT_READY_FAILURE_NO_RAW_FALLBACK");

        // A wrong signed revision must not consume an otherwise valid approval.
        string revisionError=null;
        try {
            using(var unexpected=ViaLocalImmediateConsentStore.AcquireExactCurrent(mel,device,target,prep,context,2)) {}
        } catch(InvalidOperationException ex) { revisionError=ex.Message; }
        Check(revisionError=="LOCAL_CONSENT_REVISION_CHANGED","OWNER_CONSENT_EXACT_REVISION_REFUSED");
        long stillCurrentRevision;
        var stillCurrent=ViaLocalImmediateConsentStore.ReadCurrent(mel,device,H('a'),pair[0],pair[1],1,
            H('e'),H('f'),H('3'),DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(),out stillCurrentRevision);
        Check(stillCurrent!=null&&stillCurrentRevision==1,"OWNER_CONSENT_WRONG_REVISION_NOT_CONSUMED");
        Reject(()=>ViaLocalImmediateConsentStore.AcquireExactCurrent(mel,device,target,prep,context,0),
            "OWNER_CONSENT_ZERO_EXPECTED_REVISION_REFUSED");
        object lease=ViaLocalImmediateConsentStore.AcquireExactCurrent(mel,device,target,prep,context,1);
        Check(lease is IDisposable,"OWNER_CONSENT_TYPED_ADMISSION_LEASE");
        var typedLease=(ViaLocalImmediateConsentStore.ConsentLease)lease;
        typedLease.RequireHeld();
        Check(true,"OWNER_CONSENT_LEASE_HELD_ON_ORIGINAL_THREAD");
        Exception wrongUse=null;
        var misuseThread=new Thread(()=>{try{typedLease.RequireHeld();}catch(Exception ex){wrongUse=ex;}});
        misuseThread.Start();misuseThread.Join();
        Check(wrongUse is InvalidOperationException&&wrongUse.Message=="LOCAL_CONSENT_LEASE_WRONG_THREAD",
            "OWNER_CONSENT_LEASE_REJECTS_CROSS_THREAD_USE");
        long revision=(long)lease.GetType().GetField("CurrentRevision",BindingFlags.Instance|BindingFlags.NonPublic).GetValue(lease);
        Check(revision==1,"OWNER_CONSENT_CURRENT_REVISION");
        Exception crossThread=null;
        var wrongThread=new System.Threading.Thread(()=>{try{((IDisposable)lease).Dispose();}catch(Exception ex){crossThread=ex;}});
        wrongThread.Start();wrongThread.Join();
        Check(crossThread is InvalidOperationException&&crossThread.Message=="LOCAL_CONSENT_LEASE_WRONG_THREAD",
            "OWNER_CONSENT_LEASE_REJECTS_CROSS_THREAD_RELEASE");
        ((IDisposable)lease).Dispose();
        string releasedError=null;
        try { typedLease.RequireHeld(); } catch(InvalidOperationException ex) { releasedError=ex.Message; }
        Check(releasedError=="LOCAL_CONSENT_LEASE_RELEASED","OWNER_CONSENT_LEASE_REJECTS_USE_AFTER_RELEASE");
        Reject(()=>InvokePrivate(st,null,"AcquireCurrent",new object[]{mel,device,target,prep,context}),
            "OWNER_CONSENT_SINGLE_CONSUMPTION");
        object[] queryArgs={mel,device,H('a'),pair[0],pair[1],1,H('e'),H('f'),H('3'),now,0L};
        object current=InvokePrivate(st,null,"ReadCurrent",queryArgs);
        Check(current==null,"OWNER_CONSENT_CONSUMED_NOT_CURRENT");

        // A valid synthetic approval expires while the owner remains on the
        // engine thread. Admission must reject it without appending CONSUME.
        string expiredMel=Path.Combine(root,"consent-expired-mel");Directory.CreateDirectory(expiredMel);
        object expiredStore=InvokePrivate(st,null,"OpenInternal",new object[]{expiredMel,device,true});
        string expiredOwner=PrivateString(expiredStore,"ownerHash"),expiredDevice=PrivateString(expiredStore,"deviceHash");
        long expiredNow=DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        long expiredApproved=expiredNow-20,expiredUntil=expiredNow+1800,expiredObserved=expiredNow-10,expiredValidUntil=expiredNow+1200;
        var expiredTarget=new ViaLocalOnDemandActivation.Target{Window=12347,PID=62,Thread=63,Session=1,
            CreationFiletime=134000000000000020L,Process="notepad",ImageHash=H('1'),TitleHash=H('2')};
        string[] expiredPair=ViaLocalOnDemandActivation.Intent(expiredTarget,H('e'));
        var expiredConsent=new ViaLocalOnDemandActivation.Consent{ApprovalId=H('6'),OwnerHash=expiredOwner,
            DeviceHash=expiredDevice,ActionId=H('e'),PayloadHash=expiredPair[0],TargetHash=expiredPair[1],
            Attempt=1,Approved=expiredApproved,Expires=expiredUntil,Revision=1,ClientHash=H('e'),
            NativeHash=H('f'),EngineHash=H('3')};
        var expiredPreparation=new ViaLocalOnDemandActivation.Preparation{ActionId=H('e'),Attempt=1,
            Nonce=new string('e',32),Observed=expiredObserved,ValidUntil=expiredValidUntil,ClientHash=H('e'),
            NativeHash=H('f'),EngineHash=H('3'),ForegroundWindow=8890,ForegroundPID=64,
            ForegroundThread=65,ForegroundCreation=134000000000000021L};
        expiredPreparation.GrantEvidence=ViaLocalOnDemandActivation.ConsentEvidence(expiredTarget,
            expiredPreparation,expiredConsent,expiredOwner,expiredDevice,1,expiredNow)[1];
        string expiredContext=ViaLocalOnDemandActivation.Build(expiredTarget,expiredPreparation).ContextHash;
        object expiredApproval=InvokePrivate(st,null,"NewEvent",new object[]{"APPROVE",H('6'),expiredOwner,
            expiredDevice,H('e'),1,expiredPair[0],expiredPair[1],H('e'),H('f'),H('3'),expiredApproved,
            expiredUntil,expiredApproved,1L});
        InvokePrivate(st,expiredStore,"AppendRecordBeforeDeadline",new object[]{expiredApproval,expiredUntil,
            (Action)(()=>ViaLocalImmediateConsentStore.RequireUnchangedAttendedTarget(H('e'),expiredPair,()=>expiredTarget))});
        ((IDisposable)expiredStore).Dispose();
        string expiredRoot=Path.Combine(expiredMel,"via-local-action-consent-v2");
        string expiredBefore=Snapshot(expiredRoot);
        System.Threading.Thread.Sleep((int)Math.Max(0,expiredUntil-DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()+100));
        long expiredReadRevision;
        Check(ViaLocalImmediateConsentStore.ReadCurrent(expiredMel,device,H('e'),expiredPair[0],expiredPair[1],1,
            H('e'),H('f'),H('3'),now,out expiredReadRevision)==null,
            "OWNER_CONSENT_READY_STALE_CLOCK_CANNOT_REVIVE_EXPIRED_APPROVAL");
        Check(expiredBefore==Snapshot(expiredRoot),"OWNER_CONSENT_READY_EXPIRED_READ_NO_WRITE");
        Reject(()=>InvokePrivate(st,null,"AcquireCurrent",new object[]{expiredMel,device,expiredTarget,
            expiredPreparation,expiredContext}),"OWNER_CONSENT_EXPIRED_NO_ADMISSION");
        Check(expiredBefore==Snapshot(expiredRoot),"OWNER_CONSENT_EXPIRED_NO_CONSUME_WRITE");
        // A stale admission timestamp is valid in the record schema, but
        // the production append must recheck the actual deadline after IO.
        object staleStore=InvokePrivate(st,null,"OpenInternal",new object[]{expiredMel,device,false});
        try {
            object staleConsume=InvokePrivate(st,null,"NewEvent",new object[]{"CONSUME",H('6'),expiredOwner,
                expiredDevice,H('e'),1,expiredPair[0],expiredPair[1],H('e'),H('f'),H('3'),expiredApproved,
                expiredUntil,expiredObserved,1L});
            Reject(()=>InvokePrivate(st,staleStore,"AppendRecordBeforeDeadline",
                new object[]{staleConsume,expiredValidUntil,null}),"OWNER_CONSENT_APPEND_EXPIRED_REJECTED");
            Check(expiredBefore==Snapshot(expiredRoot),"OWNER_CONSENT_APPEND_EXPIRED_NO_WRITE");
        } finally { ((IDisposable)staleStore).Dispose(); }


        string revokeMel=Path.Combine(root,"consent-revoke-mel");Directory.CreateDirectory(revokeMel);
        object revokeStore=InvokePrivate(st,null,"OpenInternal",new object[]{revokeMel,device,true});
        string revokeOwner=PrivateString(revokeStore,"ownerHash"),revokeDevice=PrivateString(revokeStore,"deviceHash");
        var target2=new ViaLocalOnDemandActivation.Target{Window=12346,PID=52,Thread=53,Session=1,
            CreationFiletime=134000000000000010L,Process="notepad",ImageHash=H('1'),TitleHash=H('2')};
        string[] pair2=ViaLocalOnDemandActivation.Intent(target2,H('c'));
        long approved2=now-200,expires2=now+20000;
        var consent2=new ViaLocalOnDemandActivation.Consent{ApprovalId=H('5'),OwnerHash=revokeOwner,
            DeviceHash=revokeDevice,ActionId=H('c'),PayloadHash=pair2[0],TargetHash=pair2[1],Attempt=1,
            Approved=approved2,Expires=expires2,Revision=1,ClientHash=H('e'),NativeHash=H('f'),EngineHash=H('3')};
        var prep2=new ViaLocalOnDemandActivation.Preparation{ActionId=H('c'),Attempt=1,Nonce=new string('d',32),
            Observed=now-50,ValidUntil=now+3000,ClientHash=H('e'),NativeHash=H('f'),EngineHash=H('3'),
            ForegroundWindow=8889,ForegroundPID=54,ForegroundThread=55,ForegroundCreation=134000000000000011L};
        prep2.GrantEvidence=ViaLocalOnDemandActivation.ConsentEvidence(target2,prep2,consent2,revokeOwner,revokeDevice,1,now)[1];
        string context2=ViaLocalOnDemandActivation.Build(target2,prep2).ContextHash;
        object approval2=InvokePrivate(st,null,"NewEvent",new object[]{"APPROVE",H('5'),revokeOwner,revokeDevice,
            H('c'),1,pair2[0],pair2[1],H('e'),H('f'),H('3'),approved2,expires2,approved2,1L});
        InvokePrivate(st,revokeStore,"AppendRecordBeforeDeadline",new object[]{approval2,expires2,
            (Action)(()=>ViaLocalImmediateConsentStore.RequireUnchangedAttendedTarget(H('c'),pair2,()=>target2))});
        object revoked=InvokePrivate(st,null,"NewEvent",new object[]{"REVOKE",H('5'),revokeOwner,revokeDevice,
            H('c'),1,pair2[0],pair2[1],H('e'),H('f'),H('3'),approved2,expires2,now,2L});
        InvokePrivate(st,revokeStore,"AppendRecord",new object[]{revoked});
        ((IDisposable)revokeStore).Dispose();
        object afterRevoke=InvokePrivate(st,null,"OpenInternal",new object[]{revokeMel,device,false});
        Reject(()=>InvokePrivate(st,afterRevoke,"AcquireCurrentConsent",new object[]{revokeMel,device,target2,prep2,context2}),
            "OWNER_CONSENT_REVOKED_NO_ADMISSION");
        ((IDisposable)afterRevoke).Dispose();
        object current2=InvokePrivate(st,null,"ReadCurrent",new object[]{revokeMel,device,H('c'),pair2[0],pair2[1],
            1,H('e'),H('f'),H('3'),now,0L});
        Check(current2==null,"OWNER_CONSENT_REVOKED_NOT_CURRENT");
        string corruptMel=Path.Combine(root,"consent-corrupt-mel");Directory.CreateDirectory(corruptMel);
        object corruptStore=InvokePrivate(st,null,"OpenInternal",new object[]{corruptMel,device,true});
        ((IDisposable)corruptStore).Dispose();
        string corruptHead=Path.Combine(corruptMel,"via-local-action-consent-v2","head.bin");
        File.WriteAllBytes(corruptHead,new byte[]{1,2,3,4});
        Reject(()=>InvokePrivate(st,null,"ReadCurrent",new object[]{corruptMel,device,H('a'),pair[0],pair[1],
            1,H('e'),H('f'),H('3'),now,0L}),"OWNER_CONSENT_CORRUPT_HEAD_FAILS_CLOSED");
        Console.WriteLine("PASS OWNER_CONSENT_REVOKE_AND_CORRUPTION_FAIL_CLOSED");
        Console.WriteLine("PASS OWNER_CONSENT_DURABLE_REOPEN_AND_SINGLE_USE");
    }
    static void RunPreparationRequestCodec()
    {
        string proto=ViaLocalImmediatePreparationRequestV2.Protocol;
        string wire=String.Join("|",new[]{proto,H('1'),H('2'),H('3'),H('4'),H('5'),H('6'),H('7'),H('8'),H('9'),"71","1","134000000000000030","9"})+"\n";
        Func<string,ViaLocalImmediatePreparationRequestV2> parse=w=>ViaLocalImmediatePreparationRequestV2.ParseFrame(Encoding.ASCII.GetBytes(w));
        var request=parse(wire);
        Check(request.Challenge==H('1')&&request.PID==71&&request.Session==1&&request.Creation==134000000000000030L&&request.LastRevision==9,"PREP_REQUEST_GO_VECTOR");
        request.RequireAuthenticatedPeer(71,1,134000000000000030L,H('7'),H('8'),H('9'));
        request.RequireIntent(H('2'),H('3'),H('4'),H('5'),H('6'),9);
        Check(true,"PREP_REQUEST_EXACT_BINDING");
        string[] invalid={wire.Replace(proto,ViaLocalImmediatePreparationV2.Protocol),wire.Replace(H('1'),H('0')),wire.Replace(H('1'),H('A')),
            wire.Replace("|71|","|071|"),wire.Replace("|1|134","|0|134"),wire.Replace("|71|","|4294967296|"),
            wire.Replace("|9\n","|-1\n"),wire.TrimEnd((char)10)+new string(new[]{(char)13,(char)10}),wire.TrimEnd('\n')+"|x\n",wire+wire,
            wire.TrimEnd('\n'),wire.Replace(H('9'),H('8')),wire.Replace(H('1'),H('1')+"\0")};
        for(int i=0;i<invalid.Length;i++){string bad=invalid[i];Reject(()=>parse(bad),"PREP_REQUEST_INVALID_"+i);}
        Reject(()=>request.RequireAuthenticatedPeer(72,1,134000000000000030L,H('7'),H('8'),H('9')),"PREP_REQUEST_WRONG_PID");
        Reject(()=>request.RequireAuthenticatedPeer(71,2,134000000000000030L,H('7'),H('8'),H('9')),"PREP_REQUEST_WRONG_SESSION");
        Reject(()=>request.RequireAuthenticatedPeer(71,1,134000000000000031L,H('7'),H('8'),H('9')),"PREP_REQUEST_WRONG_CREATION");
        Reject(()=>request.RequireAuthenticatedPeer(71,1,134000000000000030L,H('a'),H('8'),H('9')),"PREP_REQUEST_WRONG_CLIENT");
        Reject(()=>request.RequireAuthenticatedPeer(71,1,134000000000000030L,H('7'),H('a'),H('9')),"PREP_REQUEST_WRONG_NATIVE");
        Reject(()=>request.RequireAuthenticatedPeer(71,1,134000000000000030L,H('7'),H('8'),H('a')),"PREP_REQUEST_WRONG_ENGINE");
        Reject(()=>request.RequireIntent(H('2'),H('3'),H('a'),H('5'),H('6'),9),"PREP_REQUEST_WRONG_TARGET");
        Reject(()=>request.RequireIntent(H('2'),H('3'),H('4'),H('a'),H('6'),9),"PREP_REQUEST_WRONG_OWNER");
        Reject(()=>request.RequireIntent(H('2'),H('3'),H('4'),H('5'),H('a'),9),"PREP_REQUEST_WRONG_DEVICE");
        Reject(()=>request.RequireIntent(H('2'),H('3'),H('4'),H('5'),H('6'),8),"PREP_REQUEST_WRONG_REVISION");
        Check(parse(wire.Replace("|9\n","|0\n")).LastRevision==0,"PREP_REQUEST_ZERO_BASELINE");
    }
    public static int Main()
    {
        string root=Path.Combine(Path.GetTempPath(),"VIA-journal-fixture-"+Guid.NewGuid().ToString("N"));
        try {
            Directory.CreateDirectory(root);
            RunPreparationRequestCodec();
            RunImmediateActionSequenceGuard();
            RunImmediateActionReceiptEncoder();
            RunImmediateActionAttestationV2();
            RunImmediateV2(root);
            RunImmediateConsentStore(root);
            string lane=Path.Combine(root,"existing.lane-lock");
            string evidenceDir=Path.Combine(root,"evidence");
            Directory.CreateDirectory(evidenceDir);
            var journal=new ViaLocalActionJournal(evidenceDir,lane,H('4'));
            var intent=Binding('b',1,1);
            byte[] evidence=Encoding.ASCII.GetBytes("synthetic native receipt + exact ACK");
            Reject(()=>journal.ReadTerminal(Query('b',1),H('1'),H('2')),"ABSENT_IS_UNCERTAIN");
            Reject(()=>journal.RecordAdmission(null,intent),"NO_LANE_NO_WRITE");
            using(var wrong=OpenLane(Path.Combine(root,"wrong.lane-lock")))
                Reject(()=>journal.RecordAdmission(wrong,intent),"WRONG_LANE");
            Check(Directory.GetFiles(evidenceDir).Length==0,"NO_SIDE_EFFECTS_ON_REJECTION");
            using(var held=OpenLane(lane)) {
                Reject(()=>journal.RecordAdmission(held,intent),"UNPROVISIONED_STORE_REFUSES_ADMISSION");
                Check(Directory.GetFiles(evidenceDir).Length==0,"NO_IMPLICIT_PROVISIONING");
                journal.ProvisionRevisionLedger(held);
                Check(journal.NextRevision(held)==1,"GENESIS_NEXT_ONE");
                string genesis=Snapshot(evidenceDir);
                Reject(()=>journal.ProvisionRevisionLedger(held),"NO_LEDGER_RESET");
                Reject(()=>journal.RecordAdmission(held,Binding('a',1,2)),"NO_REVISION_GAP");
                Check(genesis==Snapshot(evidenceDir),"PROVISIONED_STORE_UNCHANGED_ON_REJECTION");
                journal.RecordAdmission(held,intent);
                Check(journal.NextRevision(held)==2,"GLOBAL_NEXT_AFTER_ADMISSION");
                string before=Snapshot(evidenceDir);
                Reject(()=>journal.RecordAdmission(held,Binding('a',1,1)),"GLOBAL_REVISION_REUSE_REJECTED");
                Reject(()=>journal.RecordAdmission(held,intent),"NO_ADMISSION_OVERWRITE");
                Check(before==Snapshot(evidenceDir),"DUPLICATE_PRESERVES_INTENT");
                Reject(()=>journal.RecordAdmission(held,Binding('a',1,8,'f')),"NATIVE_NONCE_REUSED_BY_OTHER_ACTION");
                Reject(()=>journal.RecordAdmission(held,Binding('b',2,8,'f')),"NATIVE_NONCE_REUSED_BY_OTHER_ATTEMPT");
                Check(before==Snapshot(evidenceDir),"REUSED_NONCE_PRESERVES_ALL_RECORDS");
                Reject(()=>journal.ReadTerminal(Query('b',1),H('1'),H('2')),"INTENT_ALONE_NOT_TERMINAL");
                Reject(()=>journal.RecordTerminal(held,intent,1,evidence),"REVISION_NOT_INCREASING");
                Reject(()=>journal.RecordTerminal(held,Binding('b',1,2),3,evidence),"ALTERED_INTENT_REJECTED");
                Reject(()=>journal.RecordTerminal(held,intent,2,new byte[0]),"EMPTY_EVIDENCE");
                Reject(()=>journal.RecordTerminal(held,intent,2,new byte[65537]),"OVERSIZE_EVIDENCE");
                Check(before==Snapshot(evidenceDir),"REJECTED_TERMINALS_PRESERVE_INTENT");
                Reject(()=>journal.RecordTerminal(held,intent,3,evidence),"TERMINAL_REVISION_GAP_REJECTED");
                journal.RecordTerminal(held,intent,2,evidence);
                Check(journal.NextRevision(held)==3,"GLOBAL_NEXT_AFTER_TERMINAL");
                string committed=Snapshot(evidenceDir);
                Reject(()=>journal.RecordTerminal(held,intent,9,evidence),"NO_TERMINAL_OVERWRITE");
                Check(committed==Snapshot(evidenceDir),"DUPLICATE_PRESERVES_TERMINAL");
            }
            // Re-open store without acquiring a new lane: lookup is read-only.
            journal=new ViaLocalActionJournal(evidenceDir,lane,H('4'));
            string saved=Snapshot(evidenceDir);
            var result=journal.ReadTerminal(Query('b',1),H('1'),H('2'));
            Check(result.Revision==2&&result.Intent.NativeRequestId==new string('f',32)&&
                Convert.ToBase64String(result.CopyEvidence())==Convert.ToBase64String(evidence),"DURABLE_READBACK_AFTER_REOPEN");
            byte[] copy=result.CopyEvidence();copy[0]=0;
            Check(result.CopyEvidence()[0]==evidence[0],"EVIDENCE_COPY_IMMUTABLE");
            Reject(()=>journal.ReadTerminal(Query('b',1,H('3')),H('1'),H('2')),"PAYLOAD_MISMATCH");
            Reject(()=>journal.ReadTerminal(Query('b',1),H('3'),H('2')),"OLD_NATIVE_PIN_NOT_RELABELLED");
            Reject(()=>journal.ReadTerminal(Query('b',1),H('1'),H('3')),"OLD_ENGINE_PIN_NOT_RELABELLED");
            Reject(()=>journal.ReadTerminal(Query('b',2),H('1'),H('2')),"OTHER_ATTEMPT_ABSENT");
            Check(saved==Snapshot(evidenceDir),"LOOKUP_IS_READ_ONLY");
            Reject(()=>new ViaLocalActionJournal(evidenceDir,lane,"bad"),"INVALID_STORE_ID");
            var wrongStore=new ViaLocalActionJournal(evidenceDir,lane,H('5'));
            Reject(()=>wrongStore.ReadTerminal(Query('b',1),H('1'),H('2')),"WRONG_STORE_ID_REJECTED");
            string otherDir=Path.Combine(root,"other-evidence");
            Directory.CreateDirectory(otherDir);
            foreach(string record in Directory.GetFiles(evidenceDir))
                File.Copy(record,Path.Combine(otherDir,Path.GetFileName(record)));
            var copiedStore=new ViaLocalActionJournal(otherDir,lane,H('4'));
            Reject(()=>copiedStore.ReadTerminal(Query('b',1),H('1'),H('2')),"CROSS_DIRECTORY_COPY_REJECTED");
            var wrongLane=new ViaLocalActionJournal(evidenceDir,Path.Combine(root,"wrong.lane-lock"),H('4'));
            Reject(()=>wrongLane.ReadTerminal(Query('b',1),H('1'),H('2')),"CROSS_LANE_COPY_REJECTED");
            string originalIntent=Path.Combine(evidenceDir,H('b')+".1.intent.bin");
            string originalTerminal=Path.Combine(evidenceDir,H('b')+".1.terminal.bin");
            byte[] plain=File.ReadAllBytes(originalIntent);
            Check(Encoding.ASCII.GetString(plain).IndexOf(H('b'),StringComparison.Ordinal)<0,"INTENT_NOT_PLAINTEXT");
            string corruptIntent=Path.Combine(evidenceDir,H('9')+".1.intent.bin");
            File.WriteAllBytes(corruptIntent,new byte[]{1,2,3});
            using(var held=OpenLane(lane)) {
                Reject(()=>journal.RecordAdmission(held,Binding('9',1,9)),"PARTIAL_INTENT_BLOCKS_REUSE");
                Reject(()=>journal.RecordTerminal(held,Binding('9',1,9),10,evidence),"PARTIAL_INTENT_NOT_TERMINAL");
            }
            string substituted=Path.Combine(evidenceDir,H('8')+".1.intent.bin");
            File.Copy(originalIntent,substituted);
            using(var held=OpenLane(lane))
                Reject(()=>journal.RecordTerminal(held,Binding('8',1,11),12,evidence),"DPAPI_PATH_BINDING");
            // Another action cannot borrow an existing terminal file.
            using(var held=OpenLane(lane))journal.RecordAdmission(held,Binding('7',1,3));
            File.Copy(originalTerminal,Path.Combine(evidenceDir,H('7')+".1.terminal.bin"));
            Reject(()=>journal.ReadTerminal(Query('7',1),H('1'),H('2')),"SUBSTITUTED_TERMINAL_REJECTED");
            string partialNonce=Path.Combine(evidenceDir,"nonce-"+new string('6',32)+".bin");
            File.WriteAllBytes(partialNonce,new byte[]{7,8,9});
            using(var held=OpenLane(lane)) {
                string before=Snapshot(evidenceDir);
                Reject(()=>journal.RecordAdmission(held,Binding('6',1,14)),"PARTIAL_NONCE_BLOCKS_REUSE");
                Reject(()=>journal.RecordAdmission(held,Binding('5',1,14,'6')),"PARTIAL_NONCE_BLOCKS_ALTERNATE_BINDING");
                Check(before==Snapshot(evidenceDir),"PARTIAL_NONCE_PRESERVED");
                journal.RecordAdmission(held,Binding('3',1,4));
                // Fault injection in the isolated fixture only: damage the
                // inverse record before terminalization; never repair it.
                string nonce=Path.Combine(evidenceDir,"nonce-"+new string('3',32)+".bin");
                File.WriteAllBytes(nonce,new byte[]{1,2,3});
                Reject(()=>journal.RecordTerminal(held,Binding('3',1,4),5,evidence),"CORRUPT_NONCE_BLOCKS_TERMINAL");
            }
            string history=Snapshot(evidenceDir);
            Check(journal.ReadTerminal(Query('b',1),H('1'),H('2')).Revision==2,"HISTORICAL_REVISION_UNCHANGED");
            Check(history==Snapshot(evidenceDir),"HISTORICAL_LOOKUP_DOES_NOT_ADVANCE_LEDGER");
            using(var held=OpenLane(lane)) {
                Check(journal.NextRevision(held)==5,"GLOBAL_NEXT_PERSISTS_AFTER_REOPEN");
                Reject(()=>journal.RecordAdmission(held,Binding('a',1,3)),"OLD_GLOBAL_REVISION_REJECTED");
                Check(history==Snapshot(evidenceDir),"OLD_REVISION_NO_WRITE");
            }
            // Independent fixture for a crash after a claim but before index
            // commit. A partial record is deliberately left in place.
            string crashDir=Path.Combine(root,"crash-evidence");
            Directory.CreateDirectory(crashDir);
            var crash=new ViaLocalActionJournal(crashDir,lane,H('5'));
            using(var held=OpenLane(lane)) {
                crash.ProvisionRevisionLedger(held);
                string orphan=Path.Combine(crashDir,"revision-"+1L.ToString("D20")+".bin");
                File.WriteAllBytes(orphan,new byte[]{1,2,3});
                string before=Snapshot(crashDir);
                Reject(()=>crash.NextRevision(held),"ORPHAN_CLAIM_BLOCKS_ALLOCATION");
                Reject(()=>crash.RecordAdmission(held,Binding('a',1,1)),"ORPHAN_CLAIM_BLOCKS_ADMISSION");
                Reject(()=>crash.ProvisionRevisionLedger(held),"ORPHAN_CLAIM_BLOCKS_RESET");
                Check(before==Snapshot(crashDir),"ORPHAN_CLAIM_PRESERVED");
            }
            // Interrupt after the real reservation, before the first nonce or
            // intent record. Reopening must preserve the claim and block even
            // an unrelated action, not silently recycle its revision.
            string reservedDir=Path.Combine(root,"reserved-admission");
            Directory.CreateDirectory(reservedDir);
            var reserved=new ViaLocalActionJournal(reservedDir,lane,H('7'));
            var pending=Binding('a',1,1);
            using(var held=OpenLane(lane)) {
                reserved.ProvisionRevisionLedger(held);
                InvokePhase(reserved,"ReserveRevision",held,1,"admission",pending.Encode());
                Check(!File.Exists(Path.Combine(reservedDir,H('a')+".1.intent.bin"))&&
                    !File.Exists(Path.Combine(reservedDir,"nonce-"+pending.NativeRequestId+".bin")),
                    "CLAIM_PRECEDES_ADMISSION_RECORDS");
            }
            reserved=new ViaLocalActionJournal(reservedDir,lane,H('7'));
            using(var held=OpenLane(lane)) {
                string before=Snapshot(reservedDir);
                Reject(()=>reserved.NextRevision(held),"RESERVED_ADMISSION_BLOCKS_NEXT_AFTER_REOPEN");
                Reject(()=>reserved.RecordAdmission(held,Binding('d',1,1)),"RESERVED_ADMISSION_BLOCKS_OTHER_ACTION");
                Reject(()=>reserved.RecordAdmission(held,pending),"RESERVED_ADMISSION_BLOCKS_SAME_ACTION");
                Reject(()=>reserved.ReadTerminal(Query('a',1),H('1'),H('2')),"RESERVED_ADMISSION_NOT_TERMINAL");
                Reject(()=>InvokePhase(reserved,"CommitRevision",held,1,"admission",Binding('d',1,1).Encode()),
                    "RESERVATION_REJECTS_DIFFERENT_RECORD");
                Check(before==Snapshot(reservedDir),"RESERVED_ADMISSION_PRESERVED");
            }

            // Interrupt at the terminal reservation boundary. A real admitted
            // action exists but the terminal is absent: no new revision and
            // no terminal proof may be derived from this incomplete state.
            string reservedTerminalDir=Path.Combine(root,"reserved-terminal");
            Directory.CreateDirectory(reservedTerminalDir);
            var reservedTerminal=new ViaLocalActionJournal(reservedTerminalDir,lane,H('8'));
            var admitted=Binding('a',1,1);
            using(var held=OpenLane(lane)) {
                reservedTerminal.ProvisionRevisionLedger(held);
                reservedTerminal.RecordAdmission(held,admitted);
                byte[] candidate=Encoding.ASCII.GetBytes("synthetic reserved terminal record");
                InvokePhase(reservedTerminal,"ReserveRevision",held,2,"terminal",candidate);
                Check(!File.Exists(Path.Combine(reservedTerminalDir,H('a')+".1.terminal.bin")),
                    "CLAIM_PRECEDES_TERMINAL_RECORD");
            }
            reservedTerminal=new ViaLocalActionJournal(reservedTerminalDir,lane,H('8'));
            using(var held=OpenLane(lane)) {
                string before=Snapshot(reservedTerminalDir);
                Reject(()=>reservedTerminal.NextRevision(held),"RESERVED_TERMINAL_BLOCKS_NEXT_AFTER_REOPEN");
                Reject(()=>reservedTerminal.RecordAdmission(held,Binding('d',1,2)),"RESERVED_TERMINAL_BLOCKS_OTHER_ACTION");
                Reject(()=>reservedTerminal.RecordTerminal(held,admitted,2,evidence),"RESERVED_TERMINAL_BLOCKS_REWRITE");
                Reject(()=>reservedTerminal.ReadTerminal(Query('a',1),H('1'),H('2')),"RESERVED_TERMINAL_NOT_PROOF");
                Check(before==Snapshot(reservedTerminalDir),"RESERVED_TERMINAL_PRESERVED");
            }

            string tornDir=Path.Combine(root,"torn-evidence");
            Directory.CreateDirectory(tornDir);
            var torn=new ViaLocalActionJournal(tornDir,lane,H('6'));
            using(var held=OpenLane(lane)) {
                torn.ProvisionRevisionLedger(held);
                using(var stream=new FileStream(Path.Combine(tornDir,"revision-index.bin"),FileMode.Append))
                { stream.WriteByte(49);stream.Flush(true); }
                string before=Snapshot(tornDir);
                Reject(()=>torn.NextRevision(held),"TORN_INDEX_REFUSES_ALLOCATION");
                Reject(()=>torn.RecordAdmission(held,Binding('a',1,1)),"TORN_INDEX_REFUSES_ADMISSION");
                Check(before==Snapshot(tornDir),"TORN_INDEX_PRESERVED");
            }
            // The producer adapter binds admission and completion to the exact
            // original engine handle/thread and selects revisions internally.
            string unprovisionedDir=Path.Combine(root,"producer-unprovisioned");
            Directory.CreateDirectory(unprovisionedDir);
            // A read-only original lane must be rejected before creating any
            // DPAPI identity directory or durable producer ledger.
            string readonlyLane=Path.Combine(root,"producer-readonly.lane-lock");
            File.WriteAllBytes(readonlyLane,new byte[]{0});
            string readonlyStore=Path.Combine(root,"producer-readonly-store");
            using(var readOnly=new FileStream(readonlyLane,FileMode.Open,FileAccess.Read,FileShare.None)) {
                Reject(()=>ProvisionProducerStoreFixture(readonlyStore,readonlyLane,"fixture-readonly-device",H('1'),H('2'),'9',readOnly),
                    "PRODUCER_READONLY_LANE_REFUSED_BEFORE_CREATE");
                Check(!Directory.Exists(readonlyStore)&&!File.Exists(readonlyStore),
                    "PRODUCER_READONLY_LANE_NO_STORE_MUTATION");
            }
            string producerDir=Path.Combine(root,"producer-evidence");
            const string producerDevice="fixture-producer-device";
            ViaLocalActionJournal producerJournal=null;
            using(var held=OpenLane(lane)) {
                string unprovisionedBefore=Snapshot(unprovisionedDir);
                Reject(()=>OpenProducerStoreFixture(unprovisionedDir,lane,producerDevice,H('1'),H('2'),held),
                    "PRODUCER_REQUIRES_OWNER_PROVISIONING");
                Check(unprovisionedBefore==Snapshot(unprovisionedDir),"PRODUCER_UNPROVISIONED_NO_IMPLICIT_WRITE");
                producerJournal=ProvisionProducerStoreFixture(producerDir,lane,producerDevice,H('1'),H('2'),'9',held);
                string identityPath=Path.Combine(producerDir,"producer-store-identity.bin");
                Check(File.Exists(identityPath),"PRODUCER_IDENTITY_DURABLE");
                string identityCipher=Encoding.ASCII.GetString(File.ReadAllBytes(identityPath));
                Check(identityCipher.IndexOf(H('9'),StringComparison.Ordinal)<0&&
                    identityCipher.IndexOf(producerDevice,StringComparison.Ordinal)<0,"PRODUCER_IDENTITY_DPAPI_CIPHERTEXT");
                Reject(()=>ProvisionProducerStoreFixture(producerDir,lane,producerDevice,H('1'),H('2'),'9',held),
                    "PRODUCER_IDENTITY_CREATE_ONLY");
                Check(File.Exists(identityPath),"PRODUCER_IDENTITY_NOT_REPLACED");
                // A fixture-only extra principal must be rejected on open,
                // without rewriting the protected identity or its ledger.
                var originalAcl=File.GetAccessControl(identityPath,AccessControlSections.Access);
                var alteredAcl=File.GetAccessControl(identityPath,AccessControlSections.Access);
                alteredAcl.AddAccessRule(new FileSystemAccessRule(
                    new SecurityIdentifier(WellKnownSidType.WorldSid,null),
                    FileSystemRights.Read,AccessControlType.Allow));
                string aclBefore=Snapshot(producerDir);
                try {
                    File.SetAccessControl(identityPath,alteredAcl);
                    Reject(()=>OpenProducerStoreFixture(producerDir,lane,producerDevice,H('1'),H('2'),held),
                        "PRODUCER_IDENTITY_EXTRA_ACL_PRINCIPAL_REFUSED");
                    Check(aclBefore==Snapshot(producerDir),"PRODUCER_IDENTITY_ACL_REFUSAL_NO_WRITE");
                } finally {
                    // Mark Access modified explicitly: a freshly read FileSecurity
                    // object otherwise need not persist its unchanged sections.
                    originalAcl.SetSecurityDescriptorBinaryForm(originalAcl.GetSecurityDescriptorBinaryForm(),
                        AccessControlSections.Access);
                    File.SetAccessControl(identityPath,originalAcl);
                }
                Check(OpenProducerStoreFixture(producerDir,lane,producerDevice,H('1'),H('2'),held).NextRevision(held)==1,
                    "PRODUCER_IDENTITY_RESTORED_FIXTURE_ACL_OPENS");
                Reject(()=>OpenProducerStoreFixture(producerDir,lane,"different-device",H('1'),H('2'),held),
                    "PRODUCER_IDENTITY_WRONG_DEVICE");
                Reject(()=>OpenProducerStoreFixture(producerDir,lane,producerDevice,H('3'),H('2'),held),
                    "PRODUCER_IDENTITY_WRONG_NATIVE_PIN");
                Reject(()=>OpenProducerStoreFixture(producerDir,lane,producerDevice,H('1'),H('3'),held),
                    "PRODUCER_IDENTITY_WRONG_ENGINE_PIN");
                string wrongLanePath=Path.Combine(root,"producer-other.lane-lock");
                using(var producerWrongLane=OpenLane(wrongLanePath))
                    Reject(()=>OpenProducerStoreFixture(producerDir,wrongLanePath,producerDevice,H('1'),H('2'),producerWrongLane),
                        "PRODUCER_IDENTITY_WRONG_LANE");
                var producer=ViaLocalActionJournal.ProducerAdmission.Begin(producerJournal,held,H('a'),1,H('c'),H('d'),H('e'),new string('a',32),H('1'),H('2'));
                Check(producer.Intent.Revision==1&&producerJournal.NextRevision(held)==2,"PRODUCER_ADMISSION_DURABLE_BEFORE_RETURN");
                string before=Snapshot(producerDir);
                Reject(()=>producerJournal.ReadTerminal(Query('a',1),H('1'),H('2')),"PRODUCER_ADMISSION_IS_NOT_TERMINAL");
                Reject(()=>ViaLocalActionJournal.ProducerAdmission.Begin(producerJournal,held,H('d'),1,H('c'),H('d'),H('e'),new string('d',32),H('1'),H('2')),"PRODUCER_PENDING_BLOCKS_SECOND_ADMISSION");
                Reject(()=>producerJournal.RecordAdmission(held,Binding('d',1,2)),"PRODUCER_RAW_ADMISSION_REFUSED");
                Reject(()=>producerJournal.RecordTerminal(held,producer.Intent,2,evidence),"PRODUCER_RAW_TERMINAL_REFUSED");
                Check(before==Snapshot(producerDir),"PRODUCER_PENDING_REJECTIONS_NO_WRITE");
                Exception crossThread=null;
                var worker=new System.Threading.Thread(()=>{try{producer.Complete(evidence);}catch(Exception ex){crossThread=ex;}});
                worker.Start();worker.Join();
                Check(crossThread is InvalidOperationException&&crossThread.Message=="LOCAL_PRODUCER_WRONG_THREAD","PRODUCER_WRONG_THREAD_REJECTED");
                Check(before==Snapshot(producerDir),"PRODUCER_WRONG_THREAD_NO_WRITE");
                Check(producer.Complete(evidence)==2,"PRODUCER_TERMINAL_DURABLE");
                Check(producerJournal.ReadTerminal(Query('a',1),H('1'),H('2')).Revision==2,"PRODUCER_HISTORICAL_READ");
                string committed=Snapshot(producerDir);
                Reject(()=>producer.Complete(evidence),"PRODUCER_NO_DUPLICATE_TERMINAL");
                Check(committed==Snapshot(producerDir),"PRODUCER_NO_REPLAY_WRITE");
                var interrupted=ViaLocalActionJournal.ProducerAdmission.Begin(producerJournal,held,H('b'),1,H('c'),H('d'),H('e'),new string('b',32),H('1'),H('2'));
                string pendingSnapshot=Snapshot(producerDir);
                Reject(()=>interrupted.Complete(new byte[0]),"PRODUCER_INVALID_TERMINAL_REFUSED");
                Reject(()=>interrupted.Complete(evidence),"PRODUCER_NO_RETRY_AFTER_FAILED_TERMINAL");
                Check(pendingSnapshot==Snapshot(producerDir),"PRODUCER_FAILED_TERMINAL_PRESERVES_ADMISSION");
            }
            using(var held=OpenLane(lane)) {
                producerJournal=OpenProducerStoreFixture(producerDir,lane,producerDevice,H('1'),H('2'),held);
                string before=Snapshot(producerDir);
                Reject(()=>ViaLocalActionJournal.ProducerAdmission.Begin(producerJournal,held,H('c'),1,H('c'),H('d'),H('e'),new string('c',32),H('1'),H('2')),"PRODUCER_UNRESOLVED_BLOCKS_AFTER_REOPEN");
                Reject(()=>producerJournal.ProvisionProducerLedger(held),"PRODUCER_CANNOT_RESET_PENDING");
                Reject(()=>producerJournal.ReadTerminal(Query('b',1),H('1'),H('2')),"PRODUCER_PENDING_NOT_TERMINAL_AFTER_REOPEN");
                Check(before==Snapshot(producerDir),"PRODUCER_REOPEN_REJECTIONS_NO_WRITE");
            }
            string staleDir=Path.Combine(root,"producer-stale");
            ViaLocalActionJournal staleJournal;
            ViaLocalActionJournal.ProducerAdmission stale;
            using(var held=OpenLane(lane)) {
                staleJournal=ProvisionProducerStoreFixture(staleDir,lane,"fixture-stale-device",H('1'),H('2'),'a',held);
                stale=ViaLocalActionJournal.ProducerAdmission.Begin(staleJournal,held,H('c'),1,H('c'),H('d'),H('e'),new string('c',32),H('1'),H('2'));
            }
            using(var held=OpenLane(lane)) {
                string before=Snapshot(staleDir);
                Reject(()=>stale.Complete(evidence),"PRODUCER_CANNOT_REBIND_CLOSED_HANDLE");
                Check(before==Snapshot(staleDir),"PRODUCER_CLOSED_HANDLE_NO_WRITE");
                // Fault injection in fixture only: marker disappearance cannot
                // downgrade producer genesis to a raw journal.
                File.Delete(Path.Combine(staleDir,"producer-mode.bin"));
                before=Snapshot(staleDir);
                Reject(()=>staleJournal.RecordAdmission(held,Binding('d',1,2)),"PRODUCER_MISSING_MARKER_NO_RAW_DOWNGRADE");
                Reject(()=>staleJournal.RecordTerminal(held,stale.Intent,2,evidence),"PRODUCER_MISSING_MARKER_NO_RAW_TERMINAL");
                Reject(()=>ViaLocalActionJournal.ProducerAdmission.Begin(staleJournal,held,H('d'),1,H('c'),H('d'),H('e'),new string('d',32),H('1'),H('2')),"PRODUCER_MISSING_MARKER_BLOCKS");
                Check(before==Snapshot(staleDir),"PRODUCER_MISSING_MARKER_NO_WRITE");
            }
            // Corruption of the independent DPAPI identity is terminal: opening
            // never recreates it or resets the producer ledger.
            string corruptDir=Path.Combine(root,"producer-corrupt-identity");
            ViaLocalActionJournal corruptJournal;
            using(var held=OpenLane(lane))
                corruptJournal=ProvisionProducerStoreFixture(corruptDir,lane,"fixture-corrupt-device",H('1'),H('2'),'c',held);
            string corruptIdentity=Path.Combine(corruptDir,"producer-store-identity.bin");
            byte[] corruptBefore=File.ReadAllBytes(corruptIdentity);
            File.WriteAllBytes(corruptIdentity,new byte[]{1,2,3,4,5});
            byte[] corruptBytes=File.ReadAllBytes(corruptIdentity);
            using(var held=OpenLane(lane)) {
                Reject(()=>OpenProducerStoreFixture(corruptDir,lane,"fixture-corrupt-device",H('1'),H('2'),held),
                    "PRODUCER_IDENTITY_CORRUPTION_REFUSED");
                Check(Convert.ToBase64String(corruptBytes)==Convert.ToBase64String(File.ReadAllBytes(corruptIdentity)),
                    "PRODUCER_IDENTITY_CORRUPTION_NOT_REPAIRED");
            }
            Check(!Convert.ToBase64String(corruptBefore).Equals(Convert.ToBase64String(corruptBytes),StringComparison.Ordinal),
                "PRODUCER_IDENTITY_CORRUPTION_FIXTURE_APPLIED");

            string rawDir=Path.Combine(root,"raw-no-adoption");
            Directory.CreateDirectory(rawDir);
            var rawJournal=new ViaLocalActionJournal(rawDir,lane,H('b'));
            using(var held=OpenLane(lane)) {
                rawJournal.ProvisionRevisionLedger(held);
                string before=Snapshot(rawDir);
                Reject(()=>ViaLocalActionJournal.ProducerAdmission.Begin(rawJournal,held,H('a'),1,H('c'),H('d'),H('e'),new string('a',32),H('1'),H('2')),"PRODUCER_RAW_GENESIS_NO_ADOPTION");
                Reject(()=>rawJournal.ProvisionProducerLedger(held),"PRODUCER_RAW_GENESIS_NO_RESET");
                Check(before==Snapshot(rawDir),"PRODUCER_RAW_STORE_PRESERVED");
            }
            Console.WriteLine("LOCAL_ACTION_JOURNAL_CONTRACT_PASS="+checks);
            return 0;
        } catch(Exception e) { Console.Error.WriteLine(e);return 1; }
        finally { if(Directory.Exists(root))Directory.Delete(root,true); }
    }
}
