using System;
using System.Text;
using System.Globalization;
using System.Threading;
using System.Security.Cryptography;
using System.IO;
using System.Security.AccessControl;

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
            // Independent expected wire fixture, not a production signature.
            byte[] mockSig=new byte[64]; for(int i=0;i<mockSig.Length;i++)mockSig[i]=0xab;
            Func<byte[],byte[]> wire=sig=>ViaLocalActionReceiptContract.EncodeTerminalResponse(
                q,H('b'),2,H('c'),H('d'),H('e'),H('f'),9,42,1,H('1'),H('2'),1796820000,sig);
            string expectedWire="{\"protocol\":\"via.companion.local-action-receipt.v1\",\"challenge\":\""+H('a')+
                "\",\"action_id\":\""+H('b')+"\",\"attempt\":2,\"payload_sha256\":\""+H('c')+
                "\",\"target_sha256\":\""+H('d')+"\",\"context_sha256\":\""+H('e')+
                "\",\"outcome\":\"TERMINAL_DURABLE\",\"never_admitted\":false,\"evidence_sha256\":\""+H('f')+
                "\",\"revision\":9,\"pid\":42,\"session\":1,\"native_sha256\":\""+H('1')+
                "\",\"engine_sha256\":\""+H('2')+"\",\"mode\":\"LOCAL_ONLY\",\"issued_unix\":1796820000,\"signature\":\""+
                "abababababababababababababababababababababababababababababababababababababababababababababababababababababababababababababababab"+"\"}\n";
            Check(Encoding.ASCII.GetString(wire(mockSig))==expectedWire,"EXACT_18_FIELD_RESPONSE_WIRE");
            Reject(()=>wire(null),"RESPONSE_NO_SIGNATURE");
            Reject(()=>wire(new byte[63]),"RESPONSE_TRUNCATED_SIGNATURE");
            Reject(()=>wire(new byte[70]),"RESPONSE_NON_P1363_LENGTH");
            Reject(()=>ViaLocalActionReceiptContract.EncodeTerminalResponse(q,H('3'),2,H('c'),H('d'),H('e'),H('f'),9,42,1,H('1'),H('2'),1796820000,mockSig),"RESPONSE_ACTION_BINDING");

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
            // Independent proposed owner consent vectors, no physical grant.
            var grant=new ViaLocalActionReceiptContract.LocalConsent(H('4'),H('5'),H('6'),H('a'),1,
                "18820c410fd4e8818af1ec0ad40c05b31575eb1952f13e7ce4bb2c4dc2bae3cc",
                "055f2f29464da24f8696e9467dca608801f185a59b1c8b527c6d1cf892dffa68",
                H('c'),7,1796820030000,1796819990000,1796820020000,H('e'),H('f'),H('3'),8);
            Check(BitConverter.ToString(ViaLocalActionReceiptContract.Digest(grant.ApprovalBytes())).Replace("-","").ToLowerInvariant()==
                "f23ac69789193364c4547d6e775900c37d7099c12f79a663c7c64bef19249361","LOCAL_CONSENT_APPROVAL_VECTOR");
            Check(BitConverter.ToString(ViaLocalActionReceiptContract.Digest(grant.BindNonce(new string('b',32),1796820000000,1796820005000))).Replace("-","").ToLowerInvariant()==
                "e1c8bfa12f02d27898a12fa4ce8190fdc02c2128abd7eb2a100500f43387707c","LOCAL_CONSENT_NONCE_VECTOR");
            Reject(()=>grant.BindNonce(new string('b',32),1796820019000,1796820020001),"LOCAL_CONSENT_CANNOT_EXTEND_APPROVAL");
            Reject(()=>grant.BindNonce(new string('b',32),1796820000000,1796820005001),"LOCAL_CONSENT_CANNOT_EXTEND_PREFLIGHT");
            Reject(()=>grant.BindNonce(new string('0',32),1796820000000,1796820005000),"LOCAL_CONSENT_ZERO_NONCE");
            // Actual persisted Windows CNG keys in isolated CI only. Random
            // fixture names never create or change the real owner key.
            string fixtureName="VIA.Receipt.Fixture."+Guid.NewGuid().ToString("N");
            var parameters=new CngKeyCreationParameters{Provider=CngProvider.MicrosoftSoftwareKeyStorageProvider,ExportPolicy=CngExportPolicies.None,KeyUsage=CngKeyUsages.Signing};
            using(var fixture=CngKey.Create(CngAlgorithm.ECDsaP256,fixtureName,parameters)) {
                try {
                    byte[] pub=fixture.Export(CngKeyBlobFormat.EccPublicBlob);
                    string x=BitConverter.ToString(pub,8,32).Replace("-","").ToLowerInvariant();
                    string y=BitConverter.ToString(pub,40,32).Replace("-","").ToLowerInvariant();
                    string sx=x==H('1')?H('2'):H('1'),sy=H('3');
                    ViaLocalActionReceiptContract.ValidateKey(fixture,fixtureName,x,y,sx,sy);
                    Check(true,"RECEIPT_KEY_NONEXPORTABLE_USER_P256_PINNED");
                    Reject(()=>ViaLocalActionReceiptContract.ValidateKey(fixture,fixtureName,x,y,x,y),"STATUS_ACTION_PUBLIC_KEY_REUSE_REFUSED");
                    Reject(()=>ViaLocalActionReceiptContract.ValidateKey(fixture,ViaLocalActionReceiptContract.StatusKeyName,x,y,sx,sy),"STATUS_KEY_NAME_REFUSED");
                    Reject(()=>ViaLocalActionReceiptContract.ValidateKey(fixture,fixtureName+"-wrong",x,y,sx,sy),"WRONG_KEY_NAME_REFUSED");
                    Reject(()=>ViaLocalActionReceiptContract.ValidateKey(fixture,fixtureName,sx,y,sx,sy),"WRONG_PUBLIC_PIN_REFUSED");
                    Reject(()=>ViaLocalActionReceiptContract.OpenPinnedReceiptKey(x,y,x,y),"DISTINCT_PINS_REQUIRED_BEFORE_KEY_OPEN");
                    using(var ephemeral=CngKey.Create(CngAlgorithm.ECDsaP256))
                        Reject(()=>ViaLocalActionReceiptContract.ValidateKey(ephemeral,fixtureName,x,y,sx,sy),"EPHEMERAL_KEY_REFUSED");
                    // Actual CNG + public ACL, isolated fixture names only.
                    string provisionName=fixtureName+"-action";
                    string directory=Path.Combine(Path.GetTempPath(),"VIA-key-fixture-"+Guid.NewGuid().ToString("N"));
                    Directory.CreateDirectory(directory);
                    try {
                        string publicPath=ViaLocalActionReceiptContract.ProvisionNewKey(directory,provisionName,fixture,fixtureName,H('4'),x,y);
                        string publicJson=File.ReadAllText(publicPath);
                        using(var provisioned=CngKey.Open(provisionName)) {
                            byte[] p=provisioned.Export(CngKeyBlobFormat.EccPublicBlob);
                            string px=BitConverter.ToString(p,8,32).Replace("-","").ToLowerInvariant();
                            string py=BitConverter.ToString(p,40,32).Replace("-","").ToLowerInvariant();
                            ViaLocalActionReceiptContract.ValidateKey(provisioned,provisionName,px,py,x,y);
                            Check(publicJson.Contains("\"x\":\""+px+"\"")&&publicJson.Contains("\"y\":\""+py+"\"")&&
                                publicJson.Contains("\"client_sha256\":\""+H('4')+"\""),"PROVISION_PUBLIC_PINS_MATCH_ACTUAL_KEY");
                            using(var approved=ViaLocalActionReceiptContract.OpenApprovedPublicFile(directory,H('4'),px,py,x,y))
                                Check(approved.Length==Encoding.ASCII.GetByteCount(publicJson),"APPROVED_PUBLIC_FILE_AND_ACL");
                            bool mismatch=false;
                            try { using(var wrong=ViaLocalActionReceiptContract.OpenApprovedPublicFile(directory,H('5'),px,py,x,y)) {} }
                            catch(IOException) { mismatch=true; }
                            Check(mismatch,"PUBLIC_FILE_CANNOT_APPROVE_DIFFERENT_CLIENT");

                            // Isolated third-purpose CNG fixture, never the real key.
                            string attestName=fixtureName+"-attestation";
                            string attestPath=Path.Combine(directory,ViaLocalActionReceiptContract.AttestationPublicFileName);
                            try {
                                Reject(()=>ViaLocalActionReceiptContract.ProvisionNewAttestationKey(directory,
                                    provisionName,provisioned,provisionName,fixture,fixtureName,H('4'),px,py,x,y),
                                    "ATTESTATION_PROVISION_RECEIPT_NAME_REFUSED");
                                Check(!File.Exists(attestPath),"ATTESTATION_INVALID_PROVISION_NO_WRITE");
                                string resultPath=ViaLocalActionReceiptContract.ProvisionNewAttestationKey(directory,
                                    attestName,provisioned,provisionName,fixture,fixtureName,H('4'),px,py,x,y);
                                string attestJson=File.ReadAllText(resultPath);
                                using(var attestation=CngKey.Open(attestName)) {
                                    byte[] ap=attestation.Export(CngKeyBlobFormat.EccPublicBlob);
                                    string ax=BitConverter.ToString(ap,8,32).Replace("-","").ToLowerInvariant();
                                    string ay=BitConverter.ToString(ap,40,32).Replace("-","").ToLowerInvariant();
                                    ViaLocalActionReceiptContract.ValidateAttestationKey(attestation,attestName,ax,ay,px,py,x,y);
                                    Check(resultPath==attestPath&&attestJson.Contains("\"x\":\""+ax+"\"")&&
                                        attestJson.Contains("\"y\":\""+ay+"\"")&&
                                        attestJson.Contains("\"receipt_x\":\""+px+"\"")&&
                                        attestJson.Contains("\"status_x\":\""+x+"\"")&&
                                        attestJson.Contains("\"client_sha256\":\""+H('4')+"\""),
                                        "ATTESTATION_PROVISION_EXACT_INDEPENDENT_PINS");
                                }
                                Check(File.GetAccessControl(attestPath).AreAccessRulesProtected,
                                    "ATTESTATION_PROVISION_PUBLIC_ACL_PROTECTED");
                                bool attestRefused=false;
                                try { ViaLocalActionReceiptContract.ProvisionNewAttestationKey(directory,
                                    attestName,provisioned,provisionName,fixture,fixtureName,H('4'),px,py,x,y); }
                                catch(IOException) { attestRefused=true; }
                                Check(attestRefused&&File.ReadAllText(attestPath)==attestJson,
                                    "ATTESTATION_PROVISION_NO_REPLACEMENT");
                                File.Delete(attestPath); // fixture fault injection only
                                attestRefused=false;
                                try { ViaLocalActionReceiptContract.ProvisionNewAttestationKey(directory,
                                    attestName,provisioned,provisionName,fixture,fixtureName,H('4'),px,py,x,y); }
                                catch(IOException) { attestRefused=true; }
                                Check(attestRefused&&!File.Exists(attestPath)&&CngKey.Exists(attestName),
                                    "ATTESTATION_PROVISION_ORPHAN_REFUSED");
                            } finally {
                                if(CngKey.Exists(attestName))using(var cleanup=CngKey.Open(attestName))cleanup.Delete();
                                if(File.Exists(attestPath))File.Delete(attestPath);
                            }


                        }
                        Check(File.GetAccessControl(publicPath).AreAccessRulesProtected,"PROVISION_PUBLIC_ACL_NOT_INHERITED");
                        bool refused=false;
                        try { ViaLocalActionReceiptContract.ProvisionNewKey(directory,provisionName,fixture,fixtureName,H('4'),x,y); }
                        catch(IOException) { refused=true; }
                        Check(refused&&File.ReadAllText(publicPath)==publicJson,"PROVISION_NO_PIN_REPLACEMENT");
                        File.Delete(publicPath); // isolated fault-injection only
                        refused=false;
                        try { ViaLocalActionReceiptContract.ProvisionNewKey(directory,provisionName,fixture,fixtureName,H('4'),x,y); }
                        catch(IOException) { refused=true; }
                        Check(refused&&!File.Exists(publicPath)&&CngKey.Exists(provisionName),"PROVISION_ORPHAN_KEY_REFUSED");
                    } finally {
                        if(CngKey.Exists(provisionName))using(var cleanup=CngKey.Open(provisionName))cleanup.Delete();
                        Directory.Delete(directory,true);
                    }
                    // Interop primitive only: synthetic receipt digest, no
                    // production signer or verified native terminal authority.
                    byte[] signature;
                    using(var signer=new ECDsaCng(fixture)) signature=signer.SignHash(ViaLocalActionReceiptContract.Digest(bytes));
                    using(var publicKey=CngKey.Import(pub,CngKeyBlobFormat.EccPublicBlob))
                    using(var verifier=new ECDsaCng(publicKey)) {
                        Check(signature.Length==64&&verifier.VerifyHash(ViaLocalActionReceiptContract.Digest(bytes),signature),"P1363_SYNTHETIC_RECEIPT_SIGNATURE");
                        byte[] altered=(byte[])bytes.Clone();altered[0]^=1;
                        Check(!verifier.VerifyHash(ViaLocalActionReceiptContract.Digest(altered),signature),"ALTERED_RECEIPT_SIGNATURE_REJECTED");
                    }
                } finally { fixture.Delete(); }
            }
            Console.WriteLine("LOCAL_RECEIPT_CODEC_CONTRACT_PASS="+checks);
            return 0;
        } catch(Exception e) { Console.Error.WriteLine(e); return 1; }
    }
}
