using System;
using System.IO;
using System.IO.Pipes;
using System.Diagnostics;
using System.Globalization;
using System.Security.Principal;
using System.Text;
using System.Threading;

internal static class PreparationReaderKernelFixture
{
    static string H(char c){return new string(c,64);}
    // Disposable journal regression: no installed store, real consent or action.
    static void RefuseProducerHead(Action check,string expected)
    {
        try {check();}
        catch(InvalidOperationException e) {
            if(e.Message!=expected)throw;
            return;
        }
        throw new Exception("producer head unexpectedly accepted");
    }
    static void CheckProducerAdmissionHead()
    {
        string root=Path.Combine(Path.GetTempPath(),"via-lite-head-guard-fixture-"+Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(root);
        try {
            string lane=Path.Combine(root,"fixture.lane"),raw=Path.Combine(root,"raw"),producer=Path.Combine(root,"producer");
            Directory.CreateDirectory(raw);
            using(var held=new FileStream(lane,FileMode.CreateNew,FileAccess.ReadWrite,FileShare.None))
            using(var identity=WindowsIdentity.GetCurrent()) {
                var rawJournal=new ViaLocalActionJournal(raw,lane,H('1'));
                rawJournal.ProvisionRevisionLedger(held);
                RefuseProducerHead(()=>rawJournal.RequireImmediateAdmissionHead(held,0),"LOCAL_PRODUCER_STORE_BINDING_NOT_OPENED");
                Console.WriteLine("PASS PRODUCER_HEAD_RAW_REFUSED");
                var approval=ViaLocalActionJournal.OwnerProvisioningApproval.Create(producer,lane,"LITE-HEAD-GUARD-FIXTURE",H('8'),H('9'),H('2'),identity.User.Value,held,Thread.CurrentThread.ManagedThreadId,DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()+30000);
                var journal=ViaLocalActionJournal.ProvisionProducerStore(approval);
                journal.RequireImmediateAdmissionHead(held,0);
                Console.WriteLine("PASS PRODUCER_HEAD_GENESIS");
                RefuseProducerHead(()=>journal.RequireImmediateAdmissionHead(held,2),"IMMEDIATE_PREPARATION_ENDPOINT_JOURNAL");
                Console.WriteLine("PASS PRODUCER_HEAD_DIVERGENT_REFUSED");
                ViaLocalActionJournal.ProducerAdmission.Begin(journal,held,H('a'),1,H('b'),H('c'),H('d'),new string('e',32),H('8'),H('9'));
                RefuseProducerHead(()=>journal.RequireImmediateAdmissionHead(held,0),"LOCAL_PRODUCER_UNRESOLVED_ADMISSION");
                Console.WriteLine("PASS PRODUCER_HEAD_PENDING_REFUSED");
                RefuseProducerHead(()=>journal.RequireImmediateAdmissionHead(held,1),"IMMEDIATE_PREPARATION_ENDPOINT_JOURNAL");
                Console.WriteLine("PASS PRODUCER_HEAD_ODD_REFUSED");
                if(journal.NextRevision(held)!=2||held.SafeFileHandle.IsClosed)
                    throw new Exception("journal or lane changed");
                Console.WriteLine("PASS PRODUCER_HEAD_LANE_PRESERVED");
            }
        } finally {Directory.Delete(root,true);}
        Console.WriteLine("LITE_NATIVE_PRODUCER_HEAD_JOURNAL_PASS=6");
    }
    static void CheckDeliveryRefusals(string sid,string hash,int session,int pid,long creation)
    {
        string root=Path.Combine(Path.GetTempPath(),"via-preparation-delivery-"+Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(root);
        try {
            string lane=Path.Combine(root,"fixture.lane-lock"),missing=Path.Combine(root,"absent");
            using(var held=new FileStream(lane,FileMode.CreateNew,FileAccess.ReadWrite,FileShare.None)) {
                foreach(string mode in new[]{"wrongIntent","missingConsent","wrongPins","stopped"}) {
                    string name="VIA-LITE-TEST-PREP-DELIVERY-"+Guid.NewGuid().ToString("N");
                    long now=DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
                    string[] fields={"12345","42","43",session.ToString(CultureInfo.InvariantCulture),"134000000000000000",
                        H('1'),H('2'),H('a'),"1",now.ToString(CultureInfo.InvariantCulture),
                        (now+5000).ToString(CultureInfo.InvariantCulture),H('b'),hash,H('8'),H('9'),
                        "54321","51","52","134000000000000100"};
                    string nonce=new string('d',32);
                    var pair=ViaLocalOnDemandActivation.ParseEngineFields(fields,nonce);
                    var bound=ViaLocalOnDemandActivation.Build(pair.Item1,pair.Item2);
                    string[] request={ViaLocalImmediatePreparationRequestV2.Protocol,H('1'),bound.ActionId,
                        mode=="wrongIntent"?H('c'):bound.PayloadHash,bound.TargetHash,H('5'),H('6'),hash,H('8'),H('9'),
                        pid.ToString(CultureInfo.InvariantCulture),session.ToString(CultureInfo.InvariantCulture),
                        creation.ToString(CultureInfo.InvariantCulture),"9"};
                    byte[] wire=Encoding.ASCII.GetBytes(String.Join("|",request)+"\n");
                    using(var stop=new ManualResetEvent(mode=="stopped"))
                    using(var written=new ManualResetEvent(false))
                    using(var server=ViaLocalStatusIpc.OpenProtectedPipe(name,sid)) {
                        Exception clientError=null;
                        int received=-2;
                        var worker=new Thread(()=>{
                            try {
                                using(var client=new NamedPipeClientStream(".",name,PipeDirection.InOut,PipeOptions.None,TokenImpersonationLevel.Identification)) {
                                    client.Connect(2500);client.Write(wire,0,wire.Length);written.Set();
                                    received=client.ReadByte();
                                }
                            }catch(Exception e){clientError=e;}
                        });
                        worker.IsBackground=true;worker.Start();
                        var clock=Stopwatch.StartNew();
                        string expected=mode=="wrongIntent"?"IMMEDIATE_PREPARATION_REQUEST_INTENT":
                            mode=="missingConsent"?"LOCAL_CONSENT_STORE_NOT_PROVISIONED":
                            mode=="wrongPins"?"IMMEDIATE_PREPARATION_DELIVERY_BINDING":"IMMEDIATE_PREPARATION_DELIVERY_SCOPE";
                        bool refused=false;
                        try {
                            var pending=server.BeginWaitForConnection(null,null);
                            ViaLocalStatusIpc.WaitPreviewIo(pending,clock);server.EndWaitForConnection(pending);
                            if(!written.WaitOne(2500))throw new Exception("client write missing");
                            try {
                                ViaLocalStatusIpc.DeliverAuthenticatedPreparation(server,clock,stop,()=>true,
                                    sid,session,hash,mode=="wrongPins"?H('7'):H('8'),H('9'),H('5'),H('6'),9,1,
                                    lane,held,missing,"fixture-device",fields,nonce,H('1'),H('2'),H('3'),H('4'),H('5'),H('6'));
                            } catch(InvalidOperationException e) {
                                if(e.Message!=expected)throw;refused=true;
                            } catch(FileNotFoundException e) {
                                if(e.Message!=expected)throw;refused=true;
                            }
                        } finally {server.Dispose();if(!worker.Join(6500))throw new Exception("delivery client did not terminate");}
                        if(!refused||clientError!=null||received!=-1||held.SafeFileHandle.IsClosed||Directory.Exists(missing))
                            throw new Exception("unsafe delivery refusal: "+mode,clientError);
                        Console.WriteLine("PASS PREPARATION_DELIVERY_"+mode);
                    }
                }
            }
        } finally {Directory.Delete(root,true);}
        Console.WriteLine("LITE_NATIVE_PREPARATION_DELIVERY_REFUSAL_PASS=4");
    }
#if LITE_PREPARATION_TEST
    // Isolated fixture only: never touches a real consent store, real action,
    // or production signing key. Exercise the exact delivery path.
    static void CheckSignedDelivery(string sid,string hash,int session,int pid,long creation,bool endpoint=false)
    {
        string root=Path.Combine(Path.GetTempPath(),"via-preparation-positive-"+Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(root);
        string device="LITE-PREPARATION-DELIVERY-FIXTURE";
        string native=endpoint?hash:H('8');
        var type=typeof(ViaLocalImmediateConsentStore);
        var flags=System.Reflection.BindingFlags.NonPublic|System.Reflection.BindingFlags.Static|System.Reflection.BindingFlags.Instance;
        string keyName="VIA.Preparation.Delivery.Fixture."+Guid.NewGuid().ToString("N");
        try {
            string lane=Path.Combine(root,"fixture.lane-lock");
            string nonce=new string('d',32);
            var target=new ViaLocalOnDemandActivation.Target{Window=12345,PID=42,Thread=43,Session=session,
                CreationFiletime=134000000000000000L,Process="notepad",ImageHash=H('1'),TitleHash=H('2')};
            var intent=ViaLocalOnDemandActivation.Intent(target,H('a'));
            string owner,deviceHash;
            using(var store=(IDisposable)type.GetMethod("OpenInternal",flags).Invoke(null,new object[]{root,device,true})) {
                owner=(string)type.GetField("ownerHash",flags).GetValue(store);
                deviceHash=(string)type.GetField("deviceHash",flags).GetValue(store);
                long approved=DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()-100;
                object approval=type.GetMethod("NewEvent",flags).Invoke(null,new object[]{"APPROVE",H('4'),owner,deviceHash,
                    H('a'),1,intent[0],intent[1],hash,native,H('9'),approved,approved+30000,approved,1L});
                type.GetMethod("AppendRecordBeforeDeadline",flags).Invoke(store,new object[]{approval,approved+30000,
                    (Action)(()=>ViaLocalImmediateConsentStore.RequireUnchangedAttendedTarget(H('a'),intent,()=>target))});
            }
            var options=new System.Security.Cryptography.CngKeyCreationParameters {
                Provider=System.Security.Cryptography.CngProvider.MicrosoftSoftwareKeyStorageProvider,
                ExportPolicy=System.Security.Cryptography.CngExportPolicies.None,
                KeyUsage=System.Security.Cryptography.CngKeyUsages.Signing};
            using(var key=System.Security.Cryptography.CngKey.Create(System.Security.Cryptography.CngAlgorithm.ECDsaP256,keyName,options))
            using(var held=new FileStream(lane,FileMode.CreateNew,FileAccess.ReadWrite,FileShare.None))
            using(var stop=new ManualResetEvent(false))
            using(var written=new ManualResetEvent(false)) {
                try {
                    byte[] pub=key.Export(System.Security.Cryptography.CngKeyBlobFormat.EccPublicBlob);
                    string x=BitConverter.ToString(pub,8,32).Replace("-","").ToLowerInvariant();
                    string y=BitConverter.ToString(pub,40,32).Replace("-","").ToLowerInvariant();
                    string name=(endpoint?"VIA-LITE-TEST-PREP-ENDPOINT-":"VIA-LITE-TEST-PREP-SIGNED-")+Guid.NewGuid().ToString("N");
                    long now=DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(),revision;
                    string[] fields={"12345","42","43",session.ToString(CultureInfo.InvariantCulture),"134000000000000000",
                        H('1'),H('2'),H('a'),"1",now.ToString(CultureInfo.InvariantCulture),
                        (now+5000).ToString(CultureInfo.InvariantCulture),"",hash,native,H('9'),
                        "54321","51","52","134000000000000100"};
                    fields=ViaLocalImmediateConsentStore.PrepareObservedFieldsFromStore(root,device,fields,nonce,out revision);
                    string[] request={ViaLocalImmediatePreparationRequestV2.Protocol,H('1'),H('a'),intent[0],intent[1],
                        owner,deviceHash,hash,native,H('9'),pid.ToString(CultureInfo.InvariantCulture),
                        session.ToString(CultureInfo.InvariantCulture),creation.ToString(CultureInfo.InvariantCulture),"0"};
                    byte[] wire=Encoding.ASCII.GetBytes(String.Join("|",request)+"\n");
                    Exception clientError=null;
                    byte[] received=null;
                    using(var server=endpoint?null:ViaLocalStatusIpc.OpenProtectedPipe(name,sid)) {
                        var worker=new Thread(()=>{
                            try {
                                using(var client=new NamedPipeClientStream(".",name,PipeDirection.InOut,PipeOptions.None,TokenImpersonationLevel.Identification))
                                using(var buffer=new MemoryStream()) {
                                    client.Connect(2500);client.Write(wire,0,wire.Length);written.Set();
                                    int lineCount=0;
                                    while(lineCount<34&&buffer.Length<4096) {
                                        int b=client.ReadByte();if(b<0)break;
                                        buffer.WriteByte((byte)b);if(b==10)lineCount++;
                                    }
                                    received=buffer.ToArray();
                                }
                            }catch(Exception e){clientError=e;}
                        });
                        worker.IsBackground=true;worker.Start();
                        var clock=Stopwatch.StartNew();
                        try {
                            if(endpoint) {
                                ViaLocalStatusIpc.ServeRetainedPreparation(stop,()=>true,
                                    sid,session,hash,native,H('9'),owner,deviceHash,0,revision,
                                    lane,held,root,device,fields,nonce,x,y,H('7'),H('8'),H('9'),H('a'),key,keyName,name);
                            } else {
                            var pending=server.BeginWaitForConnection(null,null);
                            ViaLocalStatusIpc.WaitPreviewIo(pending,clock);server.EndWaitForConnection(pending);
                            if(!written.WaitOne(2500))throw new Exception("client write missing");
                            ViaLocalStatusIpc.DeliverAuthenticatedPreparation(server,clock,stop,()=>true,
                                sid,session,hash,native,H('9'),owner,deviceHash,0,revision,
                                lane,held,root,device,fields,nonce,x,y,H('7'),H('8'),H('9'),H('a'),key,keyName);
                            }
                        } finally {if(server!=null)server.Dispose();if(!worker.Join(6500))throw new Exception("positive client did not terminate");}
                    }
                    if(clientError!=null||received==null||received.Length<=129||held.SafeFileHandle.IsClosed)
                        throw new Exception("signed delivery missing",clientError);
                    string[] lines=Encoding.ASCII.GetString(received).Split('\n');
                    if(lines.Length!=35||lines[0]!=ViaLocalImmediatePreparationV2.Protocol||lines[1]!=H('1')||lines[2]!=nonce||
                        lines[29]!=pid.ToString(CultureInfo.InvariantCulture)||lines[30]!=session.ToString(CultureInfo.InvariantCulture)||
                        lines[31]!=creation.ToString(CultureInfo.InvariantCulture)||lines[32]!="0"||lines[34]!="")
                        throw new Exception("signed delivery binding");
                    byte[] canonical=new byte[received.Length-129],signature=new byte[64];
                    Buffer.BlockCopy(received,0,canonical,0,canonical.Length);
                    for(int i=0;i<64;i++)signature[i]=Byte.Parse(lines[33].Substring(2*i,2),NumberStyles.HexNumber,CultureInfo.InvariantCulture);
                    using(var verifier=new System.Security.Cryptography.ECDsaCng(key))
                        if(!verifier.VerifyHash(ViaLocalActionReceiptContract.Digest(canonical),signature))
                            throw new Exception("signed delivery signature");
                    long after;
                    if(ViaLocalImmediateConsentStore.ReadCurrent(root,device,H('a'),intent[0],intent[1],1,hash,native,H('9'),
                        DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(),out after)==null||after!=revision)
                        throw new Exception("delivery consumed consent");
                    Console.WriteLine(endpoint?"PASS PREPARATION_RETAINED_ENDPOINT_SIGNED_DELIVERY":"PASS PREPARATION_SIGNED_PHYSICAL_DELIVERY");
                } finally {key.Delete();}
            }
        } finally {Directory.Delete(root,true);}
    }
#endif
    static void CheckRetainedEndpointRefusals(string sid,string hash,int session)
    {
        string root=Path.Combine(Path.GetTempPath(),"via-preparation-endpoint-"+Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(root);
        try {
            string lane=Path.Combine(root,"fixture.lane-lock");
            using(var held=new FileStream(lane,FileMode.CreateNew,FileAccess.ReadWrite,FileShare.None))
            using(var stop=new ManualResetEvent(false)) {
                foreach(string mode in new[]{"stopped","wrongNative","scopeLost","expired"}) {
                    long now=DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
                    long observed=mode=="expired"?now-6000:now;
                    string[] fields={"12345","42","43",session.ToString(CultureInfo.InvariantCulture),"134000000000000000",
                        H('1'),H('2'),H('a'),"1",observed.ToString(CultureInfo.InvariantCulture),
                        (observed+5000).ToString(CultureInfo.InvariantCulture),H('b'),hash,hash,H('9'),
                        "54321","51","52","134000000000000100"};
                    if(mode=="stopped")stop.Set();else stop.Reset();
                    bool refused=false;
                    try {
                        ViaLocalStatusIpc.ServeRetainedPreparation(stop,()=>mode!="scopeLost",sid,session,hash,
                            mode=="wrongNative"?H('8'):hash,H('9'),H('5'),H('6'),0,1,lane,held,
                            root,"fixture-device",fields,new string('d',32),H('1'),H('2'),H('3'),H('4'),H('5'),H('6'));
                    } catch(InvalidOperationException) {refused=true;}
                    if(!refused||held.SafeFileHandle.IsClosed||Directory.GetDirectories(root).Length!=0)
                        throw new Exception("unsafe retained endpoint: "+mode);
                    Console.WriteLine("PASS PREPARATION_RETAINED_ENDPOINT_"+mode);
                }
            }
        }finally{Directory.Delete(root,true);}
        Console.WriteLine("LITE_NATIVE_RETAINED_ENDPOINT_REFUSAL_PASS=4");
    }
    // Native host admission must not resolve a path relative to the process
    // working directory or a caller-selected network/device namespace.
    static void CheckNativeHostPathBoundary()
    {
        foreach(string value in new[]{@"C:relative",@"\relative",@"/relative",@"\\server\share",@"\\?\C:\fixture","relative",""}) {
            bool refused=false;
            try { ViaImmediateNativeHostPaths.ReadExisting(value,"LITE-HOST-PATH-FIXTURE"); }
            catch(InvalidDataException e) {
                if(e.Message!="IMMEDIATE_HOST_CONTEXT_ARGUMENT")throw;
                refused=true;
            }
            if(!refused)throw new Exception("ambiguous path admitted: "+value);
        }
        Console.WriteLine("LITE_NATIVE_HOST_PATH_REFUSAL_PASS=7");
        string root=Path.Combine(Path.GetTempPath(),"via-lite-host-path-fixture-"+Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(root);
        try {
            File.WriteAllText(Path.Combine(root,"computer.json"),"{\"computer_id\":\"LITE-HOST-PATH-FIXTURE\"}");
            File.WriteAllText(Path.Combine(root,"MEL-Computer-Companion.ps1"),"# fixture only");
            var paths=ViaImmediateNativeHostPaths.ReadExisting(root,"LITE-HOST-PATH-FIXTURE");
            if(paths.MelDirectory!=Path.GetFullPath(root)||paths.ComputerId!="LITE-HOST-PATH-FIXTURE"||
                paths.EnginePath!=Path.Combine(root,"MEL-Computer-Companion.ps1"))
                throw new Exception("valid local host path changed");
            Console.WriteLine("LITE_NATIVE_HOST_LOCAL_PATH_PASS=1");
        } finally {Directory.Delete(root,true);}
    }
    static int Main(string[] args)
    {
        try {
            // Hosted CI may run without an interactive desktop. Only exercise
            // the disposable journal checks in this explicitly selected mode.
            CheckNativeHostPathBoundary();
            if(args.Length==1&&args[0]=="--journal-only") {
                CheckProducerAdmissionHead();
                return 0;
            }
            if(args.Length!=0)throw new ArgumentException("unknown fixture mode");
            using(var self=Process.GetCurrentProcess()) {
                string sid=ViaLocalStatusIpc.ProcessSid(self);
                string hash=ViaLocalStatusIpc.BinaryHash(self.MainModule.FileName);
                int session=self.SessionId;
                long creation=self.StartTime.ToUniversalTime().ToFileTimeUtc();
                if(session<=0)throw new InvalidOperationException("interactive session required");
                foreach(string mode in new[]{"valid","wrongPid","wrongCreation","wrongTarget","wrongClient","wrongHostPin","stopped","scopeLost","truncated","wrongSession","wrongAction","wrongPayload","wrongOwner","wrongDevice","wrongEnginePin","wrongRevision","lateScopeLost","lateStop"}) {
                    string name="VIA-LITE-TEST-PREP-READER-"+Guid.NewGuid().ToString("N");
                    string[] f={ViaLocalImmediatePreparationRequestV2.Protocol,H('1'),H('2'),H('3'),H('4'),H('5'),H('6'),hash,H('8'),H('9'),
                        self.Id.ToString(CultureInfo.InvariantCulture),session.ToString(CultureInfo.InvariantCulture),creation.ToString(CultureInfo.InvariantCulture),"9"};
                    if(mode=="wrongPid")f[10]=(self.Id+1).ToString(CultureInfo.InvariantCulture);
                    if(mode=="wrongCreation")f[12]=(creation+1).ToString(CultureInfo.InvariantCulture);
                    if(mode=="wrongTarget")f[4]=H('a');
                    if(mode=="wrongClient")f[7]=H('b');
                    if(mode=="wrongHostPin")f[8]=H('c');
                    if(mode=="wrongSession")f[11]=(session==Int32.MaxValue?session-1:session+1).ToString(CultureInfo.InvariantCulture);
                    if(mode=="wrongAction")f[2]=H('a');
                    if(mode=="wrongPayload")f[3]=H('a');
                    if(mode=="wrongOwner")f[5]=H('a');
                    if(mode=="wrongDevice")f[6]=H('a');
                    if(mode=="wrongEnginePin")f[9]=H('c');
                    if(mode=="wrongRevision")f[13]="8";
                    byte[] wire=Encoding.ASCII.GetBytes(String.Join("|",f)+(mode=="truncated"?"":"\n"));
                    using(var stop=new ManualResetEvent(false))
                    using(var release=new ManualResetEvent(false))
                    using(var written=new ManualResetEvent(false))
                    using(var server=ViaLocalStatusIpc.OpenProtectedPipe(name,sid)) {
                        Exception clientError=null;
                        var thread=new Thread(()=>{
                            try {
                                using(var client=new NamedPipeClientStream(".",name,PipeDirection.InOut,PipeOptions.None,TokenImpersonationLevel.Identification)) {
                                    client.Connect(2500);client.Write(wire,0,wire.Length);written.Set();
                                    if(mode!="truncated")release.WaitOne(6000);
                                }
                            }catch(Exception e){clientError=e;}
                        });
                        thread.IsBackground=true;thread.Start();
                        var clock=Stopwatch.StartNew();
                        Process peer=null;bool readerReturned=false;bool admitted=false;
                        try {
                            var pending=server.BeginWaitForConnection(null,null);
                            ViaLocalStatusIpc.WaitPreviewIo(pending,clock);
                            server.EndWaitForConnection(pending);
                            if(!written.WaitOne(2500))throw new Exception("client did not deliver fixture");
                            if(mode=="stopped")stop.Set();
                            int scopes=0;
                            try {
                            var q=ViaLocalStatusIpc.ReadAuthenticatedPreparationRequest(server,clock,stop,
                                ()=>{
                                    ++scopes;
                                    if(mode=="lateStop"&&scopes==2*wire.Length+4)stop.Set();
                                    return (mode!="scopeLost"||scopes<5)&&
                                        (mode!="lateScopeLost"||scopes<2*wire.Length+4);
                                },
                                sid,session,hash,H('8'),H('9'),H('2'),H('3'),H('4'),H('5'),H('6'),9,out peer);
                            readerReturned=true;
                            admitted=q!=null&&q.PID==self.Id&&q.Creation==creation&&peer!=null&&peer.Id==self.Id;
                            }catch(Exception e){
                            if(mode=="valid")throw;
                            string expected=(mode=="truncated")?"IMMEDIATE_PREPARATION_FRAME_EOF":
                                (mode=="stopped"||mode=="scopeLost"||mode=="lateScopeLost"||mode=="lateStop")?"IMMEDIATE_PREPARATION_PEER_SCOPE":
                                (mode=="wrongTarget"||mode=="wrongAction"||mode=="wrongPayload"||mode=="wrongOwner"||mode=="wrongDevice"||mode=="wrongRevision")?
                                    "IMMEDIATE_PREPARATION_REQUEST_INTENT":"IMMEDIATE_PREPARATION_REQUEST_PEER";
                            if(e.Message!=expected)throw new Exception("unexpected rejection: "+mode,e);
                            if((mode=="lateScopeLost"||mode=="lateStop")&&scopes!=2*wire.Length+4)
                                throw new Exception("late revocation was not exercised");
                            }
                        }finally{if(peer!=null)peer.Dispose();release.Set();server.Dispose();if(!thread.Join(6500))throw new Exception("client did not terminate");}
                        if(clientError!=null)throw new Exception("fixture client failed: "+mode,clientError);
                        if(mode=="valid"&&!admitted)throw new Exception("valid kernel exchange failed",clientError);
                        if(mode!="valid"&&(readerReturned||peer!=null))throw new Exception("unsafe admission: "+mode);
                        Console.WriteLine("PASS PREPARATION_READER_KERNEL_"+mode);
                    }
                }
                foreach(long head in new[]{0L,2L,Int64.MaxValue-3})
                    if(!ViaLocalActionJournal.IsImmediateAdmissionHead(head))throw new Exception("valid admission head rejected");
                foreach(long head in new[]{-1L,1L,3L,Int64.MaxValue-2,Int64.MaxValue-1,Int64.MaxValue})
                    if(ViaLocalActionJournal.IsImmediateAdmissionHead(head))throw new Exception("invalid admission head admitted");
                Console.WriteLine("PASS IMMEDIATE_ADMISSION_HEAD_BOUNDARIES=9");
                CheckProducerAdmissionHead();
                CheckDeliveryRefusals(sid,hash,session,self.Id,creation);
                CheckRetainedEndpointRefusals(sid,hash,session);
#if LITE_PREPARATION_TEST
                CheckSignedDelivery(sid,hash,session,self.Id,creation);
                CheckSignedDelivery(sid,hash,session,self.Id,creation,true);
#endif
            }
            Console.WriteLine("LITE_NATIVE_PREPARATION_READER_KERNEL_PASS=18");return 0;
        }catch(Exception e){Console.Error.WriteLine(e);return 1;}
    }
}
