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
    static int Main()
    {
        try {
            using(var self=Process.GetCurrentProcess()) {
                string sid=ViaLocalStatusIpc.ProcessSid(self);
                string hash=ViaLocalStatusIpc.BinaryHash(self.MainModule.FileName);
                int session=self.SessionId;
                long creation=self.StartTime.ToUniversalTime().ToFileTimeUtc();
                if(session<=0)throw new InvalidOperationException("interactive session required");
                foreach(string mode in new[]{"valid","wrongPid","wrongCreation","wrongTarget","wrongClient","wrongHostPin","stopped","scopeLost","truncated"}) {
                    string name="VIA-LITE-TEST-PREP-READER-"+Guid.NewGuid().ToString("N");
                    string[] f={ViaLocalImmediatePreparationRequestV2.Protocol,H('1'),H('2'),H('3'),H('4'),H('5'),H('6'),hash,H('8'),H('9'),
                        self.Id.ToString(CultureInfo.InvariantCulture),session.ToString(CultureInfo.InvariantCulture),creation.ToString(CultureInfo.InvariantCulture),"9"};
                    if(mode=="wrongPid")f[10]=(self.Id+1).ToString(CultureInfo.InvariantCulture);
                    if(mode=="wrongCreation")f[12]=(creation+1).ToString(CultureInfo.InvariantCulture);
                    if(mode=="wrongTarget")f[4]=H('a');
                    if(mode=="wrongClient")f[7]=H('b');
                    if(mode=="wrongHostPin")f[8]=H('c');
                    byte[] wire=Encoding.ASCII.GetBytes(String.Join("|",f)+(mode=="truncated"?"":"\n"));
                    using(var stop=new ManualResetEvent(false))
                    using(var release=new ManualResetEvent(false))
                    using(var server=ViaLocalStatusIpc.OpenProtectedPipe(name,sid)) {
                        Exception clientError=null;
                        var thread=new Thread(()=>{
                            try {
                                using(var client=new NamedPipeClientStream(".",name,PipeDirection.InOut,PipeOptions.None,TokenImpersonationLevel.Identification)) {
                                    client.Connect(2500);client.Write(wire,0,wire.Length);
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
                            if(mode=="stopped")stop.Set();
                            try {
                            int scopes=0;
                            var q=ViaLocalStatusIpc.ReadAuthenticatedPreparationRequest(server,clock,stop,
                                ()=>mode!="scopeLost"||++scopes<5,
                                sid,session,hash,H('8'),H('9'),H('2'),H('3'),H('4'),H('5'),H('6'),9,out peer);
                            readerReturned=true;
                            admitted=q!=null&&q.PID==self.Id&&q.Creation==creation&&peer!=null&&peer.Id==self.Id;
                            }catch(Exception e){
                            if(mode=="valid")throw;
                            if(!(e is InvalidOperationException||e is IOException||e is TimeoutException))throw;
                            }
                        }finally{if(peer!=null)peer.Dispose();release.Set();server.Dispose();if(!thread.Join(6500))throw new Exception("client did not terminate");}
                        if(mode=="valid"&&(!admitted||clientError!=null))throw new Exception("valid kernel exchange failed",clientError);
                        if(mode!="valid"&&(readerReturned||peer!=null))throw new Exception("unsafe admission: "+mode);
                        Console.WriteLine("PASS PREPARATION_READER_KERNEL_"+mode);
                    }
                }
            }
            Console.WriteLine("LITE_NATIVE_PREPARATION_READER_KERNEL_PASS=9");return 0;
        }catch(Exception e){Console.Error.WriteLine(e);return 1;}
    }
}
