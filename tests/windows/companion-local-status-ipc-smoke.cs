using System;
using System.IO;
using System.IO.Pipes;
using System.Text;
using System.Diagnostics;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Collections.Generic;
using System.Web.Script.Serialization;
using System.Threading;

internal static class ViaLocalStatusIpcSmoke
{
    static volatile string state="READY";
    static string Hex(byte[] b){return BitConverter.ToString(b).Replace("-","").ToLowerInvariant();}
    static byte[] Unhex(string s){var b=new byte[s.Length/2];for(int i=0;i<b.Length;i++)b[i]=Convert.ToByte(s.Substring(i*2,2),16);return b;}
    static void Check(bool valid,string error){if(!valid)throw new Exception(error);}
    static string Exchange(string pipeName,string request)
    {
        using(var pipe=new NamedPipeClientStream(".",pipeName,PipeDirection.InOut,PipeOptions.Asynchronous,TokenImpersonationLevel.Impersonation)){
            pipe.Connect(5000);
            byte[] data=Encoding.ASCII.GetBytes(request+"\n");
            pipe.Write(data,0,data.Length);pipe.Flush();
            using(var reader=new StreamReader(pipe,Encoding.ASCII)){
                var task=reader.ReadLineAsync();
                if(!task.Wait(9500))throw new TimeoutException("SMOKE_READ_TIMEOUT");
                return task.Result;
            }
        }
    }
    static string Request(char c){return "{\"challenge\":\""+new string(c,64)+"\"}";}
    static void Verify(string raw,char nonce,string expected,CngKey publicKey)
    {
        Check(raw!=null,"NO_SIGNED_REPLY");
        var d=new JavaScriptSerializer().Deserialize<Dictionary<string,object>>(raw);
        Check(d.Count==9,"FIELD_COUNT");
        string challenge=new string(nonce,64);
        Check((string)d["protocol"]=="via.companion.local-status.v1"&&(string)d["challenge"]==challenge,"CONTRACT_OR_CHALLENGE");
        Check(Convert.ToInt32(d["pid"])==Process.GetCurrentProcess().Id&&Convert.ToInt32(d["session"])==Process.GetCurrentProcess().SessionId,"PROCESS_SESSION");
        Check((string)d["engine_version"]=="1.5.43"&&(string)d["mode"]=="LOCAL_ONLY"&&(string)d["state"]==expected,"STATE");
        long issued=Convert.ToInt64(d["issued_unix"]);long now=DateTimeOffset.UtcNow.ToUnixTimeSeconds();
        Check(now>=issued&&now-issued<10,"FRESHNESS");
        string canonical=String.Join("\n",new[]{"via.companion.local-status.v1",challenge,Convert.ToString(d["pid"],System.Globalization.CultureInfo.InvariantCulture),Convert.ToString(d["session"],System.Globalization.CultureInfo.InvariantCulture),"1.5.43","LOCAL_ONLY",expected,issued.ToString(System.Globalization.CultureInfo.InvariantCulture)})+"\n";
        byte[] sig=Unhex((string)d["signature"]);Check(sig.Length==64,"P1363_LENGTH");
        using(var sha=SHA256.Create())using(var verifier=new ECDsaCng(publicKey)){
            var digest=sha.ComputeHash(Encoding.ASCII.GetBytes(canonical));
            Check(verifier.VerifyHash(digest,sig),"SIGNATURE_INVALID");
            digest[0]^=1;Check(!verifier.VerifyHash(digest,sig),"ALTERED_DIGEST_ACCEPTED");
        }
    }
    public static int Main()
    {
        try{
            string hash;using(var sha=SHA256.Create())using(var file=File.OpenRead(Process.GetCurrentProcess().MainModule.FileName))hash=Hex(sha.ComputeHash(file));
            string name="VIA.Companion.LocalStatus.test."+Guid.NewGuid().ToString("N");
            using(var key=CngKey.Create(CngAlgorithm.ECDsaP256))using(var pub=CngKey.Import(key.Export(CngKeyBlobFormat.EccPublicBlob),CngKeyBlobFormat.EccPublicBlob)){
                if(Process.GetCurrentProcess().SessionId==0){
                    bool denied=false;try{using(var invalid=new ViaLocalStatusIpc(name,hash,key,()=>new[]{"1.5.43","READY"})){}}
                    catch(InvalidOperationException){denied=true;}
                    Check(denied,"SESSION_ZERO_ACCEPTED");Console.WriteLine("SESSION_ZERO_DENIED; INTERACTIVE_IPC_NOT_EXERCISED");return 0;
                }
                using(var server=new ViaLocalStatusIpc(name,hash,key,()=>new[]{"1.5.43",state})){
                    server.Start();
                    Verify(Exchange(name,Request('a')),'a',"READY",pub);
                    Check(Exchange(name,Request('a'))==null,"REPLAY_ACCEPTED");
                    Check(Exchange(name,"{\"challenge\":\""+new string('b',64)+"\",\"action\":\"click\"}")==null,"ACTION_ACCEPTED");
                    Check(Exchange(name,"{\"challenge\":\""+new string('b',64)+"\",\"challenge\":\""+new string('c',64)+"\"}")==null,"DUPLICATE_FIELD_ACCEPTED");
                    state="STOPPED";Verify(Exchange(name,Request('d')),'d',"STOPPED",pub);
                    state="UNAVAILABLE";Verify(Exchange(name,Request('e')),'e',"UNAVAILABLE",pub);
                }
            }
            using(var key2=CngKey.Create(CngAlgorithm.ECDsaP256))
            using(var server2=new ViaLocalStatusIpc(name,new string('0',64),key2,()=>new[]{"1.5.43","READY"})){
                server2.Start();Check(Exchange(name,Request('f'))==null,"UNAPPROVED_CLIENT_ACCEPTED");
            }
            Console.WriteLine("IPC_INTERACTIVE_SMOKE_OK: READY, STOPPED, UNAVAILABLE, P1363, replay, action, duplicate field, client pin");return 0;
        }catch(Exception e){Console.Error.WriteLine(e);return 1;}
    }
}
