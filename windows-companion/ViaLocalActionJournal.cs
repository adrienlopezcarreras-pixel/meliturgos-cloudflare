using System;
using System.IO;
using System.Globalization;
using System.Security.Cryptography;
using System.Text;

// Storage component for the future native producer. NOT an execution grant,
// an IPC listener, a revision allocator, or an authority for terminal outcomes.
// Writes require the trusted engine's already-held shared lane-lock handle.
// The caller must independently verify action authorization and terminal
// evidence, allocate global durable revisions, and provision a protected
// directory; this class never infers success/non-admission from file absence.
internal sealed class ViaLocalActionJournal
{
    const string AdmissionSchema = "via.local-action-intent.v1";
    const string TerminalSchema = "via.local-action-terminal.v1";
    const string NonceSchema = "via.local-action-nonce.v1";
    const int MaxEvidence = 65536, MaxRecord = 131072;
    static readonly CultureInfo Inv = CultureInfo.InvariantCulture;
    readonly string root, laneLock, storeIdentity;

    internal ViaLocalActionJournal(string existingProtectedDirectory,string existingLaneLock,string approvedStoreIdentity)
    {
        if(String.IsNullOrEmpty(existingProtectedDirectory)||!Path.IsPathRooted(existingProtectedDirectory)||
           String.IsNullOrEmpty(existingLaneLock)||!Path.IsPathRooted(existingLaneLock))
            throw new ArgumentException("LOCAL_JOURNAL_PATH");
        // The trusted adapter must provision and pin this independent identity.
        // Never derive it from a candidate receipt or silently recreate it.
        if(!Hex(approvedStoreIdentity,64))throw new ArgumentException("LOCAL_JOURNAL_STORE_IDENTITY");
        storeIdentity=approvedStoreIdentity;
        root=Path.GetFullPath(existingProtectedDirectory);
        laneLock=Path.GetFullPath(existingLaneLock);
        CheckDirectory(root);
        CheckDirectory(Path.GetDirectoryName(laneLock));
    }
    static void CheckDirectory(string directory)
    {
        string drive=Path.GetPathRoot(directory);
        if(String.IsNullOrEmpty(drive)||drive.Length!=3||drive[1]!=':'||
           drive[2]!=Path.DirectorySeparatorChar||new DriveInfo(drive).DriveType!=DriveType.Fixed)
            throw new IOException("LOCAL_JOURNAL_FIXED_DISK_REQUIRED");
        for(DirectoryInfo d=new DirectoryInfo(directory);d!=null;d=d.Parent)
            if(!d.Exists||(d.Attributes&FileAttributes.ReparsePoint)!=0)
                throw new IOException("LOCAL_JOURNAL_DIRECTORY_UNAVAILABLE");
    }
    static bool Hex(string value,int length)
    {
        if(value==null||value.Length!=length)return false;
        foreach(char c in value)if(!((c>='0'&&c<='9')||(c>='a'&&c<='f')))return false;
        return true;
    }
    static string Hash(byte[] value)
    { using(var sha=SHA256.Create())return BitConverter.ToString(sha.ComputeHash(value)).Replace("-","").ToLowerInvariant(); }
    static byte[] Ascii(string value) { return Encoding.ASCII.GetBytes(value); }
    static string Decode(byte[] value)
    {
        foreach(byte b in value)if(b!=10&&(b<32||b>126))throw new InvalidDataException("LOCAL_JOURNAL_ASCII");
        return Encoding.ASCII.GetString(value);
    }
    static string[] Lines(byte[] value,int count)
    {
        string[] fields=Decode(value).Split('\n');
        if(fields.Length!=count+1||fields[count]!="")throw new InvalidDataException("LOCAL_JOURNAL_FIELD_SET");
        return fields;
    }
    static long Positive(string value)
    {
        long n;
        if(!Int64.TryParse(value,NumberStyles.None,Inv,out n)||n<=0||n.ToString(Inv)!=value)
            throw new InvalidDataException("LOCAL_JOURNAL_REVISION");
        return n;
    }
    static int Attempt(string value)
    { long n=Positive(value);if(n>4)throw new InvalidDataException("LOCAL_JOURNAL_ATTEMPT");return (int)n; }

    internal sealed class Binding
    {
        internal readonly string ActionId,PayloadHash,TargetHash,ContextHash,NativeRequestId,NativeHash,EngineHash;
        internal readonly int Attempt;
        internal readonly long Revision;
        internal Binding(string actionId,int attempt,string payload,string target,string context,string nativeRequestId,
                         string nativeHash,string engineHash,long revision)
        {
            if(!Hex(actionId,64)||attempt<1||attempt>4||!Hex(payload,64)||!Hex(target,64)||!Hex(context,64)||
               !Hex(nativeRequestId,32)||!Hex(nativeHash,64)||!Hex(engineHash,64)||revision<=0)
                throw new ArgumentException("LOCAL_JOURNAL_BINDING");
            ActionId=actionId;Attempt=attempt;PayloadHash=payload;TargetHash=target;ContextHash=context;
            NativeRequestId=nativeRequestId;NativeHash=nativeHash;EngineHash=engineHash;Revision=revision;
        }
        internal bool Matches(ViaLocalActionReceiptContract.Query query)
        { return query!=null&&ActionId==query.ActionId&&Attempt==query.Attempt&&PayloadHash==query.PayloadHash&&
                 TargetHash==query.TargetHash&&ContextHash==query.ContextHash; }
        internal byte[] Encode()
        { return Ascii(String.Join("\n",new[]{AdmissionSchema,ActionId,Attempt.ToString(Inv),PayloadHash,TargetHash,
                 ContextHash,NativeRequestId,NativeHash,EngineHash,Revision.ToString(Inv)})+"\n"); }
        internal static Binding DecodeRecord(byte[] data)
        {
            var f=Lines(data,10);
            if(f[0]!=AdmissionSchema)throw new InvalidDataException("LOCAL_JOURNAL_INTENT_SCHEMA");
            return new Binding(f[1],ViaLocalActionJournal.Attempt(f[2]),f[3],f[4],f[5],f[6],f[7],f[8],Positive(f[9]));
        }
    }

    internal sealed class TerminalCandidate
    {
        internal readonly Binding Intent;
        internal readonly long Revision;
        internal readonly string EvidenceHash;
        readonly byte[] evidence;
        internal TerminalCandidate(Binding intent,long revision,string hash,byte[] bytes)
        { Intent=intent;Revision=revision;EvidenceHash=hash;evidence=(byte[])bytes.Clone(); }
        // The adapter must independently verify the authoritative native
        // evidence and current binary pins before issuing any signed reply.
        internal byte[] CopyEvidence() { return (byte[])evidence.Clone(); }
    }

    string PathFor(string actionId,int attempt,string suffix)
    {
        if(!Hex(actionId,64)||attempt<1||attempt>4)throw new ArgumentException("LOCAL_JOURNAL_RECORD_ID");
        CheckDirectory(root);
        return Path.Combine(root,actionId+"."+attempt.ToString(Inv)+suffix);
    }
    static void CheckLeaf(string path)
    {
        if((File.GetAttributes(path)&(FileAttributes.ReparsePoint|FileAttributes.Directory))!=0)
            throw new IOException("LOCAL_JOURNAL_UNTRUSTED_LEAF");
    }
    // A trusted caller transfers the actual engine lane-lock handle, not a
    // bool or claimed status. This guard checks handle/path liveness only;
    // exclusive ownership is supplied by the existing engine acquisition.
    // No new lock is acquired here.
    void RequireExistingLane(FileStream held)
    {
        if(held==null||!held.CanRead||!held.CanWrite||held.SafeFileHandle.IsClosed||held.SafeFileHandle.IsInvalid||
           !String.Equals(Path.GetFullPath(held.Name),laneLock,StringComparison.OrdinalIgnoreCase))
            throw new InvalidOperationException("LOCAL_JOURNAL_EXISTING_LANE_REQUIRED");
        CheckDirectory(Path.GetDirectoryName(laneLock));CheckLeaf(laneLock);
    }
    byte[] Entropy(string path)
    {
        return Ascii("via.local-action-journal.v2\n"+storeIdentity+"\n"+
            Hash(Encoding.UTF8.GetBytes(root))+"\n"+Hash(Encoding.UTF8.GetBytes(laneLock))+"\n"+Path.GetFileName(path)+"\n");
    }
    byte[] ReadProtected(string path)
    {
        CheckLeaf(path);
        byte[] cipher;
        using(var stream=new FileStream(path,FileMode.Open,FileAccess.Read,FileShare.Read))
        {
            if(stream.Length<=0||stream.Length>MaxRecord)throw new InvalidDataException("LOCAL_JOURNAL_RECORD_SIZE");
            cipher=new byte[(int)stream.Length];
            int offset=0;
            while(offset<cipher.Length){int n=stream.Read(cipher,offset,cipher.Length-offset);if(n==0)throw new EndOfStreamException();offset+=n;}
        }
        byte[] plain=ProtectedData.Unprotect(cipher,Entropy(path),DataProtectionScope.CurrentUser);
        if(plain.Length==0||plain.Length>MaxRecord)throw new InvalidDataException("LOCAL_JOURNAL_PLAIN_SIZE");
        return plain;
    }
    static bool Same(byte[] a,byte[] b)
    {
        if(a==null||b==null||a.Length!=b.Length)return false;
        int diff=0;for(int i=0;i<a.Length;i++)diff|=a[i]^b[i];return diff==0;
    }
    void WriteNew(string path,byte[] plain)
    {
        if(plain==null||plain.Length==0||plain.Length>MaxRecord)throw new InvalidDataException("LOCAL_JOURNAL_PLAIN_SIZE");
        byte[] cipher=ProtectedData.Protect(plain,Entropy(path),DataProtectionScope.CurrentUser);
        if(cipher.Length==0||cipher.Length>MaxRecord)throw new InvalidDataException("LOCAL_JOURNAL_CIPHER_SIZE");
        // Partial records after a crash remain present and are NOT removed.
        // CreateNew forbids overwriting either an admitted or incomplete record.
        using(var stream=new FileStream(path,FileMode.CreateNew,FileAccess.Write,FileShare.None,4096,FileOptions.WriteThrough))
        { stream.Write(cipher,0,cipher.Length);stream.Flush(true); }
        if(!Same(ReadProtected(path),plain))throw new IOException("LOCAL_JOURNAL_READBACK_MISMATCH");
    }
    string NoncePath(string nativeRequestId)
    {
        if(!Hex(nativeRequestId,32))throw new ArgumentException("LOCAL_JOURNAL_NONCE");
        CheckDirectory(root);
        return Path.Combine(root,"nonce-"+nativeRequestId+".bin");
    }
    static void RequireAbsent(string path)
    {
        try { File.GetAttributes(path);throw new IOException("LOCAL_JOURNAL_RECORD_ALREADY_PRESENT"); }
        catch(FileNotFoundException) { }
    }
    static byte[] EncodeNonce(Binding intent)
    { return Ascii(NonceSchema+"\n"+intent.NativeRequestId+"\n"+Hash(intent.Encode())+"\n"); }
    void RequireNonce(Binding intent)
    {
        if(!Same(ReadProtected(NoncePath(intent.NativeRequestId)),EncodeNonce(intent)))
            throw new InvalidDataException("LOCAL_JOURNAL_NONCE_BINDING");
    }

    internal void RecordAdmission(FileStream held,Binding intent)
    {
        RequireExistingLane(held);
        if(intent==null)throw new ArgumentNullException("intent");
        string terminal=PathFor(intent.ActionId,intent.Attempt,".terminal.bin");
        string admission=PathFor(intent.ActionId,intent.Attempt,".intent.bin");
        string nonce=NoncePath(intent.NativeRequestId);
        RequireAbsent(terminal);
        RequireAbsent(admission);
        RequireAbsent(nonce);
        // Durable inverse uniqueness BEFORE returning admission. A crash
        // between these writes may leave an orphan nonce; never erase/reuse
        // it, or let that state imply an action was never admitted.
        WriteNew(nonce,EncodeNonce(intent));
        WriteNew(admission,intent.Encode());
        RequireNonce(intent);
    }
    internal void RecordTerminal(FileStream held,Binding intent,long revision,byte[] authoritativeEvidence)
    {
        RequireExistingLane(held);
        if(intent==null||revision<=intent.Revision||authoritativeEvidence==null||
           authoritativeEvidence.Length==0||authoritativeEvidence.Length>MaxEvidence)
            throw new ArgumentException("LOCAL_JOURNAL_TERMINAL");
        byte[] binding=intent.Encode();
        if(!Same(ReadProtected(PathFor(intent.ActionId,intent.Attempt,".intent.bin")),binding))
            throw new InvalidDataException("LOCAL_JOURNAL_INTENT_MISMATCH");
        RequireNonce(intent);
        byte[] evidence=(byte[])authoritativeEvidence.Clone();
        var data=Ascii(String.Join("\n",new[]{TerminalSchema,Hash(binding),revision.ToString(Inv),Hash(evidence),
            Convert.ToBase64String(evidence)})+"\n");
        WriteNew(PathFor(intent.ActionId,intent.Attempt,".terminal.bin"),data);
    }

    // No write, no revision increment, no retry authorization. Exceptions
    // mean unavailable/uncertain; never convert one to NOT_ADMITTED.
    internal TerminalCandidate ReadTerminal(ViaLocalActionReceiptContract.Query query,string currentNativeHash,string currentEngineHash)
    {
        if(query==null||!Hex(currentNativeHash,64)||!Hex(currentEngineHash,64))
            throw new ArgumentException("LOCAL_JOURNAL_QUERY");
        byte[] binding=ReadProtected(PathFor(query.ActionId,query.Attempt,".intent.bin"));
        var intent=Binding.DecodeRecord(binding);
        if(!intent.Matches(query)||!Same(intent.Encode(),binding)||intent.NativeHash!=currentNativeHash||
           intent.EngineHash!=currentEngineHash)throw new InvalidDataException("LOCAL_JOURNAL_QUERY_BINDING");
        RequireNonce(intent);
        var f=Lines(ReadProtected(PathFor(query.ActionId,query.Attempt,".terminal.bin")),5);
        if(f[0]!=TerminalSchema||f[1]!=Hash(binding)||!Hex(f[3],64))
            throw new InvalidDataException("LOCAL_JOURNAL_TERMINAL_BINDING");
        long revision=Positive(f[2]);
        byte[] evidence=Convert.FromBase64String(f[4]);
        if(revision<=intent.Revision||evidence.Length==0||evidence.Length>MaxEvidence||
           Convert.ToBase64String(evidence)!=f[4]||Hash(evidence)!=f[3])
            throw new InvalidDataException("LOCAL_JOURNAL_TERMINAL_EVIDENCE");
        return new TerminalCandidate(intent,revision,f[3],evidence);
    }
}
