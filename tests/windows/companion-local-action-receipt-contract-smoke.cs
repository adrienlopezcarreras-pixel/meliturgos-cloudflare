using System;
using System.Text;
using System.Globalization;
using System.Threading;

internal static class ViaLocalActionReceiptContractSmoke
{
    static int checks;
    static string H(char c) { return new string(c,64); }
    static void Check(bool ok,string name)
    { if(!ok)throw new Exception(name); checks++; Console.WriteLine("PASS "+name); }
    static void Reject(Action action,string name)
    { try { action(); } catch(FormatException) { Check(true,name);return; } catch(ArgumentException) { Check(true,name);return; } throw new Exception(name); }
    static byte[] Frame(string s) { return Encoding.ASCII.GetBytes(s); }
    static string Query()
    {
        return "{\"protocol\":\"via.companion.local-action-receipt-query.v1\",\"challenge\":\""+H('a')+"\",\"action_id\":\""+H('b')+"\",\"attempt\":2,\"payload_sha256\":\""+H('c')+"\",\"target_sha256\":\""+H('d')+"\",\"context_sha256\":\""+H('e')+"\"}\n";
    }
    static byte[] Terminal(ViaLocalActionReceiptContract.Query q, string id, int attempt,string payload,string target,string context,string evidence,long revision,int pid,int session,string native,string engine,long issued)
    { return ViaLocalActionReceiptContract.CanonicalTerminal(q,id,attempt,payload,target,context,evidence,revision,pid,session,native,engine,issued); }
    public static int Main()
    {
        try {
            var json=Query();
            var q=ViaLocalActionReceiptContract.ParseQuery(Frame(json));
            Check(q.ActionId==H('b')&&q.Attempt==2&&q.Challenge==H('a')&&q.PayloadHash==H('c')&&q.TargetHash==H('d')&&q.ContextHash==H('e'),"EXACT_QUERY");
            var shuffled="{\"attempt\":2,"+json.Substring(1).Replace("\"attempt\":2,","");
            Check(ViaLocalActionReceiptContract.ParseQuery(Frame(shuffled)).ActionId==q.ActionId,"FIELD_ORDER_INDEPENDENT");
            Reject(()=>ViaLocalActionReceiptContract.ParseQuery(Frame(json.TrimEnd('\n'))),"NO_LF");
            Reject(()=>ViaLocalActionReceiptContract.ParseQuery(Frame(json.Replace("\n","\r\n"))),"CRLF");
            Reject(()=>ViaLocalActionReceiptContract.ParseQuery(Frame(json+"\n")),"DOUBLE_FRAME");
            Reject(()=>ViaLocalActionReceiptContract.ParseQuery(Frame(new string(' ',4096)+json)),"OVERSIZE");
            Reject(()=>ViaLocalActionReceiptContract.ParseQuery(Frame(json.Replace("\"attempt\":2","\"attempt\":2,\"attempt\":2"))),"DUPLICATE");
            Reject(()=>ViaLocalActionReceiptContract.ParseQuery(Frame(json.Replace("\"attempt\":2","\"attempt\":2,\"action\":\"windows.input.click\""))),"ACTION_IN_QUERY");
            Reject(()=>ViaLocalActionReceiptContract.ParseQuery(Frame(json.Replace("\"attempt\":2,",""))),"MISSING_ATTEMPT");
            Reject(()=>ViaLocalActionReceiptContract.ParseQuery(Frame(json.Replace("\"attempt\":2","\"attempt\":\"2\""))),"ATTEMPT_STRING");
            Reject(()=>ViaLocalActionReceiptContract.ParseQuery(Frame(json.Replace("\"attempt\":2","\"attempt\":02"))),"LEADING_ZERO");
            Reject(()=>ViaLocalActionReceiptContract.ParseQuery(Frame(json.Replace("\"attempt\":2","\"attempt\":0"))),"ATTEMPT_ZERO");
            Reject(()=>ViaLocalActionReceiptContract.ParseQuery(Frame(json.Replace("\"attempt\":2","\"attempt\":5"))),"ATTEMPT_OUT_OF_RANGE");
            Reject(()=>ViaLocalActionReceiptContract.ParseQuery(Frame(json.Replace("\"attempt\":2","\"attempt\":999999999999999"))),"ATTEMPT_OVERFLOW");
            Reject(()=>ViaLocalActionReceiptContract.ParseQuery(Frame(json.Replace(H('a'),H('A')))),"UPPERCASE_HASH");
            Reject(()=>ViaLocalActionReceiptContract.ParseQuery(Frame(json.Replace(H('c'),"\\u0063"+new string('c',63)))),"ESCAPED_HASH");
            Reject(()=>ViaLocalActionReceiptContract.ParseQuery(Frame(json.Replace("receipt-query.v1","receipt-query.v2"))),"PROTOCOL_MISMATCH");
            var nonAscii=Frame(json); nonAscii[1]=0xef;
            Reject(()=>ViaLocalActionReceiptContract.ParseQuery(nonAscii),"NON_ASCII");
            var bytes=Terminal(q,H('b'),2,H('c'),H('d'),H('e'),H('f'),9,42,1,H('1'),H('2'),1796820000);
            string expected="via.companion.local-action-receipt.v1\n"+H('a')+"\n"+H('b')+"\n2\n"+H('c')+"\n"+H('d')+"\n"+H('e')+"\nTERMINAL_DURABLE\nfalse\n"+H('f')+"\n9\n42\n1\n"+H('1')+"\n"+H('2')+"\nLOCAL_ONLY\n1796820000\n";
            Check(Encoding.ASCII.GetString(bytes)==expected,"CANONICAL_TERMINAL_17_FIELDS");
            string digest=BitConverter.ToString(ViaLocalActionReceiptContract.Digest(bytes)).Replace("-","").ToLowerInvariant();
            Check(digest=="87730fe6750688d0a843bc72d50281ef39507c9fe61aa261bc12f0021cd1f984","INDEPENDENT_PYTHON_SHA256_VECTOR");
            Console.WriteLine("CANONICAL_TERMINAL_SHA256="+digest);
            var prior=Thread.CurrentThread.CurrentCulture;
            try {
                Thread.CurrentThread.CurrentCulture=new CultureInfo("ar-SA");
                Check(Encoding.ASCII.GetString(Terminal(q,H('b'),2,H('c'),H('d'),H('e'),H('f'),9,42,1,H('1'),H('2'),1796820000))==expected,"CULTURE_INDEPENDENT");
            } finally { Thread.CurrentThread.CurrentCulture=prior; }
            Reject(()=>Terminal(q,H('3'),2,H('c'),H('d'),H('e'),H('f'),9,42,1,H('1'),H('2'),1796820000),"ACTION_MISMATCH");
            Reject(()=>Terminal(q,H('b'),1,H('c'),H('d'),H('e'),H('f'),9,42,1,H('1'),H('2'),1796820000),"ATTEMPT_MISMATCH");
            Reject(()=>Terminal(q,H('b'),2,H('3'),H('d'),H('e'),H('f'),9,42,1,H('1'),H('2'),1796820000),"PAYLOAD_MISMATCH");
            Reject(()=>Terminal(q,H('b'),2,H('c'),H('3'),H('e'),H('f'),9,42,1,H('1'),H('2'),1796820000),"TARGET_MISMATCH");
            Reject(()=>Terminal(q,H('b'),2,H('c'),H('d'),H('3'),H('f'),9,42,1,H('1'),H('2'),1796820000),"CONTEXT_MISMATCH");
            Reject(()=>Terminal(q,H('b'),2,H('c'),H('d'),H('e'),null,9,42,1,H('1'),H('2'),1796820000),"MISSING_EVIDENCE");
            Reject(()=>Terminal(q,H('b'),2,H('c'),H('d'),H('e'),H('f'),0,42,1,H('1'),H('2'),1796820000),"INVALID_REVISION");
            Reject(()=>Terminal(q,H('b'),2,H('c'),H('d'),H('e'),H('f'),9,0,1,H('1'),H('2'),1796820000),"INVALID_PID");
            Reject(()=>Terminal(q,H('b'),2,H('c'),H('d'),H('e'),H('f'),9,42,0,H('1'),H('2'),1796820000),"SESSION_ZERO");
            Reject(()=>Terminal(q,H('b'),2,H('c'),H('d'),H('e'),H('f'),9,42,1,"bad",H('2'),1796820000),"NATIVE_HASH_INVALID");
            Reject(()=>Terminal(q,H('b'),2,H('c'),H('d'),H('e'),H('f'),9,42,1,H('1'),"bad",1796820000),"ENGINE_HASH_INVALID");
            Reject(()=>Terminal(q,H('b'),2,H('c'),H('d'),H('e'),H('f'),9,42,1,H('1'),H('2'),0),"ISSUED_INVALID");
            Console.WriteLine("LOCAL_RECEIPT_CODEC_CONTRACT_PASS="+checks);
            return 0;
        } catch(Exception e) { Console.Error.WriteLine(e); return 1; }
    }
}
