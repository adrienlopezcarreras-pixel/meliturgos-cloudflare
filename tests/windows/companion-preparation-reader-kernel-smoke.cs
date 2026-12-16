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
    static int Main()
    {
        try {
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
                CheckDeliveryRefusals(sid,hash,session,self.Id,creation);
            }
            Console.WriteLine("LITE_NATIVE_PREPARATION_READER_KERNEL_PASS=18");return 0;
        }catch(Exception e){Console.Error.WriteLine(e);return 1;}
    }
}
