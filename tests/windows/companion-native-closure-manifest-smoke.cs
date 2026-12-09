using System;
using System.Collections.Generic;
using System.Globalization;
using System.Text;
using System.Threading;

internal static class ViaNativeClosureManifestSmoke
{
    static int checks;
    static readonly string Slot = new string('a',64);
    static readonly ViaNativeClosureManifest.Entry Generic = new ViaNativeClosureManifest.Entry(
        "generic","12345678-1234-1234-1234-123456789abc","ACKED_FAILURE",new string('b',64));
    static readonly ViaNativeClosureManifest.Entry Signed = new ViaNativeClosureManifest.Entry(
        "signed",new string('c',32),"CANCELLED_BEFORE_EXECUTION",new string('d',64));
    static void Check(bool value, string name)
    { if (!value) throw new Exception(name); checks++; }
    static void Reject(Action operation, string name)
    { try { operation(); } catch (ArgumentException) { checks++; return; } throw new Exception(name); }
    static string Digest(params ViaNativeClosureManifest.Entry[] entries)
    { return ViaNativeClosureManifest.Sha256Hex(ViaNativeClosureManifest.Encode(Slot,"companion",7,19,entries)); }
    static ViaNativeClosureManifest.Entry Entry(string lane, string id, string outcome, string hash)
    { return new ViaNativeClosureManifest.Entry(lane,id,outcome,hash); }
    static int Main()
    {
        try {
            string expected = "b0a24546338fa78537b9fca142c1c353fb3b8ffbef8bf2cc2feb68c75ad58910";
            Check(Digest(Generic,Signed)==expected,"golden SHA256");
            Check(Digest(Signed,Generic)==expected,"order independence");
            CultureInfo old = Thread.CurrentThread.CurrentCulture;
            try {
                Thread.CurrentThread.CurrentCulture = CultureInfo.GetCultureInfo("ar-SA");
                Check(Digest(Generic,Signed)==expected,"culture independence");
            } finally { Thread.CurrentThread.CurrentCulture = old; }
            var entries = new[]{Generic,Signed};
            Check(ViaNativeClosureManifest.Sha256Hex(ViaNativeClosureManifest.Encode(Slot,"companion",8,19,entries))!=expected,"generation binding");
            Check(ViaNativeClosureManifest.Sha256Hex(ViaNativeClosureManifest.Encode(Slot,"companion",7,20,entries))!=expected,"revision binding");
            Check(ViaNativeClosureManifest.Sha256Hex(ViaNativeClosureManifest.Encode(Slot,"lite",7,19,entries))!=expected,"mission binding");
            Check(ViaNativeClosureManifest.Sha256Hex(ViaNativeClosureManifest.Encode(new string('f',64),"companion",7,19,entries))!=expected,"slot binding");
            Check(Digest(Entry(Generic.Lane,Generic.RequestId,"ACKED_SUCCESS",Generic.EvidenceSha256),Signed)!=expected,"outcome binding");
            Check(Digest(Entry(Generic.Lane,Generic.RequestId,Generic.Outcome,new string('e',64)),Signed)!=expected,"evidence binding");
            Reject(()=>Digest(Generic,Generic),"duplicate");
            Reject(()=>Digest(Entry("signed",new string('c',32),"UNCERTAIN",new string('d',64))),"uncertain");
            Reject(()=>Digest(Entry("signed",new string('c',32),"LEGACY_UNBOUND",new string('d',64))),"legacy");
            Reject(()=>Digest(Entry("signed",new string('C',32),Signed.Outcome,Signed.EvidenceSha256)),"uppercase");
            Reject(()=>Digest(Entry("signed",new string('c',32),Signed.Outcome,"abc")),"invalid digest");
            Reject(()=>Digest(Entry("generic","not-a-guid",Generic.Outcome,Generic.EvidenceSha256)),"invalid generic id");
            Reject(()=>Digest(Entry("other",Signed.RequestId,Signed.Outcome,Signed.EvidenceSha256)),"unknown lane");
            Reject(()=>Digest(new ViaNativeClosureManifest.Entry[]{null}),"null entry");
            Reject(()=>ViaNativeClosureManifest.Encode(Slot,"companion",0,19,entries),"invalid generation");
            Reject(()=>ViaNativeClosureManifest.Encode(Slot,"companion",7,0,entries),"invalid revision");
            Reject(()=>ViaNativeClosureManifest.Encode(Slot,"unknown",7,19,entries),"invalid mission");
            Reject(()=>ViaNativeClosureManifest.Encode(Slot,"companion",7,19,null),"null inventory");
            var many = new List<ViaNativeClosureManifest.Entry>();
            for(int i=0;i<=ViaNativeClosureManifest.MaxEntries;i++)
                many.Add(Entry("signed",i.ToString("x32",CultureInfo.InvariantCulture),Signed.Outcome,Signed.EvidenceSha256));
            Reject(()=>ViaNativeClosureManifest.Encode(Slot,"companion",7,19,many),"inventory cap");
            Check(Encoding.ASCII.GetString(ViaNativeClosureManifest.Encode(Slot,"companion",7,19,new ViaNativeClosureManifest.Entry[0])).EndsWith("\n0\n",StringComparison.Ordinal),"empty encoding, not proof");
            Console.WriteLine("MANIFEST_CONTRACT_CHECKS="+checks);
            return 0;
        } catch(Exception ex) { Console.Error.WriteLine(ex); return 1; }
    }
}
