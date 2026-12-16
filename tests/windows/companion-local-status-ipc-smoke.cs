using System;
using System.IO;
using System.Linq;
using System.IO.Pipes;
using System.Text;
using System.Diagnostics;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Collections.Generic;
using System.Web.Script.Serialization;
using System.Threading;
using System.Runtime.InteropServices;

internal static class ViaLocalStatusIpcSmoke
{
    static volatile string state="READY";
    [DllImport("kernel32.dll",SetLastError=true)] static extern bool GetNamedPipeServerProcessId(Microsoft.Win32.SafeHandles.SafePipeHandle pipe,out uint id);
    [DllImport("kernel32.dll",SetLastError=true)] static extern bool ProcessIdToSessionId(uint id,out uint session);
    static void CheckServer(NamedPipeClientStream pipe)
    {
        uint pid,session;
        Check(GetNamedPipeServerProcessId(pipe.SafePipeHandle,out pid)&&pid==(uint)Process.GetCurrentProcess().Id,"OS_SERVER_PID");
        Check(ProcessIdToSessionId(pid,out session)&&session==(uint)Process.GetCurrentProcess().SessionId,"OS_SERVER_SESSION");
    }
    static void Diagnostic(string code){Console.WriteLine("IPC_DIAGNOSTIC "+code);}
    static string Hex(byte[] b){return BitConverter.ToString(b).Replace("-","").ToLowerInvariant();}
    static byte[] Unhex(string s){var b=new byte[s.Length/2];for(int i=0;i<b.Length;i++)b[i]=Convert.ToByte(s.Substring(i*2,2),16);return b;}
    static void Check(bool valid,string error){if(!valid)throw new Exception(error);}
    static string Exchange(string pipeName,string request,TokenImpersonationLevel level=TokenImpersonationLevel.Identification)
    {
        using(var pipe=new NamedPipeClientStream(".",pipeName,PipeDirection.InOut,PipeOptions.Asynchronous,level)){
            pipe.Connect(5000);CheckServer(pipe);
            byte[] data=Encoding.ASCII.GetBytes(request+"\n");
            pipe.Write(data,0,data.Length);pipe.Flush();
            using(var reader=new StreamReader(pipe,Encoding.ASCII)){
                var task=reader.ReadLineAsync();
                if(!task.Wait(9500))throw new TimeoutException("SMOKE_READ_TIMEOUT");
                if(task.Result!=null)CheckServer(pipe);
                return task.Result;
            }
        }
    }
    static string Request(char c){return "{\"challenge\":\""+new string(c,64)+"\"}";}
    static void Verify(string raw,char nonce,string expected,CngKey publicKey,string engineVersion="1.5.43")
    {
        Check(raw!=null,"NO_SIGNED_REPLY");
        var d=new JavaScriptSerializer().Deserialize<Dictionary<string,object>>(raw);
        Check(d.Count==9,"FIELD_COUNT");
        string challenge=new string(nonce,64);
        Check((string)d["protocol"]=="via.companion.local-status.v1"&&(string)d["challenge"]==challenge,"CONTRACT_OR_CHALLENGE");
        Check(Convert.ToInt32(d["pid"])==Process.GetCurrentProcess().Id&&Convert.ToInt32(d["session"])==Process.GetCurrentProcess().SessionId,"PROCESS_SESSION");
        Check((string)d["engine_version"]==engineVersion&&(string)d["mode"]=="LOCAL_ONLY"&&(string)d["state"]==expected,"STATE");
        long issued=Convert.ToInt64(d["issued_unix"]);long now=DateTimeOffset.UtcNow.ToUnixTimeSeconds();
        Check(now>=issued&&now-issued<10,"FRESHNESS");
        string canonical=String.Join("\n",new[]{"via.companion.local-status.v1",challenge,Convert.ToString(d["pid"],System.Globalization.CultureInfo.InvariantCulture),Convert.ToString(d["session"],System.Globalization.CultureInfo.InvariantCulture),engineVersion,"LOCAL_ONLY",expected,issued.ToString(System.Globalization.CultureInfo.InvariantCulture)})+"\n";
        byte[] sig=Unhex((string)d["signature"]);Check(sig.Length==64,"P1363_LENGTH");
        using(var sha=SHA256.Create())using(var verifier=new ECDsaCng(publicKey)){
            var digest=sha.ComputeHash(Encoding.ASCII.GetBytes(canonical));
            Check(verifier.VerifyHash(digest,sig),"SIGNATURE_INVALID");
            digest[0]^=1;Check(!verifier.VerifyHash(digest,sig),"ALTERED_DIGEST_ACCEPTED");
        }
    }
    static void RunGoProbe(string exe,string name,string serverHash,CngKey pub,string expected,string engineVersion="1.5.43")
    {
        byte[] key=pub.Export(CngKeyBlobFormat.EccPublicBlob);
        var x=new byte[32];var y=new byte[32];
        Buffer.BlockCopy(key,8,x,0,32);Buffer.BlockCopy(key,40,y,0,32);
        var current=Process.GetCurrentProcess();
        string arguments=String.Join(" ",new[]{name,current.Id.ToString(),current.SessionId.ToString(),serverHash,Hex(x),Hex(y),engineVersion,expected});
        using(var probe=Process.Start(new ProcessStartInfo(exe,arguments){UseShellExecute=false,CreateNoWindow=true})){
            if(!probe.WaitForExit(15000)){
                probe.Kill();probe.WaitForExit();throw new TimeoutException("GO_IPC_PROBE_TIMEOUT");
            }
            Check(probe.ExitCode==0,"GO_IPC_PROBE_FAILED:"+probe.ExitCode);
        }
    }

    // Exercise both the historical pin and the installed 1.5.49 engine version.
    // These are synthetic server/client fixtures only; they do not inspect or
    // authorize a production LITE executable or change any local permission.
    static void ExerciseVersionCompatibility(string goExe,string engineVersion)
    {
        string name="VIA.Companion.LocalStatus.test."+Guid.NewGuid().ToString("N");
        string selfHash;
        using(var sha=SHA256.Create())
        using(var file=File.OpenRead(Process.GetCurrentProcess().MainModule.FileName))
            selfHash=Hex(sha.ComputeHash(file));
        using(var key=CngKey.Create(CngAlgorithm.ECDsaP256))
        using(var pub=CngKey.Import(key.Export(CngKeyBlobFormat.EccPublicBlob),CngKeyBlobFormat.EccPublicBlob))
        using(var server=new ViaLocalStatusIpc(name,selfHash,key,()=>new[]{engineVersion,"READY"},Diagnostic))
        {
            server.Start();
            Verify(Exchange(name,Request('a')),'a',"READY",pub,engineVersion);
        }

        string goHash;
        using(var sha=SHA256.Create())
        using(var file=File.OpenRead(goExe))
            goHash=Hex(sha.ComputeHash(file));
        using(var goKey=CngKey.Create(CngAlgorithm.ECDsaP256))
        using(var goPub=CngKey.Import(goKey.Export(CngKeyBlobFormat.EccPublicBlob),CngKeyBlobFormat.EccPublicBlob))
        using(var goServer=new ViaLocalStatusIpc(name,goHash,goKey,()=>new[]{engineVersion,"READY"},Diagnostic))
        {
            goServer.Start();
            RunGoProbe(goExe,name,selfHash,goPub,"READY",engineVersion);
        }
        Console.WriteLine("PASS IPC_ENGINE_VERSION "+engineVersion);
    }
    // Real kernel pipe, isolated process identity and fixture-only signing key.
    // No production endpoint, action, owner grant or private-key provisioning.
    static void ExercisePreparedAdmissionBinding()
    {
        Check(ViaImmediateAuthenticatedConnection.OutcomeContinues("BEFORE","READY"),"IMMEDIATE_HOST_READY_CONTINUES");
        Check(!ViaImmediateAuthenticatedConnection.OutcomeContinues("BEFORE","NOT_ADMITTED_DENIED"),"IMMEDIATE_HOST_DENIED_BEFORE_TERMINAL");
        Check(!ViaImmediateAuthenticatedConnection.OutcomeContinues("BEFORE","NOT_ADMITTED_UNAVAILABLE"),"IMMEDIATE_HOST_UNAVAILABLE_BEFORE_TERMINAL");
        Check(ViaImmediateAuthenticatedConnection.OutcomeContinues("TRY_ONCE","completed"),"IMMEDIATE_HOST_COMPLETED_CONTINUES_AFTER");
        foreach(string outcome in new[]{"busy","unavailable","denied"})
            Check(!ViaImmediateAuthenticatedConnection.OutcomeContinues("TRY_ONCE",outcome),"IMMEDIATE_HOST_REFUSAL_TERMINAL_"+outcome);
        Check(!ViaImmediateAuthenticatedConnection.OutcomeContinues("AFTER","POST_OBSERVED"),"IMMEDIATE_HOST_AFTER_TERMINAL");
        using(var receipt=CngKey.Create(CngAlgorithm.ECDsaP256))
        using(var attestation=CngKey.Create(CngAlgorithm.ECDsaP256)) {
            byte[] r=receipt.Export(CngKeyBlobFormat.EccPublicBlob),a=attestation.Export(CngKeyBlobFormat.EccPublicBlob);
            string rx=Hex(r.Skip(8).Take(32).ToArray());
            string ry=Hex(r.Skip(40).Take(32).ToArray());
            string ax=Hex(a.Skip(8).Take(32).ToArray()),ay=Hex(a.Skip(40).Take(32).ToArray());
            ViaLocalImmediateResponseFrame.RequireApprovedPins(rx,ry,ax,ay,7);
            bool same=false,negative=false,malformed=false;
            try {ViaLocalImmediateResponseFrame.RequireApprovedPins(rx,ry,rx,ry,7);}
            catch(InvalidDataException) {same=true;}
            try {ViaLocalImmediateResponseFrame.RequireApprovedPins(rx,ry,ax,ay,-1);}
            catch(InvalidDataException) {negative=true;}
            try {ViaLocalImmediateResponseFrame.RequireApprovedPins(rx,ry,"xyz",ay,7);}
            catch(InvalidDataException) {malformed=true;}
            Check(same&&negative&&malformed,"IMMEDIATE_PHASE_APPROVED_PINS_VALIDATION");
        }
        long now=DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        var culture=System.Globalization.CultureInfo.InvariantCulture;
        string nonce=new string('a',32);
        string[] fields={"12345","42","43","1","134000000000000000",
            new string('1',64),new string('2',64),new string('3',64),"1",
            (now-50).ToString(culture),(now+4000).ToString(culture),new string('4',64),
            new string('5',64),new string('6',64),new string('7',64),
            "8888","44","45","134000000000000001"};
        var pair=ViaLocalOnDemandActivation.ParseEngineFields(fields,nonce);
        var bound=ViaLocalOnDemandActivation.Build(pair.Item1,pair.Item2);
        var matches=ViaImmediateListenerAdmission.BindPrepared(fields,nonce,8);
        // A later mutation of the caller's array must not replace the retained scope.
        fields[7]=new string('f',64);
        Func<string,string,long,string,ViaLocalImmediateActionRequestV2> request=(phase,n,revision,target)=>
            new ViaLocalImmediateActionRequestV2(ViaLocalImmediateActionRequestV2.ProtocolName,phase,
                new string('b',64),bound.ActionId,1,bound.PayloadHash,target,bound.ContextHash,n,
                77,1,134000000000000000L,pair.Item2.ClientHash,bound.NativeHash,bound.EngineHash,
                revision,phase=="AFTER"?new string('c',64):"",now);
        Check(matches(request("BEFORE","",0,bound.TargetHash)),"IMMEDIATE_PREPARED_EXACT_BEFORE");
        Check(matches(request("TRY_ONCE",nonce,8,bound.TargetHash)),"IMMEDIATE_PREPARED_EXACT_TRY");
        Check(matches(request("AFTER",nonce,8,bound.TargetHash)),"IMMEDIATE_PREPARED_EXACT_AFTER");
        Check(!matches(request("TRY_ONCE",nonce,9,bound.TargetHash)),"IMMEDIATE_PREPARED_WRONG_REVISION");
        Check(!matches(request("TRY_ONCE",new string('c',32),8,bound.TargetHash)),"IMMEDIATE_PREPARED_WRONG_NONCE");
        Check(!matches(request("BEFORE","",0,new string('d',64))),"IMMEDIATE_PREPARED_WRONG_TARGET");
        fields[7]=bound.ActionId;
        // A live scope and syntactically valid preparation cannot substitute
        // for the approved native executable/session/owner identity.
        using(var hostStop=new ManualResetEvent(false))
        using(var wrongHost=new ViaImmediatePreparedListener(fields,nonce,8,hostStop,()=>true,
            "fixture",1,pair.Item2.ClientHash,bound.NativeHash,bound.EngineHash)) {
            bool refused=false,called=false,terminal=false;
            try {wrongHost.ServeNext((c,g)=>called=true);}
            catch(InvalidOperationException ex) {
                refused=ex.Message=="IMMEDIATE_V2_LISTENER_NATIVE_HOST_REQUIRED"||
                    ex.Message=="IMMEDIATE_V2_LISTENER_NATIVE_HOST_BINDING";
            }
            Check(refused&&!called,"IMMEDIATE_NATIVE_HOST_PIN_BEFORE_PIPE");
            try {wrongHost.ServeNext((c,g)=>called=true);}
            catch(InvalidOperationException ex) {terminal=ex.Message=="IMMEDIATE_V2_LISTENER_HOST_STATE";}
            Check(terminal&&!called,"IMMEDIATE_NATIVE_HOST_REFUSAL_TERMINAL");
        }
        using(var phaseStop=new ManualResetEvent(false)) {
            bool live=true,peer=true,wrongThread=false;
            Func<bool> captured;
            using(var phaseScope=new ViaImmediateDispatchScope(phaseStop,()=>live,()=>peer)) {
                captured=phaseScope.IsCurrent;
                Check(captured(),"IMMEDIATE_PHASE_LIVE_SCOPE");
                peer=false;Check(!captured(),"IMMEDIATE_PHASE_PEER_LOST");peer=true;
                live=false;Check(!captured(),"IMMEDIATE_PHASE_SCOPE_REVOKED");live=true;
                var worker=new Thread(()=>{wrongThread=!captured();});
                worker.Start();Check(worker.Join(2000)&&wrongThread,"IMMEDIATE_PHASE_SCOPE_WRONG_THREAD");
                phaseStop.Set();Check(!captured(),"IMMEDIATE_PHASE_SCOPE_STOP");phaseStop.Reset();
            }
            Check(!captured(),"IMMEDIATE_PHASE_SCOPE_CANNOT_ESCAPE");
            using(var phaseScope=new ViaImmediateDispatchScope(phaseStop,()=>true,()=>{phaseStop.Set();return true;}))
                Check(!phaseScope.IsCurrent(),"IMMEDIATE_PHASE_STOP_DURING_PEER_CHECK");
            phaseStop.Reset();
            int checks=0;
            using(var phaseScope=new ViaImmediateDispatchScope(phaseStop,()=>++checks==1,()=>true))
                Check(!phaseScope.IsCurrent(),"IMMEDIATE_PHASE_SCOPE_RECHECK");
        }
        // Real isolated FileStream; no pipe or producer call is permitted
        // after loss of the exact handle, even if live scope still says yes.
        string laneDir=Path.Combine(Path.GetTempPath(),"via-retained-listener-"+Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(laneDir);
        try {
            string lanePath=Path.Combine(laneDir,"result.bin.lane-lock");
            using(var lane=new FileStream(lanePath,FileMode.CreateNew,FileAccess.ReadWrite,FileShare.None))
            using(var stop=new ManualResetEvent(false)) {
                bool live=true,called=false,wrongPath=false,wrongThread=false,closed=false,terminal=false;
                try {ViaLocalActionJournal.BindRetainedListenerScope(lanePath+".other",lane,()=>true);}
                catch(InvalidOperationException ex) {wrongPath=ex.Message=="LOCAL_JOURNAL_EXISTING_LANE_REQUIRED";}
                Check(wrongPath,"IMMEDIATE_RETAINED_LISTENER_WRONG_PATH");
                var scope=ViaLocalActionJournal.BindRetainedListenerScope(lanePath,lane,()=>live);
                Check(scope(),"IMMEDIATE_RETAINED_LISTENER_LIVE");
                live=false;Check(!scope(),"IMMEDIATE_RETAINED_LISTENER_REVOKED");live=true;
                var worker=new Thread(()=>{wrongThread=!scope();});
                worker.Start();Check(worker.Join(2000)&&wrongThread,"IMMEDIATE_RETAINED_LISTENER_WRONG_THREAD");
                using(var host=ViaImmediatePreparedListener.CreateRetained(fields,nonce,8,stop,()=>live,
                    "fixture",1,pair.Item2.ClientHash,bound.NativeHash,bound.EngineHash,lanePath,lane)) {
                    lane.Dispose();
                    Check(!scope(),"IMMEDIATE_RETAINED_LISTENER_CLOSED");
                    using(var replacement=new FileStream(lanePath,FileMode.Open,FileAccess.ReadWrite,FileShare.None)) {
                        Check(!scope(),"IMMEDIATE_RETAINED_LISTENER_NO_REPLACEMENT");
                        try {host.ServeNext((c,g)=>called=true);}
                        catch(InvalidOperationException ex){closed=ex.Message=="IMMEDIATE_V2_LISTENER_SCOPE";}
                        Check(closed&&!called,"IMMEDIATE_RETAINED_LISTENER_NO_DISPATCH");
                        try {host.ServeNext((c,g)=>called=true);}
                        catch(InvalidOperationException ex){terminal=ex.Message=="IMMEDIATE_V2_LISTENER_HOST_STATE";}
                        Check(terminal&&!called,"IMMEDIATE_RETAINED_LISTENER_TERMINAL");
                    }
                }
            }
        } finally {Directory.Delete(laneDir,true);}
        using(var stop=new ManualResetEvent(false)) {
            bool wrongHost=false;
            try {
                using(var unexpected=new ViaImmediatePreparedListener(fields,nonce,8,stop,()=>true,
                    "fixture",2,pair.Item2.ClientHash,bound.NativeHash,bound.EngineHash)) {}
            } catch(InvalidOperationException ex) {wrongHost=ex.Message=="IMMEDIATE_V2_LISTENER_HOST_BINDING";}
            Check(wrongHost,"IMMEDIATE_HOST_WRONG_SESSION_REFUSED");
            using(var host=new ViaImmediatePreparedListener(fields,nonce,8,stop,()=>true,
                "fixture",1,pair.Item2.ClientHash,bound.NativeHash,bound.EngineHash)) {
                bool wrongThread=false,called=false,stopped=false,terminal=false;
                var worker=new Thread(delegate() {
                    try {host.ServeNext((c,g)=>called=true);}
                    catch(InvalidOperationException ex) {wrongThread=ex.Message=="IMMEDIATE_V2_LISTENER_HOST_THREAD";}
                });
                worker.Start();
                Check(worker.Join(2000)&&wrongThread&&!called,"IMMEDIATE_HOST_WRONG_THREAD_REFUSED");
                stop.Set();
                try {host.ServeNext((c,g)=>called=true);}
                catch(InvalidOperationException ex) {stopped=ex.Message=="IMMEDIATE_V2_LISTENER_SCOPE";}
                Check(stopped&&!called,"IMMEDIATE_HOST_STOP_BEFORE_PIPE");
                try {host.ServeNext((c,g)=>called=true);}
                catch(InvalidOperationException ex) {terminal=ex.Message=="IMMEDIATE_V2_LISTENER_HOST_STATE";}
                Check(terminal&&!called,"IMMEDIATE_HOST_FAILURE_TERMINAL");
            }
            stop.Reset();
            using(var host=new ViaImmediatePreparedListener(fields,nonce,8,stop,()=>true,
                "fixture",1,pair.Item2.ClientHash,bound.NativeHash,bound.EngineHash)) {
                bool called=false,missing=false,stopped=false,terminal=false;
                Func<ViaLocalImmediateActionSequenceGuard,ViaLocalImmediateActionRequestV2,byte[]> handler=
                    (g,r)=>{called=true;return null;};
                try {host.ServeSequence(handler,null,handler,null,null,null,null,7);}
                catch(InvalidOperationException ex) {missing=ex.Message=="IMMEDIATE_V2_LISTENER_HOST_STATE";}
                Check(missing&&!called,"IMMEDIATE_PHASE_HANDLERS_REQUIRED");
                stop.Set();
                try {host.ServeSequence(handler,handler,handler,null,null,null,null,7);}
                catch(InvalidOperationException ex) {stopped=ex.Message=="IMMEDIATE_V2_LISTENER_SCOPE";}
                Check(stopped&&!called,"IMMEDIATE_PHASE_STOP_BEFORE_DISPATCH");
                try {host.ServeSequence(handler,handler,handler,null,null,null,null,7);}
                catch(InvalidOperationException ex) {terminal=ex.Message=="IMMEDIATE_V2_LISTENER_HOST_STATE";}
                Check(terminal&&!called,"IMMEDIATE_PHASE_SEQUENCE_TERMINAL");
            }
            stop.Reset();
            using(var host=new ViaImmediatePreparedListener(fields,nonce,8,stop,()=>true,
                "fixture",1,pair.Item2.ClientHash,bound.NativeHash,bound.EngineHash)) {
                bool called=false,rejected=false,terminal=false;
                Func<ViaLocalImmediateActionSequenceGuard,ViaLocalImmediateActionRequestV2,byte[]> handler=
                    (g,r)=>{called=true;return null;};
                try {host.ServeSequence(handler,handler,handler,null,null,null,null,7);}
                catch(InvalidDataException) {rejected=true;}
                Check(rejected&&!called,"IMMEDIATE_PHASE_INVALID_PINS_BEFORE_DISPATCH");
                try {host.ServeSequence(handler,handler,handler,null,null,null,null,7);}
                catch(InvalidOperationException ex) {terminal=ex.Message=="IMMEDIATE_V2_LISTENER_HOST_STATE";}
                Check(terminal&&!called,"IMMEDIATE_PHASE_INVALID_PINS_TERMINAL");
            }
        }
    }

    static void ExerciseImmediateDelivery(string hash)
    {
        using(var self=Process.GetCurrentProcess())
        using(var identity=WindowsIdentity.GetCurrent())
        using(var fixture=CngKey.Create(CngAlgorithm.ECDsaP256)) {
            if(self.SessionId<=0) {
                Console.WriteLine("IMMEDIATE_PIPE_INTERACTIVE_SESSION_REQUIRED; NOT_EXERCISED");
                return;
            }
            string sid=identity.User.Value;
            string native=new string('b',64),engine=new string('c',64);
            byte[] publicBlob=fixture.Export(CngKeyBlobFormat.EccPublicBlob);
            string x=BitConverter.ToString(publicBlob,8,32).Replace("-","").ToLowerInvariant();
            string y=BitConverter.ToString(publicBlob,40,32).Replace("-","").ToLowerInvariant();
            // Pre-stopped scope must not wait or accept a client.
            using(var stopped=new ManualResetEvent(true))
            using(var stoppedPipe=ViaLocalStatusIpc.OpenProtectedPipe(
                "VIA.Companion.ImmediateStopped.test."+Guid.NewGuid().ToString("N"),sid)) {
                bool blocked=false;
                try {
                    using(var unexpected=ViaImmediateListenerAdmission.AcceptOne(stoppedPipe,stopped,
                        ()=>true,new ViaLocalImmediateActionSequenceGuard(),r=>true,sid,self.SessionId,hash,native,engine)) {}
                } catch(InvalidOperationException ex) {blocked=ex.Message=="IMMEDIATE_V2_LISTENER_SCOPE";}
                Check(blocked,"IMMEDIATE_LISTENER_STOP_BEFORE_ACCEPT");
            }
            foreach(int scenario in new[]{0,1,2,3,4,5}) {
                bool tampered=scenario==1,stopBeforeDelivery=scenario==2,revokeBeforeDelivery=scenario==3,duplicateBefore=scenario==4,wrongPreparation=scenario==5;
                string name="VIA.Companion.ImmediateDelivery.test."+Guid.NewGuid().ToString("N");
                long issued=DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
                var request=new ViaLocalImmediateActionRequestV2(ViaLocalImmediateActionRequestV2.ProtocolName,
                    "BEFORE",new string('a',64),new string('b',64),1,new string('c',64),new string('d',64),
                    new string('e',64),"",self.Id,self.SessionId,self.StartTime.ToUniversalTime().ToFileTimeUtc(),
                    hash,native,engine,0,"",issued);
                var attestation=new ViaLocalImmediateActionAttestationV2("BEFORE",request.Challenge,request.ActionId,1,
                    request.PayloadSha256,request.TargetSha256,request.ContextSha256,"NOT_ADMITTED_DENIED",
                    "","","",false,"",0,request.Pid,request.Session,request.ProcessCreationFiletime,hash,native,engine,issued);
                byte[] sig;
                using(var signer=new ECDsaCng(fixture))sig=signer.SignHash(ViaLocalActionReceiptContract.Digest(attestation.Canonical(issued)));
                byte[] response=attestation.Encode(sig,issued);
                if(tampered)response[response.Length-4]=(byte)(response[response.Length-4]==(byte)'0'?'1':'0');
                Exception failure=null;
                bool authenticated=false,refused=false,repeatRefused=false,delivered=false,scopeRefused=false,phaseRefused=false,bindingRefused=false;
                var sequence=new ViaLocalImmediateActionSequenceGuard();
                using(var server=ViaLocalStatusIpc.OpenProtectedPipe(name,sid)) {
                    var thread=new Thread(delegate() {
                        try {
                            bool scope=true;
                            if(duplicateBefore)sequence.Accept(request);
                            using(var stop=new ManualResetEvent(false))
                            using(var connection=ViaImmediateListenerAdmission.AcceptOne(server,stop,()=>scope,sequence,
                                r=>r.ActionId==request.ActionId&&r.PayloadSha256==request.PayloadSha256&&
                                    r.ContextSha256==request.ContextSha256&&r.TargetSha256==(wrongPreparation?new string('f',64):request.TargetSha256),sid,
                                self.SessionId,hash,native,engine)) {
                                authenticated=connection.PeerStillMatches()&&connection.Request.Challenge==request.Challenge;
                                if(stopBeforeDelivery)stop.Set();
                                if(revokeBeforeDelivery)scope=false;
                                try {
                                    connection.Deliver(response,new string('7',64),new string('8',64),x,y,0);
                                    Check(connection.DeliveryCompleted&&!connection.HasNextPhase,"IMMEDIATE_PIPE_SIGNED_REFUSAL_TERMINAL");
                                    delivered=true;
                                } catch(CryptographicException) { refused=true; }
                                catch(InvalidOperationException ex) { if(ex.Message!="IMMEDIATE_V2_RESPONSE_SCOPE")throw;scopeRefused=true; }
                                try { connection.Deliver(response,new string('7',64),new string('8',64),x,y,0); }
                                catch(InvalidOperationException ex) { repeatRefused=ex.Message=="IMMEDIATE_V2_RESPONSE_ALREADY_ATTEMPTED"; }
                            }
                        } catch(InvalidOperationException ex) {
                            if(duplicateBefore&&ex.Message=="IMMEDIATE_V2_EXPECT_TRY_ONCE")phaseRefused=true;
                            else if(wrongPreparation&&ex.Message=="IMMEDIATE_V2_LISTENER_REQUEST_BINDING")bindingRefused=true;
                            else failure=ex;
                        } catch(Exception ex) { failure=ex; }
                    }){IsBackground=true};
                    thread.Start();
                    string reply=null;
                    try {
                        using(var pipe=new NamedPipeClientStream(".",name,PipeDirection.InOut,PipeOptions.Asynchronous,
                            TokenImpersonationLevel.Identification)) {
                            pipe.Connect(5000);CheckServer(pipe);
                            byte[] data=request.EncodeFrame();pipe.Write(data,0,data.Length);pipe.Flush();
                            using(var reader=new StreamReader(pipe,Encoding.ASCII)) {
                                var read=reader.ReadLineAsync();
                                if(!read.Wait(6500))throw new TimeoutException("IMMEDIATE_PIPE_FIXTURE_READ_TIMEOUT");
                                reply=read.Result;
                                if(reply!=null)CheckServer(pipe);
                            }
                        }
                    } finally {
                        if(!thread.Join(6500)) {
                            server.Dispose();
                            throw new TimeoutException("IMMEDIATE_PIPE_FIXTURE_JOIN_TIMEOUT");
                        }
                    }
                    if(failure!=null)throw new Exception("IMMEDIATE_PIPE_FIXTURE_SERVER",failure);
                    if(wrongPreparation) {
                        Check(bindingRefused&&sequence.CurrentPhase==""&&!authenticated&&!delivered&&reply==null,
                            "IMMEDIATE_PIPE_WRONG_PREPARATION_NOT_CONSUMED");
                        continue;
                    }
                    if(duplicateBefore) {
                        Check(phaseRefused&&!authenticated&&!delivered&&reply==null,"IMMEDIATE_PIPE_DUPLICATE_BEFORE_REFUSED");
                        continue;
                    }
                    Check(authenticated&&repeatRefused,"IMMEDIATE_PIPE_AUTHENTICATED_SINGLE_DELIVERY");
                    if(stopBeforeDelivery||revokeBeforeDelivery)
                        Check(scopeRefused&&!refused&&!delivered&&reply==null,
                            stopBeforeDelivery?"IMMEDIATE_PIPE_STOP_BEFORE_DELIVERY":"IMMEDIATE_PIPE_REVOKED_BEFORE_DELIVERY");
                    else Check(tampered?refused&&!scopeRefused&&!delivered&&reply==null:
                        delivered&&!refused&&!scopeRefused&&reply==Encoding.ASCII.GetString(response).TrimEnd('\n'),
                        tampered?"IMMEDIATE_PIPE_TAMPERED_EOF":"IMMEDIATE_PIPE_EXACT_SIGNED_RESPONSE");
                }
            }
        }
        Console.WriteLine("PASS IMMEDIATE_PIPE_KERNEL_AUTHENTICATED_SIGNED_DELIVERY");
    }

    static void ExercisePinnedEngineSource()
    {
        string root=Path.Combine(Path.GetTempPath(),"via-pinned-source-"+Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(root);
        try {
            string path=Path.Combine(root,"fixture.ps1");
            // Fixture contains only inert definitions; no actual engine startup,
            // consent or action. Check the real parser from a native smoke EXE.
            var names=(string[])typeof(ViaImmediateNativeEngineSource)
                .GetField("Names",System.Reflection.BindingFlags.NonPublic|System.Reflection.BindingFlags.Static)
                .GetValue(null);
            string source="throw 'STARTUP_MUST_NOT_EXECUTE'\n"+
                String.Join("\n",names.Select(n=>"function "+n+" { return 'fixture' }"));
            Func<string> digest=()=>{using(var sha=SHA256.Create())return Hex(sha.ComputeHash(File.ReadAllBytes(path)));};
            File.WriteAllText(path,source,new UTF8Encoding(true));
            string[] definitions=ViaImmediateNativeEngineSource.LoadApproved(path,digest());
            Check(definitions.Length==31&&definitions.All(d=>d.StartsWith("function ")&&!d.Contains("STARTUP_MUST_NOT_EXECUTE")),
                "IMMEDIATE_ENGINE_SOURCE_EXACT_DEFINITIONS");
            Action<string,string> reject=(pin,expected)=>{
                bool denied=false;
                try {ViaImmediateNativeEngineSource.LoadApproved(path,pin);}
                catch(InvalidDataException ex){denied=ex.Message==expected;}
                Check(denied,expected);
            };
            reject(new string('1',64),"IMMEDIATE_ENGINE_SOURCE_PIN");
            File.WriteAllText(path,source+"\nfunction "+names[0].ToUpperInvariant()+" { return 1 }");
            reject(digest(),"IMMEDIATE_ENGINE_SOURCE_DUPLICATE");
            File.WriteAllText(path,"if($true){"+source+"}");
            reject(digest(),"IMMEDIATE_ENGINE_SOURCE_MISSING");
            File.WriteAllText(path,source+"\nfunction Broken {");
            reject(digest(),"IMMEDIATE_ENGINE_SOURCE_PARSE");
            // The runspace must retain the native STA thread and never run
            // either the script startup or the individual function bodies.
            string inert="throw 'STARTUP_MUST_NOT_EXECUTE'\n"+
                String.Join("\n",names.Select(n=>"function "+n+"([string]$x='fixture') { throw 'BODY_MUST_NOT_EXECUTE' }"));
            File.WriteAllText(path,inert,new UTF8Encoding(true));
            string approved=digest();
            Exception staFailure=null;
            var sta=new Thread(()=>{
                try {
                    var host=new ViaImmediateNativeEngineRunspace(path,approved);
                    try {
                        Check(host.IsInitializedOnOwnerThread,"IMMEDIATE_ENGINE_RUNSPACE_OWNER");
                        bool refused=false,wrongThread=false;
                        var other=new Thread(()=>{
                            wrongThread=!host.IsInitializedOnOwnerThread;
                            try {host.Dispose();}
                            catch(InvalidOperationException ex) {refused=ex.Message=="IMMEDIATE_ENGINE_RUNSPACE_THREAD";}
                        });
                        other.Start();
                        Check(other.Join(5000)&&refused&&wrongThread&&host.IsInitializedOnOwnerThread,
                            "IMMEDIATE_ENGINE_RUNSPACE_FOREIGN_THREAD");
                    } finally {host.Dispose();}
                    host.Dispose();
                    Check(!host.IsInitializedOnOwnerThread,"IMMEDIATE_ENGINE_RUNSPACE_CLOSED");
                } catch(Exception ex) {staFailure=ex;}
            });
            sta.SetApartmentState(ApartmentState.STA);
            sta.Start();
            Check(sta.Join(30000),"IMMEDIATE_ENGINE_RUNSPACE_TIMEOUT");
            if(staFailure!=null)throw new Exception("IMMEDIATE_ENGINE_RUNSPACE_INIT",staFailure);
            bool mtaRefused=false;
            var mta=new Thread(()=>{
                try {using(var ignored=new ViaImmediateNativeEngineRunspace(path,approved)){}}
                catch(InvalidOperationException ex) {mtaRefused=ex.Message=="IMMEDIATE_ENGINE_RUNSPACE_STA";}
            });
            mta.SetApartmentState(ApartmentState.MTA);
            mta.Start();
            Check(mta.Join(5000)&&mtaRefused,"IMMEDIATE_ENGINE_RUNSPACE_MTA_REFUSED");
            Console.WriteLine("PASS IMMEDIATE_NATIVE_RUNSPACE_INIT");
            Console.WriteLine("PASS IMMEDIATE_PINNED_ENGINE_SOURCE");
        } finally {Directory.Delete(root,true);}
    }

    public static int Main(string[] args)
    {
        try{
            string hash;using(var sha=SHA256.Create())using(var file=File.OpenRead(Process.GetCurrentProcess().MainModule.FileName))hash=Hex(sha.ComputeHash(file));
            string name="VIA.Companion.LocalStatus.test."+Guid.NewGuid().ToString("N");
            ExercisePinnedEngineSource();
            ExercisePreparedAdmissionBinding();
            ExerciseImmediateDelivery(hash);
            // Existing smoke, no new workflow. In-memory scope is not a live
            // authorization; these synthetic values exercise only matching.
            var scope=new ViaObservationSession();
            string url="https://chatgpt.com/c/00000000-0000-0000-0000-000000000001";
            var missions=new Dictionary<string,string>{{"COMPANION",url}};
            string client=new string('a',64),native=new string('b',64),engine=new string('c',64);
            long initial=scope.Revision;
            long approvedRevision=scope.OpenReadOnly(missions,client,native,engine,"S-1-5-21-1-2-3-1001",1,100,123,initial);
            missions.Clear(); // Caller cannot mutate the retained policy.
            Check(scope.Matches("COMPANION",url,client,native,engine,"S-1-5-21-1-2-3-1001",1,100,123,approvedRevision),"OBSERVATION_SCOPE_MATCH");
            Check(!scope.Matches("MEL_MAX",url,client,native,engine,"S-1-5-21-1-2-3-1001",1,100,123,approvedRevision),"OBSERVATION_SCOPE_CROSS_MISSION");
            Check(!scope.Matches("COMPANION",url,client,native,engine,"S-1-5-21-1-2-3-1001",1,100,124,approvedRevision),"OBSERVATION_SCOPE_ENGINE_RESTART");
            scope.Revoke();
            Check(!scope.Matches("COMPANION",url,client,native,engine,"S-1-5-21-1-2-3-1001",1,100,123,approvedRevision),"OBSERVATION_SCOPE_REVOKE");
            bool staleDenied=false;
            try {scope.OpenReadOnly(new Dictionary<string,string>{{"COMPANION",url}},client,native,engine,"S-1-5-21-1-2-3-1001",1,100,123,initial);}
            catch(InvalidOperationException){staleDenied=true;}
            Check(staleDenied,"OBSERVATION_STALE_SETUP_ACCEPTED");
            long renewed=scope.OpenReadOnly(new Dictionary<string,string>{{"COMPANION",url}},client,native,engine,"S-1-5-21-1-2-3-1001",1,100,123,scope.Revision);
            Check(renewed!=approvedRevision&&!scope.Matches("COMPANION",url,client,native,engine,"S-1-5-21-1-2-3-1001",1,100,123,approvedRevision),"OBSERVATION_OLD_SCOPE_REUSED");
            scope.Revoke();
            using(var self=Process.GetCurrentProcess()) {
                if(self.SessionId>0) {
                    var gateScope=new ViaObservationSession();
                    long rev=gateScope.OpenReadOnly(new Dictionary<string,string>{{"COMPANION",url}},client,native,engine,"S-1-5-21-1-2-3-1001",self.SessionId,100,123,gateScope.Revision);
                    var lease=gateScope.TryBeginRead(new string('d',64),"COMPANION",url,client,native,engine,"S-1-5-21-1-2-3-1001",self.SessionId,100,123,rev);
                    Check(lease!=null&&gateScope.CanDeliver(lease,client,native,engine,"S-1-5-21-1-2-3-1001",self.SessionId,100,123),"OBSERVATION_LEASE");
                    Check(gateScope.TryBeginRead(new string('e',64),"COMPANION",url,client,native,engine,"S-1-5-21-1-2-3-1001",self.SessionId,100,123,rev)==null,"OBSERVATION_CONCURRENT_LEASE");
                    gateScope.Revoke();
                    Check(!gateScope.CanDeliver(lease,client,native,engine,"S-1-5-21-1-2-3-1001",self.SessionId,100,123),"OBSERVATION_REVOKED_DELIVERY");
                    bool busyDenied=false;
                    try{gateScope.OpenReadOnly(new Dictionary<string,string>{{"COMPANION",url}},client,native,engine,"S-1-5-21-1-2-3-1001",self.SessionId,100,123,gateScope.Revision);}
                    catch(InvalidOperationException){busyDenied=true;}
                    Check(busyDenied&&gateScope.FinishDrained(lease)&&!gateScope.FinishDrained(lease),"OBSERVATION_DRAIN_FENCE");
                    long newRev=gateScope.OpenReadOnly(new Dictionary<string,string>{{"COMPANION",url}},client,native,engine,"S-1-5-21-1-2-3-1001",self.SessionId,100,123,gateScope.Revision);
                    Check(gateScope.TryBeginRead(new string('d',64),"COMPANION",url,client,native,engine,"S-1-5-21-1-2-3-1001",self.SessionId,100,123,newRev)==null,"OBSERVATION_CONSUMED_TICKET_REPLAY");
                    var fresh=gateScope.TryBeginRead(new string('e',64),"COMPANION",url,client,native,engine,"S-1-5-21-1-2-3-1001",self.SessionId,100,123,newRev);
                    int dispatchCount=0,deliveryCount=0;
                    Check(fresh!=null&&!gateScope.TryStartEngineDispatch(fresh,()=>false,()=>dispatchCount++),"OBSERVATION_STALE_DISPATCH_DENIED");
                    Check(gateScope.TryStartEngineDispatch(fresh,()=>true,()=>dispatchCount++)&&dispatchCount==1&&
                        !gateScope.TryStartEngineDispatch(fresh,()=>true,()=>dispatchCount++),"OBSERVATION_ENGINE_DISPATCH_ONCE");
                    Check(!gateScope.TryStartPreviewDelivery(fresh,()=>true,()=>deliveryCount++),"OBSERVATION_UNDRAINED_DELIVERY_DENIED");
                    Check(gateScope.FinishDrained(fresh),"OBSERVATION_FRESH_TICKET_AFTER_DRAIN");
                    Check(!gateScope.TryStartPreviewDelivery(fresh,()=>false,()=>deliveryCount++),"OBSERVATION_EXPIRED_DELIVERY_DENIED");
                    Check(gateScope.TryStartPreviewDelivery(fresh,()=>true,()=>deliveryCount++)&&deliveryCount==1&&
                        !gateScope.TryStartPreviewDelivery(fresh,()=>true,()=>deliveryCount++),"OBSERVATION_PREVIEW_DELIVERY_ONCE");
                    var later=gateScope.TryBeginRead(new string('f',64),"COMPANION",url,client,native,engine,"S-1-5-21-1-2-3-1001",self.SessionId,100,123,newRev);
                    Check(later!=null&&!gateScope.TryStartPreviewDelivery(fresh,()=>true,()=>deliveryCount++),"OBSERVATION_OLD_DRAIN_NO_DELIVERY");
                    gateScope.Revoke();
                    Check(!gateScope.TryStartEngineDispatch(later,()=>true,()=>dispatchCount++)&&gateScope.FinishDrained(later)&&
                        !gateScope.TryStartPreviewDelivery(later,()=>true,()=>deliveryCount++),"OBSERVATION_REVOKED_IO_DENIED");
                    newRev=gateScope.OpenReadOnly(new Dictionary<string,string>{{"COMPANION",url}},client,native,engine,"S-1-5-21-1-2-3-1001",self.SessionId,100,123,gateScope.Revision);
                    Check(gateScope.TryBeginRead(new string('e',64),"COMPANION",url,client,native,engine,"S-1-5-21-1-2-3-1001",self.SessionId,100,123,newRev)==null,"OBSERVATION_SAME_SCOPE_REPLAY");
                    Console.WriteLine("PASS OBSERVATION_SINGLE_EXCHANGE_DRAIN_FENCE");
                }
            }
            var listenerScope=new ViaObservationSession();
            long listenerRevision=listenerScope.OpenReadOnly(new Dictionary<string,string>{{"COMPANION",url}},client,native,engine,"S-1-5-21-1-2-3-1001",1,100,123,listenerScope.Revision);
            using(var stopSignal=new ManualResetEvent(false))using(var competingSignal=new ManualResetEvent(false)){
                Check(listenerScope.AttachListener(listenerRevision,stopSignal)&&!listenerScope.AttachListener(listenerRevision,competingSignal),"OBSERVATION_SINGLE_LISTENER");
                Check(listenerScope.TryRevokeRevision(listenerRevision),"OBSERVATION_EXACT_SETUP_ROLLBACK");
                Check(!listenerScope.TryRevokeRevision(listenerRevision),"OBSERVATION_ROLLBACK_NOT_REPEATED");
                Check(stopSignal.WaitOne(0)&&listenerScope.RemainingListenerMilliseconds(listenerRevision)==0,"OBSERVATION_LISTENER_REVOKE_WAKE");
                bool renewDenied=false;
                try{listenerScope.OpenReadOnly(new Dictionary<string,string>{{"COMPANION",url}},client,native,engine,"S-1-5-21-1-2-3-1001",1,100,123,listenerScope.Revision);}
                catch(InvalidOperationException){renewDenied=true;}
                Check(renewDenied,"OBSERVATION_LISTENER_RENEW_BEFORE_EXIT_DENIED");
                listenerScope.CloseListener(listenerRevision,stopSignal);
                long nextRevision=listenerScope.OpenReadOnly(new Dictionary<string,string>{{"COMPANION",url}},client,native,engine,"S-1-5-21-1-2-3-1001",1,100,123,listenerScope.Revision);
                Check(listenerScope.AttachListener(nextRevision,competingSignal),"OBSERVATION_LISTENER_RENEW_AFTER_EXIT");
                listenerScope.CloseListener(listenerRevision,stopSignal);
                Check(!listenerScope.TryRevokeRevision(listenerRevision),"OBSERVATION_STALE_SETUP_ROLLBACK_DENIED");
                Check(!competingSignal.WaitOne(0)&&listenerScope.RemainingListenerMilliseconds(nextRevision)>0,"OBSERVATION_STALE_LISTENER_CLEANUP_DENIED");
                listenerScope.CloseListener(nextRevision,competingSignal);
                Check(competingSignal.WaitOne(0)&&listenerScope.RemainingListenerMilliseconds(nextRevision)==0,"OBSERVATION_LISTENER_EXIT_REVOKES");
            }
            Console.WriteLine("PASS OBSERVATION_SCOPE_MATCH_AND_REVOCATION");
            // Exercise the outcome classifier even on a session-zero runner.
            // Synthetic lease/payload: not a real IPC or drainage proof.
            var resultLease=new ViaObservationSession.ReadLease(new string('f',64),"COMPANION",url,7,10,101,20,202);
            byte[] syntheticPreview=new byte[]{42,10};
            var unbound=ViaObservationExchangeResult.Unbound();
            var missing=ViaObservationExchangeResult.FromCompletion(null,true,syntheticPreview);
            var uncertain=ViaObservationExchangeResult.FromCompletion(resultLease,false,syntheticPreview);
            var refused=ViaObservationExchangeResult.FromCompletion(resultLease,true,null);
            var partial=ViaObservationExchangeResult.FromCompletion(resultLease,true,syntheticPreview);
            Check(unbound.Outcome==ViaObservationExchangeResult.UncertainNotDrained&&unbound.Lease==null&&unbound.CopyPreview()==null&&
                missing.Outcome==ViaObservationExchangeResult.UncertainNotDrained&&missing.Lease==null&&missing.CopyPreview()==null,"OBSERVATION_UNBOUND_NO_DRAIN_PROOF");
            Check(uncertain.Outcome==ViaObservationExchangeResult.UncertainNotDrained&&Object.ReferenceEquals(uncertain.Lease,resultLease)&&uncertain.CopyPreview()==null,"OBSERVATION_UNCERTAIN_NO_CONTENT");
            Check(refused.Outcome==ViaObservationExchangeResult.RefusedDrained&&Object.ReferenceEquals(refused.Lease,resultLease)&&refused.CopyPreview()==null,"OBSERVATION_REFUSED_DRAINED");
            syntheticPreview[0]=0;
            byte[] copied=partial.CopyPreview();
            Check(partial.Outcome==ViaObservationExchangeResult.PartialPreviewDrained&&Object.ReferenceEquals(partial.Lease,resultLease)&&
                partial.Lease.DesktopPid==10&&partial.Lease.EngineCreated==202&&copied[0]==42,"OBSERVATION_PARTIAL_EXACT_GENERATION");
            copied[0]=0;
            Check(partial.CopyPreview()[0]==42,"OBSERVATION_RESULT_CONTENT_IMMUTABLE");
            Console.WriteLine("PASS OBSERVATION_EXPLICIT_EXCHANGE_OUTCOMES");
            var retainedWindow=new Dictionary<string,string>{{"hwnd","10"},{"pid","20"},{"thread","30"},{"session","2"},{"creation_filetime","123"}};
            var actualWindow=new Dictionary<string,string>(retainedWindow);
            Check(ViaObservationWindow.MatchesIdentity(retainedWindow,actualWindow),"OBSERVATION_EXACT_WINDOW_IDENTITY");
            foreach(string field in retainedWindow.Keys) {
                actualWindow[field]="999";
                Check(!ViaObservationWindow.MatchesIdentity(retainedWindow,actualWindow),"OBSERVATION_CHANGED_WINDOW_"+field);
                actualWindow[field]=retainedWindow[field];
            }
            actualWindow["extra"]="1";
            Check(!ViaObservationWindow.MatchesIdentity(retainedWindow,actualWindow),"OBSERVATION_EXTRA_WINDOW_FIELD");
            long nowMs=(DateTime.UtcNow.Ticks-new DateTime(1970,1,1,0,0,0,DateTimeKind.Utc).Ticks)/TimeSpan.TicksPerMillisecond;
            var interval=new Dictionary<string,string>{{"issued_unix_ms",(nowMs-1000).ToString(System.Globalization.CultureInfo.InvariantCulture)},{"expires_unix_ms",(nowMs+10000).ToString(System.Globalization.CultureInfo.InvariantCulture)}};
            Check(ViaObservationWindow.ValidTicketInterval(interval),"OBSERVATION_VALID_TICKET_INTERVAL");
            interval["expires_unix_ms"]=nowMs.ToString(System.Globalization.CultureInfo.InvariantCulture);
            Check(!ViaObservationWindow.ValidTicketInterval(interval),"OBSERVATION_EXPIRED_TICKET_INTERVAL");
            interval["expires_unix_ms"]="9223372036854775807";
            Check(!ViaObservationWindow.ValidTicketInterval(interval),"OBSERVATION_OVERSIZE_TICKET_INTERVAL");
            Console.WriteLine("PASS OBSERVATION_WINDOW_AND_TICKET_VALIDATION");
            var retainedExchangeTicket=new Dictionary<string,string>{{"ticket_id",resultLease.TicketId},{"mission","COMPANION"},{"url",url}};
            Check(ViaObservationExchangeResult.MatchesExchange(partial,retainedExchangeTicket,7,10,101,20,202),"OBSERVATION_CLIENT_RESULT_CORRELATED");
            Check(!ViaObservationExchangeResult.MatchesExchange(partial,retainedExchangeTicket,8,10,101,20,202)&&
                !ViaObservationExchangeResult.MatchesExchange(partial,retainedExchangeTicket,7,10,102,20,202)&&
                !ViaObservationExchangeResult.MatchesExchange(partial,retainedExchangeTicket,7,10,101,20,203)&&
                !ViaObservationExchangeResult.MatchesExchange(unbound,retainedExchangeTicket,7,10,101,20,202),"OBSERVATION_CLIENT_STALE_GENERATION_DENIED");
            retainedExchangeTicket["ticket_id"]=new string('a',64);
            Check(!ViaObservationExchangeResult.MatchesExchange(partial,retainedExchangeTicket,7,10,101,20,202),"OBSERVATION_CLIENT_WRONG_TICKET_DENIED");
            Check(MelApp.ReadLocalObservationFromClient(null,null,null).Outcome==ViaObservationExchangeResult.UncertainNotDrained,"OBSERVATION_CLIENT_NO_PIPE_DENIED");
            Console.WriteLine("PASS OBSERVATION_CLIENT_RESULT_BINDING");
            string wireTicket=resultLease.TicketId;
            string clientWire="{\"protocol\":\"via.companion.local-observation-client.v1\",\"ticket\":{\"ticket_id\":\""+wireTicket+
                "\",\"mission\":\"COMPANION\",\"url\":\""+url+"\",\"issued_unix_ms\":\""+(nowMs-1000).ToString(System.Globalization.CultureInfo.InvariantCulture)+
                "\",\"expires_unix_ms\":\""+(nowMs+10000).ToString(System.Globalization.CultureInfo.InvariantCulture)+
                "\"},\"window\":{\"hwnd\":\"10\",\"pid\":\"20\",\"thread\":\"30\",\"session\":\"2\",\"creation_filetime\":\"123\"},\"scope_revision\":\"7\",\"desktop_pid\":\"10\",\"desktop_creation_filetime\":\"101\",\"engine_pid\":\"20\",\"engine_creation_filetime\":\"202\"}";
            var clientRequest=ViaObservationClientRequest.Parse(Encoding.ASCII.GetBytes(clientWire));
            Check(clientRequest!=null&&clientRequest.ScopeRevision==7&&clientRequest.MatchesGeneration(10,101,20,202)&&!clientRequest.MatchesGeneration(10,101,20,203),"OBSERVATION_TRANSPORT_EXACT_GENERATION");
            Check(ViaObservationClientRequest.Parse(Encoding.ASCII.GetBytes(clientWire.Replace("\"engine_pid\":\"20\"","\"engine_pid\":\"20\",\"engine_pid\":\"20\"")))==null&&
                ViaObservationClientRequest.Parse(Encoding.ASCII.GetBytes(clientWire+" "))==null&&
                ViaObservationClientRequest.Parse(new byte[4097])==null,"OBSERVATION_TRANSPORT_STRICT_REQUEST");
            Check(clientRequest.MatchesResult(partial)&&!clientRequest.MatchesResult(unbound)&&clientRequest.EncodeResult(unbound,false)==null,"OBSERVATION_TRANSPORT_UNBOUND_EOF");
            var revokedReply=new JavaScriptSerializer().Deserialize<Dictionary<string,string>>(Encoding.ASCII.GetString(clientRequest.EncodeResult(partial,false)));
            Check(revokedReply["outcome"]==ViaObservationExchangeResult.RefusedDrained&&revokedReply["preview_b64"]==""&&revokedReply["sha256"]=="","OBSERVATION_TRANSPORT_REVOKED_CONTENT_DENIED");
            var uncertainReply=new JavaScriptSerializer().Deserialize<Dictionary<string,string>>(Encoding.ASCII.GetString(clientRequest.EncodeResult(uncertain,true)));
            Check(uncertainReply["outcome"]==ViaObservationExchangeResult.UncertainNotDrained&&uncertainReply["preview_b64"]=="","OBSERVATION_TRANSPORT_UNCERTAIN_NO_CONTENT");
            var partialReply=new JavaScriptSerializer().Deserialize<Dictionary<string,string>>(Encoding.ASCII.GetString(clientRequest.EncodeResult(partial,true)));
            Check(partialReply["outcome"]==ViaObservationExchangeResult.PartialPreviewDrained&&Convert.FromBase64String(partialReply["preview_b64"])[0]==42&&partialReply["sha256"].Length==64,"OBSERVATION_TRANSPORT_PARTIAL_BOUND");
            var wrongRevision=ViaObservationClientRequest.Parse(Encoding.ASCII.GetBytes(clientWire.Replace("\"scope_revision\":\"7\"","\"scope_revision\":\"8\"")));
            Check(wrongRevision!=null&&wrongRevision.ScopeRevision==8&&!wrongRevision.MatchesResult(partial)&&wrongRevision.EncodeResult(partial,true)==null,"OBSERVATION_TRANSPORT_WRONG_SCOPE_DENIED");
            Check(ViaObservationClientRequest.Parse(Encoding.ASCII.GetBytes(clientWire.Replace("\"scope_revision\":\"7\",","")))==null&&
                ViaObservationClientRequest.Parse(Encoding.ASCII.GetBytes(clientWire.Replace("\"scope_revision\":\"7\"","\"scope_revision\":\"0\"")))==null,"OBSERVATION_TRANSPORT_SCOPE_REQUIRED");
            byte[] maxFrame=ViaLocalStatusIpc.MakePreviewFrame(new byte[400000],400000);
            Check(maxFrame.Length==400004&&BitConverter.ToInt32(maxFrame,0)==400000,"OBSERVATION_FRAME_MAX_BOUND");
            bool oversizeRejected=false;
            try{ViaLocalStatusIpc.MakePreviewFrame(new byte[4097],4096);}catch(InvalidDataException){oversizeRejected=true;}
            Check(oversizeRejected,"OBSERVATION_FRAME_OVERSIZE_DENIED");
            Console.WriteLine("PASS OBSERVATION_DEDICATED_TRANSPORT_CODEC");

            bool missingSourceDenied=false;
            try { using(var invalid=ViaLocalStatusIpc.CreateReceiptConsultation(hash,hash,hash,hash,hash,hash,hash,null)){} }
            catch(InvalidOperationException){missingSourceDenied=true;}
            Check(missingSourceDenied,"RECEIPT_WITHOUT_DURABLE_SOURCE_ACCEPTED");
            Console.WriteLine("PASS RECEIPT_WITHOUT_DURABLE_SOURCE_DENIED");
            bool missingProducerDenied=false;
            try { using(var invalid=ViaLocalStatusIpc.CreateProducerReceiptConsultation(hash,hash,hash,hash,hash,hash,hash,null,null)){} }
            catch(ArgumentNullException){missingProducerDenied=true;}
            Check(missingProducerDenied,"PRODUCER_RECEIPT_WITHOUT_JOURNAL_ACCEPTED");
            Console.WriteLine("PASS PRODUCER_RECEIPT_WITHOUT_JOURNAL_DENIED");
            using(var key=CngKey.Create(CngAlgorithm.ECDsaP256))using(var pub=CngKey.Import(key.Export(CngKeyBlobFormat.EccPublicBlob),CngKeyBlobFormat.EccPublicBlob)){
                if(Process.GetCurrentProcess().SessionId==0){
                    bool denied=false;try{using(var invalid=new ViaLocalStatusIpc(name,hash,key,()=>new[]{"1.5.43","READY"})){}}
                    catch(InvalidOperationException){denied=true;}
                    Check(denied,"SESSION_ZERO_ACCEPTED");Console.WriteLine("SESSION_ZERO_DENIED; INTERACTIVE_IPC_NOT_EXERCISED");return 0;
                }
                using(var wrongKey=CngKey.Create(CngAlgorithm.ECDsaP256))
                using(var wrong=new ViaLocalStatusIpc(ViaLocalActionReceiptContract.PipeName,hash,wrongKey,()=>new[]{"1.5.43","READY"})) {
                    bool denied=false;
                    try { wrong.Start(); } catch(InvalidOperationException){denied=true;}
                    Check(denied,"STATUS_KEY_ON_RECEIPT_PIPE_ACCEPTED");
                }
                Console.WriteLine("PASS STATUS_KEY_ON_RECEIPT_PIPE_DENIED");
                using(var server=new ViaLocalStatusIpc(name,hash,key,()=>new[]{"1.5.43",state},Diagnostic)){
                    server.Start();
                    Verify(Exchange(name,Request('a')),'a',"READY",pub);
                    Check(Exchange(name,Request('a'))==null,"REPLAY_ACCEPTED");
                    Check(Exchange(name,"{\"challenge\":\""+new string('b',64)+"\",\"action\":\"click\"}")==null,"ACTION_ACCEPTED");
                    Check(Exchange(name,"{\"challenge\":\""+new string('b',64)+"\",\"challenge\":\""+new string('c',64)+"\"}")==null,"DUPLICATE_FIELD_ACCEPTED");
                    Check(Exchange(name,Request('b'),TokenImpersonationLevel.Anonymous)==null,"ANONYMOUS_ACCEPTED");
                    state="STOPPED";Verify(Exchange(name,Request('d')),'d',"STOPPED",pub);
                    state="UNAVAILABLE";Verify(Exchange(name,Request('e')),'e',"UNAVAILABLE",pub);
                }
            }
            using(var key2=CngKey.Create(CngAlgorithm.ECDsaP256))
            using(var server2=new ViaLocalStatusIpc(name,new string('0',64),key2,()=>new[]{"1.5.43","READY"},Diagnostic)){
                server2.Start();Check(Exchange(name,Request('f'))==null,"UNAPPROVED_CLIENT_ACCEPTED");
            }
            // Fresh server/key, reconnect after a client disconnects mid-frame.
            using(var key3=CngKey.Create(CngAlgorithm.ECDsaP256))
            using(var pub3=CngKey.Import(key3.Export(CngKeyBlobFormat.EccPublicBlob),CngKeyBlobFormat.EccPublicBlob))
            using(var server3=new ViaLocalStatusIpc(name,hash,key3,()=>new[]{"1.5.43","READY"},Diagnostic)){
                server3.Start();
                using(var aborted=new NamedPipeClientStream(".",name,PipeDirection.InOut,PipeOptions.Asynchronous,TokenImpersonationLevel.Identification)){
                    aborted.Connect(5000);aborted.WriteByte((byte)'{');
                }
                Verify(Exchange(name,Request('a')),'a',"READY",pub3);
            }
            if(args.Length==1) {
                string goExe=Path.GetFullPath(args[0]);string goHash;
                using(var sha=SHA256.Create())using(var file=File.OpenRead(goExe))goHash=Hex(sha.ComputeHash(file));
                using(var goKey=CngKey.Create(CngAlgorithm.ECDsaP256))
                using(var goPub=CngKey.Import(goKey.Export(CngKeyBlobFormat.EccPublicBlob),CngKeyBlobFormat.EccPublicBlob))
                using(var goServer=new ViaLocalStatusIpc(name,goHash,goKey,()=>new[]{"1.5.43",state},Diagnostic)){
                    state="READY";goServer.Start();RunGoProbe(goExe,name,hash,goPub,"READY");
                    state="STOPPED";RunGoProbe(goExe,name,hash,goPub,"STOPPED");
                    state="UNAVAILABLE";RunGoProbe(goExe,name,hash,goPub,"UNAVAILABLE");
                }
                ExerciseVersionCompatibility(goExe,"1.5.47");
                ExerciseVersionCompatibility(goExe,"1.5.49");
            } else if(args.Length!=0)throw new ArgumentException("Expected zero or one Go probe path");
            Console.WriteLine("IPC_INTERACTIVE_SMOKE_OK: identification, OS PID/session before/after, READY, STOPPED, UNAVAILABLE, P1363, replay, action, duplicate field, anonymous, client pin, disconnect/restart");return 0;
        }catch(Exception e){Console.Error.WriteLine(e);return 1;}
    }
}
