using System;
using System.IO;
using System.Globalization;
using System.Security.Cryptography;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Text;
using System.Threading;
using System.Windows.Forms;

// Storage component for the future native producer. NOT an execution grant,
// an IPC listener, a revision allocator, or an authority for terminal outcomes.
// Writes require the trusted engine's already-held shared lane-lock handle.
// The caller must independently verify action authorization and terminal
// evidence, use the durable revision ledger, and provision a protected
// directory; this class never infers success/non-admission from file absence.
internal sealed class ViaLocalActionJournal
{
    const string AdmissionSchema = "via.local-action-intent.v1";
    const string TerminalSchema = "via.local-action-terminal.v1";
    const string NonceSchema = "via.local-action-nonce.v1";
    const string ProducerIdentitySchema = "via.local-action-producer-store-identity.v1";
    const string ProducerIdentityFile = "producer-store-identity.bin";
    const int MaxEvidence = 65536, MaxRecord = 131072;
    static readonly CultureInfo Inv = CultureInfo.InvariantCulture;
    readonly string root, laneLock, storeIdentity;
    string producerDeviceHash,producerNativeHash,producerEngineHash;

    // One-use capability produced only after an attended desktop confirmation.
    // It is bound to the exact original lane FileStream and engine thread.
    internal sealed class OwnerProvisioningApproval
    {
        internal readonly string DirectoryPath,LanePath,DeviceId,NativeHash,EngineHash,
            StoreIdentity,OwnerSid;
        internal readonly FileStream HeldLane;
        internal readonly int OwnerThread;
        internal readonly long ExpiresUnixMs;
        bool consumed;
        private OwnerProvisioningApproval(string directory,string lane,string device,string nativeHash,
            string engineHash,string identity,string ownerSid,FileStream held,int thread,long expires)
        {
            DirectoryPath=directory;LanePath=lane;DeviceId=device;NativeHash=nativeHash;
            EngineHash=engineHash;StoreIdentity=identity;OwnerSid=ownerSid;HeldLane=held;
            OwnerThread=thread;ExpiresUnixMs=expires;
        }
        internal static OwnerProvisioningApproval Create(string directory,string lane,string device,string nativeHash,
            string engineHash,string identity,string ownerSid,FileStream held,int thread,long expires)
        {
            return new OwnerProvisioningApproval(directory,lane,device,nativeHash,engineHash,identity,ownerSid,held,thread,expires);
        }
        internal void Consume(FileStream held)
        {
            if(consumed)throw new InvalidOperationException("LOCAL_JOURNAL_PROVISION_APPROVAL_USED");
            consumed=true;
            if(held==null||!Object.ReferenceEquals(held,HeldLane)||
                Thread.CurrentThread.ManagedThreadId!=OwnerThread||
                DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()>=ExpiresUnixMs)
                throw new InvalidOperationException("LOCAL_JOURNAL_PROVISION_APPROVAL_EXPIRED_OR_REBOUND");
            if(held.SafeFileHandle.IsClosed||held.SafeFileHandle.IsInvalid||
                !String.Equals(Path.GetFullPath(held.Name),LanePath,StringComparison.OrdinalIgnoreCase))
                throw new InvalidOperationException("LOCAL_JOURNAL_PROVISION_LANE");
            using(var owner=WindowsIdentity.GetCurrent())
                if(owner.User==null||owner.User.Value!=OwnerSid)
                    throw new InvalidOperationException("LOCAL_JOURNAL_PROVISION_OWNER_CHANGED");
        }
    }

    sealed class ProducerIdentityRecord
    {
        internal string Identity,OwnerSid,DeviceHash,NativeHash,EngineHash;
    }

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
    static string IdentityFilePath(string directory)
    { return Path.Combine(directory,ProducerIdentityFile); }

    static string CurrentOwnerSid()
    {
        using(var owner=WindowsIdentity.GetCurrent()) {
            if(owner.User==null)throw new InvalidOperationException("LOCAL_JOURNAL_OWNER_SID");
            return owner.User.Value;
        }
    }
    static string HashText(string value)
    { return Hash(new UTF8Encoding(false,true).GetBytes(value)); }
    static string HexBytes(byte[] value)
    { return BitConverter.ToString(value).Replace("-","").ToLowerInvariant(); }
    static string RandomIdentity()
    {
        byte[] value=new byte[32];
        using(var rng=RandomNumberGenerator.Create())rng.GetBytes(value);
        string result=HexBytes(value);Array.Clear(value,0,value.Length);return result;
    }
    static byte[] ProducerIdentityEntropy(string directory,string lane,string ownerSid)
    {
        return Ascii(ProducerIdentitySchema+"\n"+HashText(Path.GetFullPath(directory))+"\n"+
            HashText(Path.GetFullPath(lane))+"\n"+ownerSid+"\n"+ProducerIdentityFile+"\n");
    }
    static DirectorySecurity NewProducerDirectorySecurity(SecurityIdentifier owner)
    {
        var sec=new DirectorySecurity();sec.SetOwner(owner);sec.SetAccessRuleProtection(true,false);
        var system=new SecurityIdentifier(WellKnownSidType.LocalSystemSid,null);
        var inherit=InheritanceFlags.ContainerInherit|InheritanceFlags.ObjectInherit;
        sec.AddAccessRule(new FileSystemAccessRule(owner,FileSystemRights.FullControl,inherit,
            PropagationFlags.None,AccessControlType.Allow));
        sec.AddAccessRule(new FileSystemAccessRule(system,FileSystemRights.FullControl,inherit,
            PropagationFlags.None,AccessControlType.Allow));
        return sec;
    }
    static FileSecurity NewProducerFileSecurity(SecurityIdentifier owner)
    {
        var sec=new FileSecurity();sec.SetOwner(owner);sec.SetAccessRuleProtection(true,false);
        var system=new SecurityIdentifier(WellKnownSidType.LocalSystemSid,null);
        sec.AddAccessRule(new FileSystemAccessRule(owner,FileSystemRights.FullControl,AccessControlType.Allow));
        sec.AddAccessRule(new FileSystemAccessRule(system,FileSystemRights.FullControl,AccessControlType.Allow));
        return sec;
    }
    static void CheckProducerAcl(CommonObjectSecurity security,SecurityIdentifier owner,bool directory)
    {
        if(!owner.Equals(security.GetOwner(typeof(SecurityIdentifier)))||!security.AreAccessRulesProtected)
            throw new IOException("LOCAL_JOURNAL_IDENTITY_ACL_OWNER_OR_INHERITANCE");
        bool user=false,system=false;
        var systemSid=new SecurityIdentifier(WellKnownSidType.LocalSystemSid,null);
        InheritanceFlags expected=directory?
            (InheritanceFlags.ContainerInherit|InheritanceFlags.ObjectInherit):InheritanceFlags.None;
        foreach(AuthorizationRule rule in security.GetAccessRules(true,true,typeof(SecurityIdentifier))) {
            var access=rule as FileSystemAccessRule;
            if(access==null||access.IsInherited||access.AccessControlType!=AccessControlType.Allow||
                access.FileSystemRights!=FileSystemRights.FullControl||
                access.InheritanceFlags!=expected||access.PropagationFlags!=PropagationFlags.None)
                throw new IOException("LOCAL_JOURNAL_IDENTITY_ACL_RULE");
            var sid=(SecurityIdentifier)access.IdentityReference;
            if(sid.Equals(owner)&&!user)user=true;
            else if(sid.Equals(systemSid)&&!system)system=true;
            else throw new IOException("LOCAL_JOURNAL_IDENTITY_ACL_EXTRA_PRINCIPAL");
        }
        if(!user||!system)throw new IOException("LOCAL_JOURNAL_IDENTITY_ACL_MISSING");
    }
    static void RequireExistingLaneHandle(string lanePath,FileStream held)
    {
        if(held==null||!held.CanRead||!held.CanWrite||held.SafeFileHandle.IsClosed||held.SafeFileHandle.IsInvalid||
            !String.Equals(Path.GetFullPath(held.Name),Path.GetFullPath(lanePath),StringComparison.OrdinalIgnoreCase))
            throw new InvalidOperationException("LOCAL_JOURNAL_EXISTING_LANE_REQUIRED");
        string parent=Path.GetDirectoryName(Path.GetFullPath(lanePath));
        CheckDirectory(parent);
        if((File.GetAttributes(lanePath)&(FileAttributes.ReparsePoint|FileAttributes.Directory))!=0)
            throw new IOException("LOCAL_JOURNAL_UNTRUSTED_LANE");
    }
    // Bind the attended listener to the original engine handle, not a path
    // reopened later. The host remains responsible for authorization and
    // exclusive acquisition; this predicate cannot grant or acquire a lane.
    internal static Func<bool> BindRetainedListenerScope(string lanePath,FileStream held,Func<bool> scopeCurrent)
    {
        if(scopeCurrent==null)throw new ArgumentNullException("scopeCurrent");
        string path=Path.GetFullPath(lanePath);
        RequireExistingLaneHandle(path,held);
        var original=held.SafeFileHandle;
        int thread=Thread.CurrentThread.ManagedThreadId;
        Func<bool> laneCurrent=()=>{
            if(Thread.CurrentThread.ManagedThreadId!=thread||original.IsClosed||original.IsInvalid)return false;
            try {
                RequireExistingLaneHandle(path,held);
                return Object.ReferenceEquals(held.SafeFileHandle,original);
            } catch(IOException) {return false;}
              catch(UnauthorizedAccessException) {return false;}
              catch(InvalidOperationException) {return false;}
        };
        return ()=>laneCurrent()&&scopeCurrent()&&laneCurrent();
    }

    static void RequireProducerIdentityPathAbsent(string directory)
    {
        try { File.GetAttributes(IdentityFilePath(directory));throw new IOException("LOCAL_JOURNAL_IDENTITY_ALREADY_PRESENT"); }
        catch(FileNotFoundException) { }
        catch(DirectoryNotFoundException) { }
    }
    static ProducerIdentityRecord ReadProducerIdentity(string directory,string lane,string expectedStoreId=null)
    {
        directory=Path.GetFullPath(directory);lane=Path.GetFullPath(lane);
        CheckDirectory(directory);
        string path=IdentityFilePath(directory);
        if((File.GetAttributes(path)&(FileAttributes.ReparsePoint|FileAttributes.Directory))!=0)
            throw new IOException("LOCAL_JOURNAL_IDENTITY_PATH");
        string ownerSid=CurrentOwnerSid();
        CheckProducerAcl(new DirectoryInfo(directory).GetAccessControl(AccessControlSections.Owner|AccessControlSections.Access),
            new SecurityIdentifier(ownerSid),true);
        byte[] cipher;
        using(var stream=new FileStream(path,FileMode.Open,FileAccess.Read,FileShare.Read)) {
            // Validate the ACL on the same open handle used to read the identity.
            // FileShare.Read prevents replacement while this handle is held.
            CheckProducerAcl(stream.GetAccessControl(),new SecurityIdentifier(ownerSid),false);
            if(stream.Length<=0||stream.Length>8192)throw new InvalidDataException("LOCAL_JOURNAL_IDENTITY_SIZE");
            cipher=new byte[(int)stream.Length];
            int offset=0;
            while(offset<cipher.Length){int count=stream.Read(cipher,offset,cipher.Length-offset);if(count<=0)throw new EndOfStreamException();offset+=count;}
        }
        byte[] plain=ProtectedData.Unprotect(cipher,ProducerIdentityEntropy(directory,lane,ownerSid),
            DataProtectionScope.CurrentUser);
        Array.Clear(cipher,0,cipher.Length);
        if(plain.Length<=0||plain.Length>4096)throw new InvalidDataException("LOCAL_JOURNAL_IDENTITY_PLAIN_SIZE");
        string decoded=Decode(plain);Array.Clear(plain,0,plain.Length);
        string[] fields=decoded.Split('\n');
        if(fields.Length!=9||fields[8]!="")throw new InvalidDataException("LOCAL_JOURNAL_IDENTITY_FIELDS");
        var record=new ProducerIdentityRecord{Identity=fields[1],OwnerSid=fields[2],DeviceHash=fields[3],
            NativeHash=fields[4],EngineHash=fields[5]};
        if(fields[0]!=ProducerIdentitySchema||!Hex(record.Identity,64)||record.OwnerSid!=ownerSid||
            !Hex(record.DeviceHash,64)||!Hex(record.NativeHash,64)||!Hex(record.EngineHash,64)||
            fields[6]!=HashText(directory)||fields[7]!=HashText(lane)||
            (!String.IsNullOrEmpty(expectedStoreId)&&record.Identity!=expectedStoreId))
            throw new InvalidDataException("LOCAL_JOURNAL_IDENTITY_BINDING");
        return record;
    }
    static void WriteNewProducerIdentity(string directory,string lane,string ownerSid,string device,
        string nativeHash,string engineHash,string identity)
    {
        string path=IdentityFilePath(directory);
        string[] fields={ProducerIdentitySchema,identity,ownerSid,
            HashText(device),nativeHash,engineHash,HashText(directory),HashText(lane)};
        byte[] plain=Ascii(String.Join("\n",fields)+"\n");
        byte[] cipher=ProtectedData.Protect(plain,ProducerIdentityEntropy(directory,lane,ownerSid),
            DataProtectionScope.CurrentUser);
        Array.Clear(plain,0,plain.Length);
        if(cipher.Length<=0||cipher.Length>8192)throw new InvalidDataException("LOCAL_JOURNAL_IDENTITY_CIPHER_SIZE");
        using(var stream=new FileStream(path,FileMode.CreateNew,FileSystemRights.FullControl,FileShare.None,
            4096,FileOptions.WriteThrough,NewProducerFileSecurity(new SecurityIdentifier(ownerSid)))) {
            stream.Write(cipher,0,cipher.Length);stream.Flush(true);
        }
        Array.Clear(cipher,0,cipher.Length);
        ProducerIdentityRecord readback=ReadProducerIdentity(directory,lane,identity);
        if(readback.DeviceHash!=HashText(device)||readback.NativeHash!=nativeHash||readback.EngineHash!=engineHash)
            throw new IOException("LOCAL_JOURNAL_IDENTITY_READBACK");
    }
    internal static OwnerProvisioningApproval RequestProducerStoreProvisioningApproval(
        string existingLaneLock,string newProtectedDirectory,string device,string nativeHash,string engineHash,
        FileStream heldLane)
    {
        using(var process=System.Diagnostics.Process.GetCurrentProcess())
            if(!Environment.UserInteractive||process.SessionId<=0||Thread.CurrentThread.GetApartmentState()!=ApartmentState.STA)
                throw new InvalidOperationException("LOCAL_JOURNAL_PROVISION_INTERACTIVE_STA_REQUIRED");
        if(String.IsNullOrWhiteSpace(device)||device.IndexOf('\0')>=0||!Hex(nativeHash,64)||
            !Hex(engineHash,64)||nativeHash==engineHash)
            throw new ArgumentException("LOCAL_JOURNAL_PROVISION_ARGUMENT");
        string lane=Path.GetFullPath(existingLaneLock),directory=Path.GetFullPath(newProtectedDirectory);
        RequireExistingLaneHandle(lane,heldLane);
        CheckDirectory(Path.GetDirectoryName(directory));
        if(Directory.Exists(directory)||File.Exists(directory))
            throw new IOException("LOCAL_JOURNAL_PROVISION_DIRECTORY_PRESENT");
        RequireProducerIdentityPathAbsent(directory);
        string ownerSid=CurrentOwnerSid(),identity=RandomIdentity();
        string prompt="Provisionner l'identite DPAPI du journal LITE natif ?\n\n"+
            "Appareil : "+device+"\nUtilisateur Windows (SID) : "+ownerSid+
            "\nJournal : "+directory+"\nVerrou moteur existant : "+lane+
            "\nCompanion SHA-256 : "+nativeHash+"\nMoteur SHA-256 : "+engineHash+
            "\n\nCette operation cree une identite DPAPI CurrentUser et un journal create-only. "+
            "Elle n'autorise aucune action, ne cree aucun listener et ne modifie ni STOP ni les permissions.";
        if(MessageBox.Show(prompt,"VIA — provisionnement du journal LITE",MessageBoxButtons.YesNo,
            MessageBoxIcon.Warning,MessageBoxDefaultButton.Button2)!=DialogResult.Yes)return null;
        return OwnerProvisioningApproval.Create(directory,lane,device,nativeHash,engineHash,identity,ownerSid,
            heldLane,Thread.CurrentThread.ManagedThreadId,DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()+30000);
    }

    internal static ViaLocalActionJournal ProvisionProducerStore(OwnerProvisioningApproval approval)
    {
        if(approval==null)throw new ArgumentNullException("approval");
        approval.Consume(approval.HeldLane);
        string directory=Path.GetFullPath(approval.DirectoryPath),lane=Path.GetFullPath(approval.LanePath);
        if(String.IsNullOrWhiteSpace(approval.DeviceId)||!Hex(approval.NativeHash,64)||
            !Hex(approval.EngineHash,64)||approval.NativeHash==approval.EngineHash||!Hex(approval.StoreIdentity,64))
            throw new InvalidOperationException("LOCAL_JOURNAL_PROVISION_APPROVAL_BINDING");
        // Revalidate the original writable lane immediately before any store mutation.
        RequireExistingLaneHandle(lane,approval.HeldLane);
        CheckDirectory(Path.GetDirectoryName(directory));
        if(Directory.Exists(directory)||File.Exists(directory))
            throw new IOException("LOCAL_JOURNAL_PROVISION_DIRECTORY_PRESENT");
        RequireProducerIdentityPathAbsent(directory);
        Directory.CreateDirectory(directory,NewProducerDirectorySecurity(new SecurityIdentifier(approval.OwnerSid)));
        CheckProducerAcl(new DirectoryInfo(directory).GetAccessControl(AccessControlSections.Owner|AccessControlSections.Access),
            new SecurityIdentifier(approval.OwnerSid),true);
        WriteNewProducerIdentity(directory,lane,approval.OwnerSid,approval.DeviceId,
            approval.NativeHash,approval.EngineHash,approval.StoreIdentity);
        var journal=new ViaLocalActionJournal(directory,lane,approval.StoreIdentity);
        journal.producerDeviceHash=HashText(approval.DeviceId);
        journal.producerNativeHash=approval.NativeHash;
        journal.producerEngineHash=approval.EngineHash;
        journal.ProvisionProducerLedger(approval.HeldLane);
        journal.RequireProducerMode();
        if(journal.NextRevision(approval.HeldLane)!=1)throw new IOException("LOCAL_JOURNAL_PROVISION_NEXT_REVISION");
        return journal;
    }

    internal static ViaLocalActionJournal OpenExistingProducerStore(string directory,string lane,string device,
        string nativeHash,string engineHash,FileStream heldLane)
    {
        if(String.IsNullOrWhiteSpace(device)||!Hex(nativeHash,64)||!Hex(engineHash,64)||nativeHash==engineHash)
            throw new ArgumentException("LOCAL_JOURNAL_IDENTITY_OPEN_ARGUMENT");
        directory=Path.GetFullPath(directory);lane=Path.GetFullPath(lane);
        RequireExistingLaneHandle(lane,heldLane);
        ProducerIdentityRecord record=ReadProducerIdentity(directory,lane);
        if(record.DeviceHash!=HashText(device)||record.NativeHash!=nativeHash||record.EngineHash!=engineHash)
            throw new InvalidDataException("LOCAL_JOURNAL_IDENTITY_CURRENT_BINDING");
        var journal=new ViaLocalActionJournal(directory,lane,record.Identity);
        journal.producerDeviceHash=record.DeviceHash;
        journal.producerNativeHash=record.NativeHash;
        journal.producerEngineHash=record.EngineHash;
        journal.RequireProducerMode();
        journal.NextRevision(heldLane);
        return journal;
    }

    void RequireCurrentProducerIdentity()
    {
        if(String.IsNullOrEmpty(producerDeviceHash)||!Hex(producerDeviceHash,64)||
            !Hex(producerNativeHash,64)||!Hex(producerEngineHash,64))
            throw new InvalidOperationException("LOCAL_PRODUCER_STORE_BINDING_NOT_OPENED");
        ProducerIdentityRecord record=ReadProducerIdentity(root,laneLock,storeIdentity);
        if(record.DeviceHash!=producerDeviceHash||record.NativeHash!=producerNativeHash||
            record.EngineHash!=producerEngineHash)
            throw new InvalidDataException("LOCAL_PRODUCER_STORE_BINDING_CHANGED");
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

    // The append-only index holds fixed-width sequential revision numbers.
    // Every number has a separate DPAPI-bound immutable claim. Reading the
    // tail and its claim is constant work, without scanning old receipts.
    // A torn append or orphan next claim blocks allocation, never resets it.
    // Store ACLs and exclusive existing lane ownership remain preconditions;
    // this is not protection against wholesale rollback by the same OS user.
    const string RevisionSchema="via.local-action-revision.v1";
    const int RevisionLineSize=21;
    string RevisionIndex()
    { CheckDirectory(root);return Path.Combine(root,"revision-index.bin"); }
    string RevisionPath(long revision)
    {
        if(revision<0)throw new ArgumentException("LOCAL_REVISION_NEGATIVE");
        CheckDirectory(root);
        return Path.Combine(root,"revision-"+revision.ToString("D20",Inv)+".bin");
    }
    static byte[] RevisionLine(long revision)
    { return Ascii(revision.ToString("D20",Inv)+"\n"); }
    byte[] RevisionClaim(long revision,string phase,string digest)
    {
        if(revision<0||!Hex(digest,64)||
           (revision==0?phase!="genesis":(phase!="admission"&&phase!="terminal")))
            throw new ArgumentException("LOCAL_REVISION_CLAIM");
        return Ascii(RevisionSchema+"\n"+revision.ToString(Inv)+"\n"+phase+"\n"+digest+"\n");
    }
    internal void ProvisionRevisionLedger(FileStream held)
    { ProvisionLedgerCore(held,false); }
    void ProvisionLedgerCore(FileStream held,bool producer)
    {
        RequireExistingLane(held);
        CheckDirectory(root);
        // Producer mode accepts exactly one pre-existing owner-attended DPAPI
        // identity file. Raw fixtures/stores remain strictly empty at genesis.
        string[] entries=Directory.GetFileSystemEntries(root);
        if(producer) {
            if(entries.Length!=1||!String.Equals(Path.GetFullPath(entries[0]),
                Path.GetFullPath(IdentityFilePath(root)),StringComparison.OrdinalIgnoreCase))
                throw new IOException("LOCAL_REVISION_PRODUCER_IDENTITY_REQUIRED");
            ReadProducerIdentity(root,laneLock,storeIdentity);
        } else if(entries.Length!=0)throw new IOException("LOCAL_REVISION_STORE_NOT_EMPTY");
        WriteNew(RevisionPath(0),RevisionClaim(0,"genesis",producer?ProducerGenesisIdentity():storeIdentity));
        string path=RevisionIndex();
        using(var stream=new FileStream(path,FileMode.CreateNew,FileAccess.Write,FileShare.None,4096,FileOptions.WriteThrough))
        {
            byte[] line=RevisionLine(0);
            stream.Write(line,0,line.Length);stream.Flush(true);
        }
        if(ReadRevisionHead()!=0)throw new IOException("LOCAL_REVISION_GENESIS_READBACK");
    }
    long ReadRevisionHead()
    {
        string path=RevisionIndex();
        CheckLeaf(path);
        long head;
        using(var stream=new FileStream(path,FileMode.Open,FileAccess.Read,FileShare.Read))
        {
            if(stream.Length<RevisionLineSize||stream.Length%RevisionLineSize!=0)
                throw new InvalidDataException("LOCAL_REVISION_INDEX_SIZE");
            head=stream.Length/RevisionLineSize-1;
            byte[] tail=new byte[RevisionLineSize];
            stream.Seek(-RevisionLineSize,SeekOrigin.End);
            int offset=0;
            while(offset<tail.Length){int n=stream.Read(tail,offset,tail.Length-offset);if(n==0)throw new EndOfStreamException();offset+=n;}
            if(!Same(tail,RevisionLine(head)))throw new InvalidDataException("LOCAL_REVISION_INDEX_TAIL");
        }
        // Verify genesis on every use and bind the current tail to an
        // authenticated claim. The immutable phase claims are independently
        // checked when their original records are consulted.
        var genesis=ReadProtected(RevisionPath(0));
        bool producerGenesis=Same(genesis,RevisionClaim(0,"genesis",ProducerGenesisIdentity()));
        if(!producerGenesis&&!Same(genesis,RevisionClaim(0,"genesis",storeIdentity)))
            throw new InvalidDataException("LOCAL_REVISION_GENESIS");
        var claim=Lines(ReadProtected(RevisionPath(head)),4);
        if(claim[0]!=RevisionSchema||claim[1]!=head.ToString(Inv)||
           (head==0?(claim[2]!="genesis"||claim[3]!=(producerGenesis?ProducerGenesisIdentity():storeIdentity)):
           ((claim[2]!="admission"&&claim[2]!="terminal")||!Hex(claim[3],64))))
            throw new InvalidDataException("LOCAL_REVISION_INDEX_CLAIM");
        return head;
    }
    internal long NextRevision(FileStream held)
    {
        RequireExistingLane(held);
        long head=ReadRevisionHead();
        if(head>=Int64.MaxValue/RevisionLineSize-1)throw new IOException("LOCAL_REVISION_EXHAUSTED");
        long next=head+1;
        RequireAbsent(RevisionPath(next));
        return next;
    }
    void RequireNextRevision(FileStream held,long proposed)
    {
        if(proposed!=NextRevision(held))throw new InvalidDataException("LOCAL_REVISION_NOT_NEXT");
    }
    // Reserve the exact revision BEFORE writing any phase/nonce record.
    // Any failure after this point leaves a durable claim at the next revision.
    // NextRevision then refuses all further allocation until authorized recovery.
    void ReserveRevision(FileStream held,long revision,string phase,byte[] record)
    {
        RequireNextRevision(held,revision);
        WriteNew(RevisionPath(revision),RevisionClaim(revision,phase,Hash(record)));
    }
    void CommitRevision(FileStream held,long revision,string phase,byte[] record)
    {
        RequireExistingLane(held);
        if(revision<=0||ReadRevisionHead()!=revision-1||
           !Same(ReadProtected(RevisionPath(revision)),RevisionClaim(revision,phase,Hash(record))))
            throw new InvalidDataException("LOCAL_REVISION_RESERVATION_MISMATCH");
        string path=RevisionIndex();
        CheckLeaf(path);
        using(var stream=new FileStream(path,FileMode.Open,FileAccess.Write,FileShare.Read,4096,FileOptions.WriteThrough))
        {
            if(stream.Length!=checked(revision*RevisionLineSize))
                throw new IOException("LOCAL_REVISION_INDEX_CHANGED");
            stream.Seek(0,SeekOrigin.End);
            byte[] line=RevisionLine(revision);
            stream.Write(line,0,line.Length);stream.Flush(true);
        }
        if(ReadRevisionHead()!=revision)throw new IOException("LOCAL_REVISION_COMMIT_READBACK");
        RequireRevisionClaim(revision,phase,record);
    }
    void RequireRevisionClaim(long revision,string phase,byte[] record)
    {
        if(revision<=0||revision>ReadRevisionHead()||
           !Same(ReadProtected(RevisionPath(revision)),RevisionClaim(revision,phase,Hash(record))))
            throw new InvalidDataException("LOCAL_REVISION_RECORD_BINDING");
    }

    // Producer mode is explicitly provisioned at genesis and cannot adopt an
    // old/raw store. The immutable marker is bound to the existing store and
    // lane by DPAPI entropy. A partial provisioning blocks use, never resets.
    string ProducerGenesisIdentity()
    { return Hash(Ascii("via.local-action-producer-genesis.v1\n"+storeIdentity+"\n")); }
    string ProducerModePath()
    { CheckDirectory(root);return Path.Combine(root,"producer-mode.bin"); }
    byte[] ProducerModeRecord()
    { return Ascii("via.local-action-producer-mode.v1\n"+storeIdentity+"\n"); }
    internal void ProvisionProducerLedger(FileStream held)
    {
        RequireExistingLane(held);
        RequireCurrentProducerIdentity();
        ProvisionLedgerCore(held,true);
        WriteNew(ProducerModePath(),ProducerModeRecord());
    }
    void RequireProducerMode()
    {
        RequireCurrentProducerIdentity();
        if(!Same(ReadProtected(RevisionPath(0)),RevisionClaim(0,"genesis",ProducerGenesisIdentity()))||
           !Same(ReadProtected(ProducerModePath()),ProducerModeRecord()))
            throw new InvalidDataException("LOCAL_PRODUCER_STORE_MODE");
    }
    void RequireRawMode()
    {
        RequireAbsent(ProducerModePath());
        if(!Same(ReadProtected(RevisionPath(0)),RevisionClaim(0,"genesis",storeIdentity)))
            throw new InvalidDataException("LOCAL_JOURNAL_RAW_MODE_REQUIRED");
    }
    // Immediate admission needs a complete producer head and room for both
    // durable records. Raw stores and pending admissions cannot prepare.
    internal static bool IsImmediateAdmissionHead(long head)
    {
        return head>=0&&head%2==0&&head<=Int64.MaxValue-3;
    }
    internal void RequireImmediateAdmissionHead(FileStream held,long expectedHead)
    {
        if(!IsImmediateAdmissionHead(expectedHead)||NextProducerRevision(held,true)!=expectedHead+1)
            throw new InvalidOperationException("IMMEDIATE_PREPARATION_ENDPOINT_JOURNAL");
    }
    long NextProducerRevision(FileStream held,bool admission)
    {
        RequireExistingLane(held);
        RequireProducerMode();
        long next=NextRevision(held),head=next-1;
        string phase=Lines(ReadProtected(RevisionPath(head)),4)[2];
        if(admission) {
            if(head%2!=0||(head==0?phase!="genesis":phase!="terminal"))
                throw new InvalidOperationException("LOCAL_PRODUCER_UNRESOLVED_ADMISSION");
        } else if(head%2!=1||phase!="admission")
            throw new InvalidOperationException("LOCAL_PRODUCER_NO_PENDING_ADMISSION");
        return next;
    }

    // Narrow same-process producer adapter: callers must independently verify
    // local authorization, exact action binding and terminal/post-observation.
    // This object creates no grant and never executes an action or signs a receipt.
    // The engine retains ownership and disposal of its original lane handle.
    internal sealed class ProducerAdmission
    {
        readonly ViaLocalActionJournal journal;
        readonly FileStream held;
        readonly int ownerThread;
        internal readonly Binding Intent;
        bool terminalAttempted,observedActivationCompleted;
        bool immediateEffectAttempted;
        long immediateEffectStarted;
        bool receiptSigningAttempted;
        ViaLocalImmediateActionSequenceGuard signedReceiptSequence;
        long preparedConsentRevision;
        ViaLocalImmediateConsentStore.ConsentLease admittedConsentLease;
        ViaLocalImmediateActionSequenceGuard admittedSequence;
        ViaLocalImmediateActionRequestV2 admittedRequest;
        void RequireAdmittedConsent()
        {
            if(admittedConsentLease!=null)admittedConsentLease.RequireHeld();
        }
        void RequireAdmittedRequest(ViaLocalImmediateActionRequestV2 request)
        {
            RequireAdmittedConsent();
            if(admittedRequest!=null&&!Object.ReferenceEquals(admittedRequest,request))
                throw new InvalidOperationException("IMMEDIATE_V2_PRODUCER_ADMITTED_REQUEST_CHANGED");
        }
        ProducerAdmission(ViaLocalActionJournal journal,FileStream held,Binding intent)
        {
            this.journal=journal;this.held=held;Intent=intent;
            ownerThread=System.Threading.Thread.CurrentThread.ManagedThreadId;
        }
        internal static ProducerAdmission Begin(ViaLocalActionJournal journal,FileStream held,
            string actionId,int attempt,string payload,string target,string context,string nativeRequestId,
            string nativeHash,string engineHash)
        {
            if(journal==null)throw new ArgumentNullException("journal");
            var intent=new Binding(actionId,attempt,payload,target,context,nativeRequestId,
                nativeHash,engineHash,journal.NextProducerRevision(held,true));
            journal.RecordAdmissionCore(held,intent);
            // Never hand the caller an admission object before durable commit.
            return new ProducerAdmission(journal,held,intent);
        }
        // Adapter for v2 only. The caller must already hold the original engine
        // lane and independently authenticate owner, peer, prepared context,
        // native nonce, live target, binary pins and STOP. These DTOs must be
        // private to that engine thread. This method does not grant or execute.
        internal static ProducerAdmission BeginPrepared(ViaLocalActionJournal journal,FileStream held,
            ViaLocalOnDemandActivation.Target target,ViaLocalOnDemandActivation.Preparation preparation,
            ViaLocalOnDemandActivation.Consent consent,string owner,string device,long currentRevision,
            long now,string expectedPreparedContext)
        {
            if(journal==null)throw new ArgumentNullException("journal");
            journal.RequireExistingLane(held);
            var b=ViaLocalOnDemandActivation.CheckPrepared(target,preparation,consent,owner,device,
                currentRevision,now,expectedPreparedContext);
            var admission=Begin(journal,held,b.ActionId,b.Attempt,b.PayloadHash,b.TargetHash,b.ContextHash,
                b.Nonce,b.NativeHash,b.EngineHash);
            admission.preparedConsentRevision=currentRevision;
            return admission;
        }
        // Narrow engine interop: the ordered values are the exact V2
        // PowerShell preparation; they are not a grant. The existing engine
        // must independently authenticate the consent and retained context,
        // verify live target/peer/pins/STOP and own the original lane.
        internal static ProducerAdmission BeginPreparedFields(ViaLocalActionJournal journal,FileStream held,
            string[] fields,string nativeNonce,ViaLocalOnDemandActivation.Consent consent,
            string owner,string device,long currentRevision,long now,string expectedPreparedContext)
        {
            if(journal==null)throw new ArgumentNullException("journal");
            journal.RequireExistingLane(held);
            var pair=ViaLocalOnDemandActivation.ParseEngineFields(fields,nativeNonce);
            return BeginPrepared(journal,held,pair.Item1,pair.Item2,consent,owner,device,currentRevision,
                now,expectedPreparedContext);
        }
        // Attended host entry. Keep the durable, one-use consent mutex on the
        // engine thread through the effect and terminal read-back. The host
        // still checks live peer, STOP and the real target before admission
        // and immediately before the action. Never dispatches an action here.
        internal static ProducerAdmission BeginPreparedWithCurrentConsent(
            ViaLocalActionJournal journal,FileStream held,ViaLocalImmediateActionSequenceGuard sequence,
            ViaLocalImmediateActionRequestV2 request,string[] fields,string nonce,string directory,string deviceId,
            out ViaLocalImmediateConsentStore.ConsentLease consentLease)
        {
            consentLease=null;
            if(journal==null||sequence==null||request==null)throw new ArgumentNullException("prepared admission");
            journal.RequireExistingLane(held);
            journal.RequireProducerMode();
            if(!String.Equals(Path.GetFullPath(directory),Path.GetDirectoryName(journal.laneLock),StringComparison.OrdinalIgnoreCase)||
                journal.producerDeviceHash!=HashText(deviceId)||journal.producerNativeHash!=request.NativeSha256||
                journal.producerEngineHash!=request.EngineSha256)
                throw new InvalidOperationException("IMMEDIATE_V2_ADMISSION_STORE_BINDING");
            var pair=ViaLocalOnDemandActivation.ParseEngineFields(fields,nonce);
            var bound=ViaLocalOnDemandActivation.Build(pair.Item1,pair.Item2);
            if(bound.ActionId!=request.ActionId||bound.Attempt!=request.Attempt||
                bound.PayloadHash!=request.PayloadSha256||bound.TargetHash!=request.TargetSha256||
                bound.ContextHash!=request.ContextSha256||bound.Nonce!=request.NativeNonce||
                bound.NativeHash!=request.NativeSha256||bound.EngineHash!=request.EngineSha256||
                pair.Item2.ClientHash!=request.ClientSha256||pair.Item1.Session!=request.Session)
                throw new InvalidOperationException("IMMEDIATE_V2_ADMISSION_PREPARATION_BINDING");
            // Check the sequence and the journal before consuming consent.
            sequence.BeginPreparedAdmissionAttempt(request);
            journal.NextProducerRevision(held,true);
            var lease=ViaLocalImmediateConsentStore.AcquireExactCurrent(directory,deviceId,pair.Item1,pair.Item2,
                bound.ContextHash,request.ConsentRevision);
            try {
                if(lease.CurrentRevision!=request.ConsentRevision)
                    throw new InvalidOperationException("IMMEDIATE_V2_ADMISSION_CONSENT_REVISION");
                var admission=BeginPrepared(journal,held,pair.Item1,pair.Item2,lease.Consent,
                    lease.Consent.OwnerHash,lease.Consent.DeviceHash,lease.CurrentRevision,
                    DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(),bound.ContextHash);
                admission.admittedConsentLease=lease;
                admission.admittedSequence=sequence;
                admission.admittedRequest=request;
                consentLease=lease;
                return admission;
            } catch {
                lease.Dispose();
                throw;
            }
        }

        // Only a real store-backed admission can enter the attended effect.
        // Consume this gate before any live verification that can fail.
        // The trusted engine still owns target observation, live peer/STOP
        // checks and the sole native effect; no action is performed here.
        internal long BeginImmediateEffectAttempt(ViaLocalImmediateActionSequenceGuard sequence,
            ViaLocalImmediateActionRequestV2 request,string[] originalFields,string originalNonce)
        {
            if(Thread.CurrentThread.ManagedThreadId!=ownerThread||immediateEffectAttempted||terminalAttempted||
                admittedConsentLease==null||admittedSequence==null||admittedRequest==null||
                !Object.ReferenceEquals(admittedSequence,sequence)||!Object.ReferenceEquals(admittedRequest,request))
                throw new InvalidOperationException("IMMEDIATE_V2_EFFECT_ADMISSION_REQUIRED");
            immediateEffectAttempted=true;
            RequireAdmittedRequest(request);
            journal.RequireExistingLane(held);
            if(journal.NextProducerRevision(held,false)-1!=Intent.Revision)
                throw new InvalidOperationException("IMMEDIATE_V2_EFFECT_ADMISSION_REVISION");
            var pair=ViaLocalOnDemandActivation.ParseEngineFields(originalFields,originalNonce);
            var consent=admittedConsentLease.Consent;
            long now=DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
            var bound=ViaLocalOnDemandActivation.CheckPrepared(pair.Item1,pair.Item2,consent,
                consent.OwnerHash,consent.DeviceHash,admittedConsentLease.CurrentRevision,now,Intent.ContextHash);
            if(bound.ActionId!=Intent.ActionId||bound.Attempt!=Intent.Attempt||
                bound.PayloadHash!=Intent.PayloadHash||bound.TargetHash!=Intent.TargetHash||
                bound.Nonce!=Intent.NativeRequestId||bound.NativeHash!=Intent.NativeHash||
                bound.EngineHash!=Intent.EngineHash||request.ConsentRevision!=preparedConsentRevision||
                now<request.IssuedUnixMs)
                throw new InvalidOperationException("IMMEDIATE_V2_EFFECT_ADMISSION_BINDING");
            immediateEffectStarted=now;
            return now;
        }
        void BeginTerminalAttempt()
        {
            if(System.Threading.Thread.CurrentThread.ManagedThreadId!=ownerThread)
                throw new InvalidOperationException("LOCAL_PRODUCER_WRONG_THREAD");
            RequireAdmittedConsent();
            if(terminalAttempted)throw new InvalidOperationException("LOCAL_PRODUCER_TERMINAL_ALREADY_ATTEMPTED");
            // Fail closed after any terminal attempt; no replacement handle,
            // re-admission, automatic retry or inferred terminal is allowed.
            terminalAttempted=true;
        }
        long CommitVerifiedTerminal(byte[] evidence)
        {
            long revision=journal.NextProducerRevision(held,false);
            if(revision-1!=Intent.Revision)
                throw new InvalidOperationException("LOCAL_PRODUCER_INTERLEAVED_REVISION");
            journal.RecordTerminalCore(held,Intent,revision,evidence);
            return revision;
        }
        internal long Complete(byte[] verifiedTerminalEvidence)
        {
            if(admittedConsentLease!=null)throw new InvalidOperationException("IMMEDIATE_V2_TYPED_TERMINAL_REQUIRED");
            BeginTerminalAttempt();
            return CommitVerifiedTerminal(verifiedTerminalEvidence);
        }
        // The verifier belongs to the authenticated producer, not the client.
        // Verification happens under the same retained lane, on a separate
        // copy so a verifier cannot mutate the bytes subsequently committed.
        // Any rejection consumes this terminal attempt, leaving the durable
        // admission unresolved. No synthetic evidence or automatic retry.
        // Narrow typed terminal producer. Only the authenticated local engine
        // may call this with its own live observation after the original
        // attended action. No action, authorization or retry is provided here.
        internal long CompleteObservedActivation(string[] originalFields,string originalNonce,
            long startedUnixMs,string[] afterFields)
        {
            BeginTerminalAttempt();
            if(admittedConsentLease!=null&&(!immediateEffectAttempted||immediateEffectStarted<=0||startedUnixMs!=immediateEffectStarted))
                throw new InvalidOperationException("IMMEDIATE_V2_EFFECT_START_REQUIRED");
            journal.RequireExistingLane(held);
            byte[] evidence=ViaLocalActivationEffect.Build(Intent,originalFields,originalNonce,startedUnixMs,afterFields);
            long revision=CommitVerifiedTerminal(evidence);
            observedActivationCompleted=true;
            return revision;
        }
        // Read back only this admission, on its original engine thread and
        // lane. The canonical effect must be the exact typed terminal record.
        // This prepares a DTO, not a signature, grant, or live observation.
        // The authenticated caller still verifies peer, STOP and key pins.
        internal ViaLocalImmediateActionReceiptV2 PrepareCompletedImmediateReceipt(
            ViaLocalImmediateActionRequestV2 request,string[] originalFields,
            string originalNonce,long lastJournalRevision,long issuedUnixMs)
        {
            if(Thread.CurrentThread.ManagedThreadId!=ownerThread||!observedActivationCompleted||preparedConsentRevision<=0)
                throw new InvalidOperationException("IMMEDIATE_V2_PRODUCER_TERMINAL_STATE");
            RequireAdmittedRequest(request);
            journal.RequireExistingLane(held);
            if(request==null||request.Protocol!=ViaLocalImmediateActionRequestV2.ProtocolName||
                request.Phase!="TRY_ONCE"||request.ActionId!=Intent.ActionId||
                request.Attempt!=Intent.Attempt||request.PayloadSha256!=Intent.PayloadHash||
                request.TargetSha256!=Intent.TargetHash||request.ContextSha256!=Intent.ContextHash||
                request.NativeNonce!=Intent.NativeRequestId||originalNonce!=Intent.NativeRequestId||
                request.NativeSha256!=Intent.NativeHash||request.EngineSha256!=Intent.EngineHash||
                request.ConsentRevision!=preparedConsentRevision||!String.IsNullOrEmpty(request.ReceiptSha256)||
                request.IssuedUnixMs<=0||issuedUnixMs<request.IssuedUnixMs)
                throw new InvalidOperationException("IMMEDIATE_V2_PRODUCER_RECEIPT_BINDING");
            var pair=ViaLocalOnDemandActivation.ParseEngineFields(originalFields,originalNonce);
            if(request.ClientSha256!=pair.Item2.ClientHash||request.Session!=pair.Item1.Session)
                throw new InvalidOperationException("IMMEDIATE_V2_PRODUCER_RECEIPT_PEER_PINS");
            var query=new ViaLocalActionReceiptContract.Query(request.Challenge,request.ActionId,
                request.Attempt,request.PayloadSha256,request.TargetSha256,request.ContextSha256);
            var candidate=journal.ReadVerifiedPreparedTerminal(originalFields,originalNonce,query,
                Intent.NativeHash,Intent.EngineHash,c=>ViaLocalActivationEffect.Verify(c,originalFields,originalNonce));
            if(candidate.Intent.Revision!=Intent.Revision||candidate.Revision-1!=Intent.Revision||
                candidate.Revision<=lastJournalRevision)
                throw new InvalidDataException("IMMEDIATE_V2_PRODUCER_RECEIPT_REVISION");
            byte[] raw=candidate.CopyEvidence();
            string digest=Hash(raw);
            if(digest!=candidate.EvidenceHash)
                throw new InvalidDataException("IMMEDIATE_V2_PRODUCER_RECEIPT_EVIDENCE");
            // The typed effect record contains both native start and observation
            // times; receipt issuance cannot precede either or predate TRY_ONCE.
            string[] parts=Encoding.ASCII.GetString(raw).Split('\n');
            long started=Positive(parts[7]),observed=Positive(parts[8]);
            if(started<request.IssuedUnixMs||observed<started||issuedUnixMs<observed)
                throw new InvalidDataException("IMMEDIATE_V2_PRODUCER_RECEIPT_CHRONOLOGY");
            var receipt=new ViaLocalImmediateActionReceiptV2(request.Challenge,Intent.ActionId,
                Intent.Attempt,Intent.PayloadHash,Intent.TargetHash,Intent.ContextHash,
                Intent.NativeRequestId,"completed",false,digest,digest,candidate.Revision,
                request.Pid,request.Session,request.ProcessCreationFiletime,request.ClientSha256,
                Intent.NativeHash,Intent.EngineHash,"LOCAL_ONLY",issuedUnixMs);
            receipt.Canonical(lastJournalRevision);
            return receipt;
        }
        // One signing attempt, only on the original engine thread and lane,
        // with evidence re-read from the successfully committed typed terminal.
        // The native caller must still authenticate the live peer and retain
        // the independently approved pin set. A signing failure is terminal.
        internal byte[] SignCompletedImmediateReceiptWithKey(CngKey key,string expectedKeyName,
            ViaLocalImmediateActionRequestV2 request,string[] originalFields,string originalNonce,
            string approvedClient,string receiptX,string receiptY,string statusX,string statusY,
            long lastJournalRevision,long issuedUnixMs,long nowUnixMs,
            out ViaLocalImmediateActionReceiptV2 receipt)
        {
            receipt=null;
            if(Thread.CurrentThread.ManagedThreadId!=ownerThread||receiptSigningAttempted||
                !observedActivationCompleted)
                throw new InvalidOperationException("IMMEDIATE_V2_PRODUCER_SIGN_STATE");
            journal.RequireExistingLane(held);
            receiptSigningAttempted=true;
            if(expectedKeyName==ViaLocalActionReceiptContract.AttestationKeyName)
                throw new InvalidOperationException("IMMEDIATE_V2_RECEIPT_KEY_PURPOSE");
            var completed=PrepareCompletedImmediateReceipt(request,originalFields,originalNonce,
                lastJournalRevision,issuedUnixMs);
            byte[] frame=completed.EncodeSignedWithKey(key,expectedKeyName,approvedClient,
                receiptX,receiptY,statusX,statusY,lastJournalRevision,nowUnixMs);
            receipt=completed;
            return frame;
        }

        // The caller supplies the same accepted TRY_ONCE object retained by
        // the authenticated exchange. No caller-supplied terminal digest,
        // signature or success flag enters this adapter.
        internal byte[] SignCompletedImmediateReceipt(ViaLocalImmediateActionSequenceGuard sequence,
            ViaLocalImmediateActionRequestV2 request,string[] originalFields,string originalNonce,
            string directory,string approvedClient,string receiptX,string receiptY,string statusX,string statusY,
            long lastJournalRevision)
        {
            if(sequence==null||Thread.CurrentThread.ManagedThreadId!=ownerThread||
                receiptSigningAttempted||!observedActivationCompleted)
                throw new InvalidOperationException("IMMEDIATE_V2_PRODUCER_SIGN_STATE");
            RequireAdmittedRequest(request);
            if(admittedSequence!=null&&!Object.ReferenceEquals(admittedSequence,sequence))
                throw new InvalidOperationException("IMMEDIATE_V2_PRODUCER_ADMITTED_SEQUENCE_CHANGED");
            journal.RequireExistingLane(held);
            sequence.RequirePendingTerminalRequest(request);
            long now=DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
            ViaLocalImmediateActionReceiptV2 receipt;
            byte[] frame;
            try {
                using(var key=ViaLocalActionReceiptContract.OpenApprovedReceiptKey(directory,
                    approvedClient,receiptX,receiptY,statusX,statusY))
                    frame=SignCompletedImmediateReceiptWithKey(key,ViaLocalActionReceiptContract.ReceiptKeyName,
                        request,originalFields,originalNonce,approvedClient,receiptX,receiptY,statusX,statusY,
                        lastJournalRevision,now,now,out receipt);
                sequence.BindTerminalReceiptDigest(receipt,receipt.EvidenceSha256,lastJournalRevision);
                signedReceiptSequence=sequence;
                return frame;
            } catch {
                receiptSigningAttempted=true;
                throw;
            }
        }

        // Only the producer which actually signed and bound the terminal
        // receipt can continue to AFTER. The original lease/thread remains
        // mandatory even for this read-only observation handoff.
        internal void RequireSignedReceiptAfterRequest(ViaLocalImmediateActionSequenceGuard sequence,
            ViaLocalImmediateActionRequestV2 request)
        {
            if(Thread.CurrentThread.ManagedThreadId!=ownerThread||signedReceiptSequence==null||
                !Object.ReferenceEquals(signedReceiptSequence,sequence)||!observedActivationCompleted)
                throw new InvalidOperationException("IMMEDIATE_V2_AFTER_PRODUCER_SIGN_STATE");
            RequireAdmittedConsent();
            journal.RequireExistingLane(held);
            sequence.RequirePendingAfterRequest(request);
        }

        internal byte[] SignCompletedAfterAttestation(ViaLocalImmediateActionSequenceGuard sequence,
            ViaLocalImmediateActionRequestV2 request,string[] originalFields,string originalNonce,string[] afterFields,
            string directory,string approvedClient,string attestationX,string attestationY,
            string receiptX,string receiptY,string statusX,string statusY)
        {
            RequireSignedReceiptAfterRequest(sequence,request);
            return sequence.SignObservedAfter(request,originalFields,originalNonce,afterFields,
                directory,approvedClient,attestationX,attestationY,receiptX,receiptY,statusX,statusY);
        }

        internal long CompleteVerified(byte[] evidence,Func<Binding,byte[],bool> verify)
        {
            BeginTerminalAttempt();
            journal.RequireExistingLane(held);
            if(evidence==null||evidence.Length==0||evidence.Length>MaxEvidence||verify==null)
                throw new ArgumentException("LOCAL_PRODUCER_TERMINAL_VERIFIER_REQUIRED");
            byte[] snapshot=(byte[])evidence.Clone();
            if(!verify(Intent,(byte[])snapshot.Clone()))
                throw new InvalidDataException("LOCAL_PRODUCER_TERMINAL_UNVERIFIED");
            return CommitVerifiedTerminal(snapshot);
        }
    }

    // Raw journal calls are reserved for non-producer stores (isolated tests
    // and existing journal clients). Even a damaged marker prevents bypass.
    internal void RecordAdmission(FileStream held,Binding intent)
    {
        RequireExistingLane(held);
        RequireRawMode();
        RecordAdmissionCore(held,intent);
    }
    void RecordAdmissionCore(FileStream held,Binding intent)
    {
        RequireExistingLane(held);
        if(intent==null)throw new ArgumentNullException("intent");
        string terminal=PathFor(intent.ActionId,intent.Attempt,".terminal.bin");
        string admission=PathFor(intent.ActionId,intent.Attempt,".intent.bin");
        string nonce=NoncePath(intent.NativeRequestId);
        RequireAbsent(terminal);
        RequireAbsent(admission);
        RequireAbsent(nonce);
        byte[] record=intent.Encode();
        // Reserve first so a crash between nonce/intent/commit cannot allow
        // another action to claim the same revision. Never erase/reuse it.
        ReserveRevision(held,intent.Revision,"admission",record);
        WriteNew(nonce,EncodeNonce(intent));
        WriteNew(admission,record);
        RequireNonce(intent);
        CommitRevision(held,intent.Revision,"admission",record);
    }
    internal void RecordTerminal(FileStream held,Binding intent,long revision,byte[] authoritativeEvidence)
    {
        RequireExistingLane(held);
        RequireRawMode();
        RecordTerminalCore(held,intent,revision,authoritativeEvidence);
    }
    void RecordTerminalCore(FileStream held,Binding intent,long revision,byte[] authoritativeEvidence)
    {
        RequireExistingLane(held);
        if(intent==null||revision<=intent.Revision||authoritativeEvidence==null||
           authoritativeEvidence.Length==0||authoritativeEvidence.Length>MaxEvidence)
            throw new ArgumentException("LOCAL_JOURNAL_TERMINAL");
        byte[] binding=intent.Encode();
        if(!Same(ReadProtected(PathFor(intent.ActionId,intent.Attempt,".intent.bin")),binding))
            throw new InvalidDataException("LOCAL_JOURNAL_INTENT_MISMATCH");
        RequireNonce(intent);
        RequireRevisionClaim(intent.Revision,"admission",binding);
        string terminal=PathFor(intent.ActionId,intent.Attempt,".terminal.bin");
        RequireAbsent(terminal);
        byte[] evidence=(byte[])authoritativeEvidence.Clone();
        var data=Ascii(String.Join("\n",new[]{TerminalSchema,Hash(binding),revision.ToString(Inv),Hash(evidence),
            Convert.ToBase64String(evidence)})+"\n");
        ReserveRevision(held,revision,"terminal",data);
        WriteNew(terminal,data);
        CommitRevision(held,revision,"terminal",data);
    }

    // Prepare the exact existing LITE wire canonical form using only the
    // authoritative persisted binding and evidence digest. The caller must
    // separately attest peer/process/session/binary identity, terminal evidence,
    // timestamp, and signing authority. No signing or IPC occurs here.
    internal byte[] PrepareProducerTerminal(ViaLocalActionReceiptContract.Query query,
        string currentNativeHash,string currentEngineHash,int pid,int session,long issuedUnix)
    {
        TerminalCandidate candidate=ReadProducerTerminal(query,currentNativeHash,currentEngineHash);
        Binding intent=candidate.Intent;
        return ViaLocalActionReceiptContract.CanonicalTerminal(query,intent.ActionId,intent.Attempt,
            intent.PayloadHash,intent.TargetHash,intent.ContextHash,candidate.EvidenceHash,
            candidate.Revision,pid,session,intent.NativeHash,intent.EngineHash,issuedUnix);
    }

    TerminalCandidate ReadProducerTerminal(ViaLocalActionReceiptContract.Query query,
        string currentNativeHash,string currentEngineHash)
    {
        RequireProducerMode();
        TerminalCandidate candidate=ReadTerminal(query,currentNativeHash,currentEngineHash);
        if(candidate.Intent.Revision%2!=1||candidate.Revision-1!=candidate.Intent.Revision)
            throw new InvalidDataException("LOCAL_PRODUCER_TERMINAL_SEQUENCE");
        return candidate;
    }

    // Read-only receipt-source adapter. The verifier is supplied by the
    // trusted native producer, not by the querying client. It must attest
    // authoritative terminal evidence, not merely its syntax or digest.
    // No default verifier, no fallback to raw mode, no repair/retry.
    internal TerminalCandidate ReadVerifiedProducerTerminal(ViaLocalActionReceiptContract.Query query,
        string currentNativeHash,string currentEngineHash,Func<TerminalCandidate,bool> verify)
    {
        if(verify==null)throw new ArgumentNullException("verify");
        TerminalCandidate candidate=ReadProducerTerminal(query,currentNativeHash,currentEngineHash);
        if(!verify(candidate))throw new InvalidDataException("LOCAL_PRODUCER_TERMINAL_UNVERIFIED");
        return candidate;
    }

    // Historical reconciliation is a consultation, not a second admission.
    // The marker fields and nonce must come from the original durable record,
    // the challenge and pins from the authenticated consultation context.
    // Observation expiry is deliberately not reapplied to historical reads.
    // Neither the marker nor journal is modified, even on a mismatch.
    internal TerminalCandidate ReadVerifiedPreparedTerminal(string[] fields,string originalNonce,
        ViaLocalActionReceiptContract.Query query,string currentNativeHash,string currentEngineHash,
        Func<TerminalCandidate,bool> verify)
    {
        if(verify==null)throw new ArgumentNullException("verify");
        var pair=ViaLocalOnDemandActivation.ParseEngineFields(fields,originalNonce);
        var b=ViaLocalOnDemandActivation.Build(pair.Item1,pair.Item2);
        if(query==null||query.ActionId!=b.ActionId||query.Attempt!=b.Attempt||
            query.PayloadHash!=b.PayloadHash||query.TargetHash!=b.TargetHash||query.ContextHash!=b.ContextHash||
            currentNativeHash!=b.NativeHash||currentEngineHash!=b.EngineHash)
            throw new InvalidDataException("LOCAL_PRODUCER_PREPARED_TERMINAL_BINDING");
        return ReadVerifiedProducerTerminal(query,currentNativeHash,currentEngineHash,candidate=>{
            if(candidate.Intent.NativeRequestId!=originalNonce)
                throw new InvalidDataException("LOCAL_PRODUCER_PREPARED_TERMINAL_NONCE");
            return verify(candidate);
        });
    }

    // Canonical compact JSON emitted by the ordered PowerShell V2 writer.
    // Accept only this narrow ASCII grammar: exact field order, no escaped
    // names/values, duplicate fields, alternate numbers or trailing bytes.
    sealed class ImmediateMarkerReader
    {
        readonly string raw;
        int offset;
        internal ImmediateMarkerReader(byte[] bytes)
        {
            if(bytes==null||bytes.Length==0||bytes.Length>MaxEvidence)
                throw new InvalidDataException("LOCAL_IMMEDIATE_MARKER_SIZE");
            raw=Decode(bytes);
        }
        void Expect(string token)
        {
            if(offset>raw.Length-token.Length||
                String.CompareOrdinal(raw,offset,token,0,token.Length)!=0)
                throw new InvalidDataException("LOCAL_IMMEDIATE_MARKER_JSON");
            offset+=token.Length;
        }
        internal string Field(string name,bool first)
        {
            Expect((first?"":",")+"\""+name+"\":\"");
            int start=offset;
            while(offset<raw.Length&&raw[offset]!='"') {
                char c=raw[offset++];
                if(!((c>='a'&&c<='z')||(c>='A'&&c<='Z')||
                    (c>='0'&&c<='9')||c=='-'||c=='_'||c=='.'))
                    throw new InvalidDataException("LOCAL_IMMEDIATE_MARKER_STRING");
            }
            if(offset==start)throw new InvalidDataException("LOCAL_IMMEDIATE_MARKER_STRING");
            string value=raw.Substring(start,offset-start);Expect("\"");return value;
        }
        internal long Number(string name)
        {
            Expect(",\""+name+"\":");
            int start=offset;
            while(offset<raw.Length&&raw[offset]>='0'&&raw[offset]<='9')offset++;
            return Positive(raw.Substring(start,offset-start));
        }
        internal void Begin() { Expect("{"); }
        internal void BeginFields() { Expect(",\"activation_fields\":{"); }
        internal void End()
        {
            Expect("}}");
            if(offset!=raw.Length)throw new InvalidDataException("LOCAL_IMMEDIATE_MARKER_TRAILING");
        }
    }

    // Read the original protected marker from the same directory as the
    // retained engine lane. The marker hash/device/PID/session must be
    // independently pinned by the authorized native host, never by a query.
    // This is not a reconciliation authorization or an action admission.
    internal TerminalCandidate ReadImmediateMarkerTerminal(string approvedMarkerHash,
        string approvedDevice,int approvedEnginePID,int approvedSession,string approvedClientHash,
        ViaLocalActionReceiptContract.Query query,string currentNativeHash,string currentEngineHash)
    {
        if(!Hex(approvedMarkerHash,64)||approvedDevice==null||approvedDevice.Length==0||
            approvedEnginePID<=0||approvedSession<=0||!Hex(approvedClientHash,64)||!Hex(currentNativeHash,64)||
            !Hex(currentEngineHash,64)||currentNativeHash==currentEngineHash)
            throw new ArgumentException("LOCAL_IMMEDIATE_MARKER_PIN");
        string directory=Path.GetDirectoryName(laneLock);
        CheckDirectory(directory);
        string marker=Path.Combine(directory,"via-local-slot-unreconciled.v1");
        CheckLeaf(marker);
        using(var stream=new FileStream(marker,FileMode.Open,FileAccess.Read,FileShare.Read)) {
            long length=stream.Length;
            if(length<=0||length>MaxEvidence)throw new InvalidDataException("LOCAL_IMMEDIATE_MARKER_SIZE");
            byte[] cipher=new byte[(int)length];byte[] plain=null;
            try {
                int offset=0;
                while(offset<cipher.Length) {
                    int count=stream.Read(cipher,offset,cipher.Length-offset);
                    if(count<=0)throw new EndOfStreamException();
                    offset+=count;
                }
                if(stream.Length!=length||Hash(cipher)!=approvedMarkerHash)
                    throw new InvalidDataException("LOCAL_IMMEDIATE_MARKER_PIN");
                plain=ProtectedData.Unprotect(cipher,null,DataProtectionScope.CurrentUser);
                var reader=new ImmediateMarkerReader(plain);
                reader.Begin();
                string schema=reader.Field("schema",true),state=reader.Field("state",false);
                string device=reader.Field("device_id",false),action=reader.Field("action_id",false);
                long attempt=reader.Number("attempt");
                string payload=reader.Field("payload_sha256",false),target=reader.Field("target_sha256",false);
                string context=reader.Field("context_sha256",false),nonce=reader.Field("native_nonce",false);
                long pid=reader.Number("engine_pid"),session=reader.Number("engine_session"),issued=reader.Number("issued_unix");
                string mode=reader.Field("mode",false);
                reader.BeginFields();
                string[] names={"hwnd","pid","thread","session","creation_filetime","image_sha256","title_sha256",
                    "action_id","attempt","observed_unix_ms","valid_until_unix_ms","grant_evidence_sha256",
                    "client_sha256","native_sha256","engine_sha256","foreground_hwnd","foreground_pid",
                    "foreground_thread","foreground_creation_filetime"};
                string[] fields=new string[names.Length];
                for(int i=0;i<names.Length;i++)fields[i]=reader.Field(names[i],i==0);
                reader.End();
                var pair=ViaLocalOnDemandActivation.ParseEngineFields(fields,nonce);
                var b=ViaLocalOnDemandActivation.Build(pair.Item1,pair.Item2);
                if(schema!="via.native-local-pending-binding.v2"||state!="PREPARED_UNCERTAIN_NO_REPLAY"||
                    mode!="LOCAL_ONLY"||device!=approvedDevice||pid!=approvedEnginePID||session!=approvedSession||
                    session!=pair.Item1.Session||pair.Item2.ClientHash!=approvedClientHash||attempt!=1||action!=b.ActionId||payload!=b.PayloadHash||
                    target!=b.TargetHash||context!=b.ContextHash||issued<pair.Item2.Observed/1000||
                    issued>(pair.Item2.ValidUntil-1)/1000)
                    throw new InvalidDataException("LOCAL_IMMEDIATE_MARKER_BINDING");
                return ReadVerifiedPreparedTerminal(fields,nonce,query,currentNativeHash,currentEngineHash,
                    candidate=>ViaLocalActivationEffect.Verify(candidate,fields,nonce));
            } finally {
                Array.Clear(cipher,0,cipher.Length);
                if(plain!=null)Array.Clear(plain,0,plain.Length);
            }
        }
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
        RequireRevisionClaim(intent.Revision,"admission",binding);
        byte[] terminal=ReadProtected(PathFor(query.ActionId,query.Attempt,".terminal.bin"));
        var f=Lines(terminal,5);
        if(f[0]!=TerminalSchema||f[1]!=Hash(binding)||!Hex(f[3],64))
            throw new InvalidDataException("LOCAL_JOURNAL_TERMINAL_BINDING");
        long revision=Positive(f[2]);
        byte[] evidence=Convert.FromBase64String(f[4]);
        if(revision<=intent.Revision||evidence.Length==0||evidence.Length>MaxEvidence||
           Convert.ToBase64String(evidence)!=f[4]||Hash(evidence)!=f[3])
            throw new InvalidDataException("LOCAL_JOURNAL_TERMINAL_EVIDENCE");
        RequireRevisionClaim(revision,"terminal",terminal);
        return new TerminalCandidate(intent,revision,f[3],evidence);
    }
}


// Shared v2 immediate-admission bytes. This is a pure compatibility codec,
// NOT an admission authority. Only the authenticated existing native producer
// may supply these values, under its original lane lock. No scheduler, slot,
// IPC registration, new grant, replay, provisioning or action is performed.
internal static class ViaLocalOnDemandActivation
{
    internal sealed class Target
    {
        internal long Window, CreationFiletime;
        internal int PID, Thread, Session;
        internal string Process, ImageHash, TitleHash;
    }
    internal sealed class Preparation
    {
        internal string ActionId, Nonce, GrantEvidence, ClientHash, NativeHash, EngineHash;
        internal int Attempt, ForegroundPID, ForegroundThread;
        internal long Observed, ValidUntil, ForegroundWindow, ForegroundCreation;
    }
    internal sealed class Consent
    {
        internal string ApprovalId, OwnerHash, DeviceHash, ActionId, PayloadHash, TargetHash,
            ClientHash, NativeHash, EngineHash;
        internal int Attempt;
        internal long Approved, Expires, Revision;
    }
    internal sealed class Bound
    {
        internal readonly string ActionId, PayloadHash, TargetHash, ContextHash, Nonce, NativeHash, EngineHash;
        internal readonly int Attempt;
        internal Bound(Preparation p,string payload,string target,string context)
        { ActionId=p.ActionId; Attempt=p.Attempt; PayloadHash=payload; TargetHash=target;
          ContextHash=context; Nonce=p.Nonce; NativeHash=p.NativeHash; EngineHash=p.EngineHash; }
    }
    static long PositiveDecimal(string value)
    {
        long n;
        if(!Int64.TryParse(value,NumberStyles.None,CultureInfo.InvariantCulture,out n)||n<=0||N(n)!=value)
            throw new ArgumentException("ACTIVATION_ON_DEMAND_ENGINE_NUMBER");
        return n;
    }
    static int PositiveInt(string value)
    {
        long n=PositiveDecimal(value);
        if(n>Int32.MaxValue)throw new ArgumentException("ACTIVATION_ON_DEMAND_ENGINE_NUMBER");
        return (int)n;
    }
    // Ordered wire shape mirrors the engine's exact 19-field dictionary.
    // No implicit coercion, slot fields, alternate attempt or legacy fallback.
    internal static Tuple<Target,Preparation> ParseEngineFields(string[] source,string nativeNonce)
    {
        return ParseEngineFieldsCore(source,nativeNonce,true);
    }
    // Only the local host may provide a fresh observed preparation. Its
    // grant-evidence slot must be empty until the protected store supplies
    // the exact consent. No placeholder digest or client-supplied grant.
    internal static Tuple<Target,Preparation> ParseUnsealedEngineFields(string[] source,string nativeNonce)
    {
        return ParseEngineFieldsCore(source,nativeNonce,false);
    }
    static Tuple<Target,Preparation> ParseEngineFieldsCore(string[] source,string nativeNonce,bool sealedFields)
    {
        if(source==null||source.Length!=19)throw new ArgumentException("ACTIVATION_ON_DEMAND_ENGINE_FIELDS");
        string[] f=(string[])source.Clone();
        var t=new Target { Window=PositiveDecimal(f[0]),PID=PositiveInt(f[1]),Thread=PositiveInt(f[2]),
            Session=PositiveInt(f[3]),CreationFiletime=PositiveDecimal(f[4]),Process="notepad",
            ImageHash=f[5],TitleHash=f[6] };
        var p=new Preparation { ActionId=f[7],Attempt=PositiveInt(f[8]),Nonce=nativeNonce,
            Observed=PositiveDecimal(f[9]),ValidUntil=PositiveDecimal(f[10]),GrantEvidence=f[11],
            ClientHash=f[12],NativeHash=f[13],EngineHash=f[14],ForegroundWindow=PositiveDecimal(f[15]),
            ForegroundPID=PositiveInt(f[16]),ForegroundThread=PositiveInt(f[17]),ForegroundCreation=PositiveDecimal(f[18]) };
        if(sealedFields)Build(t,p);
        else {
            Require(String.IsNullOrEmpty(p.GrantEvidence));
            Shape(t,p);
        }
        return Tuple.Create(t,p);
    }
    static string N(long n) { return n.ToString(CultureInfo.InvariantCulture); }
    static bool H(string s,int n)
    {
        if(s==null||s.Length!=n)return false;
        bool nonzero=false;
        foreach(char c in s) {
            if(!((c>='0'&&c<='9')||(c>='a'&&c<='f')))return false;
            if(c!='0')nonzero=true;
        }
        return nonzero;
    }
    static string Hash(params string[] fields)
    {
        using(var sha=SHA256.Create())
            return BitConverter.ToString(sha.ComputeHash(Encoding.ASCII.GetBytes(String.Join("\n",fields)+"\n"))).Replace("-","").ToLowerInvariant();
    }
    static void Require(bool valid)
    { if(!valid)throw new ArgumentException("ACTIVATION_ON_DEMAND_BINDING_INVALID"); }

    internal static string[] Intent(Target t,string action)
    {
        Require(t!=null&&H(action,64)&&t.Process=="notepad"&&t.Window>0&&t.PID>0&&t.Thread>0&&
            t.Session>0&&t.CreationFiletime>0&&H(t.ImageHash,64)&&H(t.TitleHash,64));
        return new[]{
            Hash("via.local-action.activation-payload.v1","windows.window.activate",N(t.Window),t.Process),
            Hash("via.local-action.activation-target.v1",N(t.Window),N(t.PID),N(t.Thread),N(t.Session),
                N(t.CreationFiletime),t.Process,t.ImageHash,t.TitleHash)
        };
    }
    static string[] Shape(Target t,Preparation p)
    {
        Require(p!=null);
        var intent=Intent(t,p.ActionId);
        Require(p.Attempt==1&&H(p.Nonce,32)&&p.Observed>0&&p.ValidUntil>p.Observed&&
            p.ValidUntil-p.Observed<=5000&&p.ForegroundWindow>0&&p.ForegroundWindow!=t.Window&&
            p.ForegroundPID>0&&p.ForegroundThread>0&&p.ForegroundCreation>0&&
            H(p.ClientHash,64)&&H(p.NativeHash,64)&&H(p.EngineHash,64));
        return intent;
    }
    internal static string[] ConsentEvidence(Target t,Preparation p,Consent c,
        string owner,string device,long currentRevision,long now)
    {
        var i=Shape(t,p);
        Require(c!=null&&c.ActionId==p.ActionId&&c.PayloadHash==i[0]&&c.TargetHash==i[1]&&c.Attempt==1&&
            H(c.ApprovalId,64)&&H(owner,64)&&H(device,64)&&c.OwnerHash==owner&&c.DeviceHash==device&&
            c.Revision>0&&c.Revision==currentRevision&&c.Approved>0&&c.Expires>c.Approved&&
            c.Expires-c.Approved<=60000&&p.Observed>=c.Approved&&now>=p.Observed&&now<p.ValidUntil&&
            p.ValidUntil<=c.Expires&&c.ClientHash==p.ClientHash&&c.NativeHash==p.NativeHash&&c.EngineHash==p.EngineHash);
        string approval=Hash("via.local-action.activation-owner-consent.v2",c.ApprovalId,c.OwnerHash,c.DeviceHash,
            c.ActionId,N(c.Attempt),c.PayloadHash,c.TargetHash,N(c.Approved),N(c.Expires),
            c.ClientHash,c.NativeHash,c.EngineHash,N(c.Revision),"LOCAL_ONLY","ATTENDED_SINGLE_ACTIVATION");
        return new[]{approval,Hash("via.local-action.activation-consent-evidence.v2",approval,p.Nonce,
            N(p.Observed),N(p.ValidUntil),"LOCAL_ONLY")};
    }
    // Same exact domain, field order and trailing LF as the LITE Go codec.
    internal static Bound Build(Target t,Preparation p)
    {
        var i=Shape(t,p);
        Require(H(p.GrantEvidence,64));
        return new Bound(p,i[0],i[1],Hash("via.local-action.activation-context.v2",p.ActionId,N(p.Attempt),
            i[0],i[1],p.Nonce,N(p.Observed),N(p.ValidUntil),p.GrantEvidence,p.ClientHash,p.NativeHash,p.EngineHash,
            N(p.ForegroundWindow),N(p.ForegroundPID),N(p.ForegroundThread),N(p.ForegroundCreation),
            "LOCAL_ONLY","IMMEDIATE_ATTENDED"));
    }
    // Consistency veto only: expectedPreparedContext must originate from the
    // independently authenticated durable client preparation; owner/device,
    // revision and now from trusted native sources. Caller must independently
    // verify STOP, current peer/process/pins, native nonce and lane ownership.
    // No action or signing is possible through this method.
    internal static Bound CheckPrepared(Target t,Preparation p,Consent c,string owner,string device,
        long currentRevision,long now,string expectedPreparedContext)
    {
        var evidence=ConsentEvidence(t,p,c,owner,device,currentRevision,now);
        Require(evidence[1]==p.GrantEvidence);
        var bound=Build(t,p);
        Require(H(expectedPreparedContext,64)&&bound.ContextHash==expectedPreparedContext);
        return bound;
    }
}

 // Exact canonical effect evidence shared with the LITE client. A valid
 // record proves consistency with a native producer observation, not that
 // the action was authorized or that the observation source was authentic.
 internal static class ViaLocalActivationEffect
 {
     const string Schema="via.local-action.activation-effect.v2";
     static string N(long x) { return x.ToString(CultureInfo.InvariantCulture); }
     static long ReadNumber(string x)
     {
         long n;
         if(!Int64.TryParse(x,NumberStyles.None,CultureInfo.InvariantCulture,out n)||n<=0||N(n)!=x)
             throw new InvalidDataException("LOCAL_ACTIVATION_EFFECT_NUMBER");
         return n;
     }
     internal static byte[] Build(ViaLocalActionJournal.Binding intent,string[] originalFields,
         string originalNonce,long startedUnixMs,string[] afterFields)
     {
         var pair=ViaLocalOnDemandActivation.ParseEngineFields(originalFields,originalNonce);
         var t=pair.Item1;var p=pair.Item2;var b=ViaLocalOnDemandActivation.Build(t,p);
         if(intent==null||intent.ActionId!=b.ActionId||intent.Attempt!=1||
            intent.PayloadHash!=b.PayloadHash||intent.TargetHash!=b.TargetHash||
            intent.ContextHash!=b.ContextHash||intent.NativeRequestId!=originalNonce||
            intent.NativeHash!=b.NativeHash||intent.EngineHash!=b.EngineHash||
            afterFields==null||afterFields.Length!=8)
             throw new InvalidDataException("LOCAL_ACTIVATION_EFFECT_BINDING");
         string[] after=(string[])afterFields.Clone();
         string[] expected={N(t.Window),N(t.PID),N(t.Thread),N(t.Session),N(t.CreationFiletime),t.ImageHash,t.TitleHash};
         for(int i=0;i<expected.Length;i++)
             if(after[i]!=expected[i])throw new InvalidDataException("LOCAL_ACTIVATION_EFFECT_TARGET");
         long observed=ReadNumber(after[7]);
         if(startedUnixMs<p.Observed||startedUnixMs>=p.ValidUntil||
            observed<startedUnixMs||observed-startedUnixMs>1000)
             throw new InvalidDataException("LOCAL_ACTIVATION_EFFECT_TIME");
         var fields=new[]{Schema,b.ActionId,"1",b.PayloadHash,b.TargetHash,b.ContextHash,originalNonce,
             N(startedUnixMs),after[7],after[0],after[1],after[2],after[3],after[4],after[5],after[6],
             "FOREGROUND_TARGET_CONFIRMED","LOCAL_ONLY"};
         return Encoding.ASCII.GetBytes(String.Join("\n",fields)+"\n");
     }
     internal static bool Verify(ViaLocalActionJournal.TerminalCandidate candidate,
         string[] originalFields,string originalNonce)
     {
         if(candidate==null)return false;
         try {
             byte[] raw=candidate.CopyEvidence();
             if(raw.Length==0||raw.Length>2048)return false;
             foreach(byte ch in raw)if(ch>127)return false;
             string[] f=Encoding.ASCII.GetString(raw).Split('\n');
             if(f.Length!=19||f[0]!=Schema||f[18]!="")return false;
             string[] after={f[9],f[10],f[11],f[12],f[13],f[14],f[15],f[8]};
             byte[] expected=Build(candidate.Intent,originalFields,originalNonce,ReadNumber(f[7]),after);
             if(raw.Length!=expected.Length)return false;
             for(int i=0;i<raw.Length;i++)if(raw[i]!=expected[i])return false;
             return true;
         } catch(ArgumentException) { return false; }
           catch(InvalidDataException) { return false; }
     }
 }


// Canonical preparation handoff, distinct from READY and terminal evidence.
// This codec neither authorizes an action nor opens an endpoint. Only an
// authenticated local host with the original retained lane may call it.
// Request codec only; parsing never establishes identity or permission.
internal sealed class ViaLocalImmediatePreparationRequestV2
{
    internal const string Protocol="via.companion.local-action.immediate-preparation-request.v2";
    internal const int MaxFrame=1024;
    internal readonly string Challenge,Action,Payload,Target,Owner,Device,Client,Native,Engine;
    internal readonly int PID,Session;
    internal readonly long Creation,LastRevision;
    static bool H(string s)
    {
        if(s==null||s.Length!=64)return false;
        bool nonzero=false;
        foreach(char ch in s){if(!((ch>='0'&&ch<='9')||(ch>='a'&&ch<='f')))return false;nonzero|=ch!='0';}
        return nonzero;
    }
    static long N(string s,long min,long max)
    {
        long n;
        if(!Int64.TryParse(s,NumberStyles.None,CultureInfo.InvariantCulture,out n)||n<min||n>max||
           s!=n.ToString(CultureInfo.InvariantCulture))throw new InvalidDataException("IMMEDIATE_PREPARATION_REQUEST_NUMBER");
        return n;
    }
    ViaLocalImmediatePreparationRequestV2(string[] f)
    {
        Challenge=f[1];Action=f[2];Payload=f[3];Target=f[4];Owner=f[5];Device=f[6];Client=f[7];Native=f[8];Engine=f[9];
        PID=(int)N(f[10],1,Int32.MaxValue);Session=(int)N(f[11],1,Int32.MaxValue);
        Creation=N(f[12],1,Int64.MaxValue);LastRevision=N(f[13],0,Int64.MaxValue-1);
    }
    internal static ViaLocalImmediatePreparationRequestV2 ParseFrame(byte[] frame)
    {
        if(frame==null||frame.Length==0||frame.Length>MaxFrame||frame[frame.Length-1]!=10)
            throw new InvalidDataException("IMMEDIATE_PREPARATION_REQUEST_FRAME");
        for(int i=0;i<frame.Length-1;i++)if(frame[i]<33||frame[i]>126)
            throw new InvalidDataException("IMMEDIATE_PREPARATION_REQUEST_ASCII");
        var f=Encoding.ASCII.GetString(frame,0,frame.Length-1).Split('|');
        if(f.Length!=14||f[0]!=Protocol||f[8]==f[9])throw new InvalidDataException("IMMEDIATE_PREPARATION_REQUEST_SHAPE");
        for(int i=1;i<=9;i++)if(!H(f[i]))throw new InvalidDataException("IMMEDIATE_PREPARATION_REQUEST_HASH");
        return new ViaLocalImmediatePreparationRequestV2(f);
    }
    // Only the native host's independently established values may be used.
    internal void RequireAuthenticatedPeer(int pid,int session,long creation,string client,string native,string engine)
    {
        if(PID!=pid||Session!=session||Creation!=creation||Client!=client||Native!=native||Engine!=engine)
            throw new InvalidOperationException("IMMEDIATE_PREPARATION_REQUEST_PEER");
    }
    internal void RequireIntent(string action,string payload,string target,string owner,string device,long lastRevision)
    {
        if(Action!=action||Payload!=payload||Target!=target||Owner!=owner||Device!=device||LastRevision!=lastRevision)
            throw new InvalidOperationException("IMMEDIATE_PREPARATION_REQUEST_INTENT");
    }
}
internal static class ViaLocalImmediatePreparationV2
{
    internal const string Protocol="via.companion.local-action.immediate-preparation.v2";
    internal const int MaxFrame=4096;
    static string N(long n) { return n.ToString(CultureInfo.InvariantCulture); }
    static bool H(string value,int length)
    {
        if(value==null||value.Length!=length)return false;
        bool nonzero=false;
        foreach(char ch in value) {
            if(!((ch>='0'&&ch<='9')||(ch>='a'&&ch<='f')))return false;
            if(ch!='0')nonzero=true;
        }
        return nonzero;
    }
    internal static byte[] Canonical(string[] fields,string nonce,string context,
        ViaLocalOnDemandActivation.Consent consent,string ownerHash,string deviceHash,long revision,long now,
        string challenge,int clientPid,int clientSession,long clientCreation,long lastRevision)
    {
        if(fields==null||fields.Length!=19||!H(challenge,64)||clientPid<=0||clientSession<=0||
            clientCreation<=0||lastRevision<0||lastRevision==Int64.MaxValue)
            throw new ArgumentException("IMMEDIATE_PREPARATION_TRUST_INVALID");
        var copy=(string[])fields.Clone();
        var pair=ViaLocalOnDemandActivation.ParseEngineFields(copy,nonce);
        var target=pair.Item1;var prep=pair.Item2;
        if(target.Session!=clientSession||prep.NativeHash==prep.EngineHash)
            throw new ArgumentException("IMMEDIATE_PREPARATION_PEER_BINDING");
        ViaLocalOnDemandActivation.CheckPrepared(target,prep,consent,ownerHash,deviceHash,revision,now,context);
        var result=new string[33];
        result[0]=Protocol;result[1]=challenge;result[2]=nonce;result[3]=context;
        Array.Copy(copy,0,result,4,19);
        result[23]=consent.ApprovalId;result[24]=ownerHash;result[25]=deviceHash;
        result[26]=N(consent.Approved);result[27]=N(consent.Expires);result[28]=N(revision);
        result[29]=N(clientPid);result[30]=N(clientSession);result[31]=N(clientCreation);result[32]=N(lastRevision);
        byte[] canonical=Encoding.ASCII.GetBytes(String.Join("\n",result)+"\n");
        if(canonical.Length+129>MaxFrame)throw new ArgumentException("IMMEDIATE_PREPARATION_OVERSIZE");
        return canonical;
    }
    // A caller must separately authenticate peer, consent store, STOP and lane.
    // The test seam accepts an isolated attestation key, never a status/receipt key.
    internal static byte[] EncodeSignedWithKey(CngKey key,string expectedKeyName,
        string approvedClient,string ax,string ay,string rx,string ry,string sx,string sy,
        string[] fields,string nonce,string context,ViaLocalOnDemandActivation.Consent consent,
        string ownerHash,string deviceHash,long revision,long now,string challenge,
        int clientPid,int clientSession,long clientCreation,long lastRevision)
    {
        if(fields==null||fields.Length!=19||fields[12]!=approvedClient)
            throw new ArgumentException("IMMEDIATE_PREPARATION_CLIENT_PIN");
        ViaLocalActionReceiptContract.ValidateAttestationKey(key,expectedKeyName,ax,ay,rx,ry,sx,sy);
        byte[] canonical=Canonical(fields,nonce,context,consent,ownerHash,deviceHash,revision,now,
            challenge,clientPid,clientSession,clientCreation,lastRevision);
        byte[] signature;
        using(var signer=new ECDsaCng(key))
            signature=signer.SignHash(ViaLocalActionReceiptContract.Digest(canonical));
        if(signature==null||signature.Length!=64)throw new CryptographicException("IMMEDIATE_PREPARATION_SIGNATURE");
        byte[] suffix=Encoding.ASCII.GetBytes(BitConverter.ToString(signature).Replace("-","").ToLowerInvariant()+"\n");
        var frame=new byte[canonical.Length+suffix.Length];
        Buffer.BlockCopy(canonical,0,frame,0,canonical.Length);
        Buffer.BlockCopy(suffix,0,frame,canonical.Length,suffix.Length);
        return frame;
    }
}


// Retain the original attended host lane and live peer predicate. This
// publisher only reads existing consent and signs preparation; it never
// provisions keys, starts a listener, consumes consent or runs an action.
internal sealed class ViaLocalImmediatePreparationPublisher
{
    readonly Func<bool> scope;
    readonly WaitHandle stop;
    readonly int thread=Thread.CurrentThread.ManagedThreadId;
    int attempted;
    internal ViaLocalImmediatePreparationPublisher(string lanePath,FileStream heldLane,WaitHandle stop,Func<bool> peerAndHostCurrent)
    {
        if(stop==null||peerAndHostCurrent==null)throw new ArgumentNullException("preparation scope");
        this.stop=stop;
        scope=ViaLocalActionJournal.BindRetainedListenerScope(lanePath,heldLane,peerAndHostCurrent);
        RequireCurrent();
    }
    void RequireCurrent()
    {
        if(Thread.CurrentThread.ManagedThreadId!=thread||stop.WaitOne(0)||!scope()||stop.WaitOne(0))
            throw new InvalidOperationException("IMMEDIATE_PREPARATION_LIVE_SCOPE");
    }
    internal byte[] SignFromStore(string directory,string device,string[] fields,string nonce,
        string expectedOwner,string expectedDevice,long expectedRevision,string challenge,int pid,int session,long creation,long lastRevision,
        string approvedClient,string ax,string ay,string rx,string ry,string sx,string sy)
    {
        return SignCore(directory,device,fields,nonce,expectedOwner,expectedDevice,expectedRevision,challenge,pid,session,creation,lastRevision,
            approvedClient,(copy,context,consent,now)=>{
                using(var key=ViaLocalActionReceiptContract.OpenApprovedAttestationKey(directory,approvedClient,ax,ay,rx,ry,sx,sy))
                    return ViaLocalImmediatePreparationV2.EncodeSignedWithKey(key,ViaLocalActionReceiptContract.AttestationKeyName,
                        approvedClient,ax,ay,rx,ry,sx,sy,copy,nonce,context,consent,expectedOwner,expectedDevice,expectedRevision,now,
                        challenge,pid,session,creation,lastRevision);
            });
    }
    // Same isolated-key qualification seam as the existing codec.
    internal byte[] SignFromStoreWithKey(CngKey key,string keyName,string directory,string device,string[] fields,string nonce,
        string expectedOwner,string expectedDevice,long expectedRevision,string challenge,int pid,int session,long creation,long lastRevision,
        string approvedClient,string ax,string ay,string rx,string ry,string sx,string sy)
    {
        return SignCore(directory,device,fields,nonce,expectedOwner,expectedDevice,expectedRevision,challenge,pid,session,creation,lastRevision,
            approvedClient,(copy,context,consent,now)=>ViaLocalImmediatePreparationV2.EncodeSignedWithKey(key,keyName,
                approvedClient,ax,ay,rx,ry,sx,sy,copy,nonce,context,consent,expectedOwner,expectedDevice,expectedRevision,now,
                challenge,pid,session,creation,lastRevision));
    }
    byte[] SignCore(string directory,string device,string[] fields,string nonce,string owner,string deviceHash,long revision,
        string challenge,int pid,int session,long creation,long lastRevision,string approvedClient,
        Func<string[],string,ViaLocalOnDemandActivation.Consent,long,byte[]> sign)
    {
        if(Interlocked.Exchange(ref attempted,1)!=0)
            throw new InvalidOperationException("IMMEDIATE_PREPARATION_ALREADY_ATTEMPTED");
        RequireCurrent();
        if(fields==null||fields.Length!=19||fields[12]!=approvedClient||revision<=0)
            throw new InvalidOperationException("IMMEDIATE_PREPARATION_HOST_BINDING");
        var copy=(string[])fields.Clone();
        var pair=ViaLocalOnDemandActivation.ParseEngineFields(copy,nonce);
        var bound=ViaLocalOnDemandActivation.Build(pair.Item1,pair.Item2);
        Func<ViaLocalOnDemandActivation.Consent> read=()=>{
            long actualRevision;
            var c=ViaLocalImmediateConsentStore.ReadCurrent(directory,device,bound.ActionId,bound.PayloadHash,bound.TargetHash,
                bound.Attempt,approvedClient,bound.NativeHash,bound.EngineHash,DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(),out actualRevision);
            if(c==null||actualRevision!=revision||c.OwnerHash!=owner||c.DeviceHash!=deviceHash)
                throw new InvalidOperationException("IMMEDIATE_PREPARATION_CONSENT_NOT_CURRENT");
            return c;
        };
        var consent=read();
        long now=DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        byte[] expected=ViaLocalImmediatePreparationV2.Canonical(copy,nonce,bound.ContextHash,consent,owner,deviceHash,revision,now,
            challenge,pid,session,creation,lastRevision);
        RequireCurrent();
        byte[] frame=sign(copy,bound.ContextHash,consent,now);
        RequireCurrent();
        var current=read();
        byte[] rechecked=ViaLocalImmediatePreparationV2.Canonical(copy,nonce,bound.ContextHash,current,owner,deviceHash,revision,
            DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(),challenge,pid,session,creation,lastRevision);
        if(!System.Linq.Enumerable.SequenceEqual(expected,rechecked)||frame==null||frame.Length!=expected.Length+129||
            !System.Linq.Enumerable.SequenceEqual(expected,System.Linq.Enumerable.Take(frame,expected.Length)))
            throw new InvalidOperationException("IMMEDIATE_PREPARATION_CHANGED_DURING_SIGNING");
        RequireCurrent();
        return frame;
    }
}
// Closed native-side state machine for the LITE ImmediateActivation.v2 request
// envelope. This validates phase semantics only; it does not open a pipe,
// authenticate a peer, grant consent, acquire a lane or execute an effect.
internal sealed class ViaLocalImmediateActionRequestV2
{
    internal const string ProtocolName = "via.companion.local-action.immediate-request.v2";
    internal const string PipeName = @"\\.\pipe\VIA.Companion.ImmediateActivation.v2";
    internal readonly string Protocol, Phase, Challenge, ActionId;
    internal readonly int Attempt, Pid, Session;
    internal readonly string PayloadSha256, TargetSha256, ContextSha256;
    internal readonly long ProcessCreationFiletime, ConsentRevision, IssuedUnixMs;
    internal readonly string NativeNonce, ClientSha256, NativeSha256, EngineSha256, ReceiptSha256;

    internal ViaLocalImmediateActionRequestV2(string protocol, string phase, string challenge,
        string actionId, int attempt, string payload, string target, string context,
        string nativeNonce, int pid, int session, long processCreationFiletime,
        string client, string native, string engine, long consentRevision,
        string receipt, long issuedUnixMs)
    {
        Protocol=protocol; Phase=phase; Challenge=challenge; ActionId=actionId;
        Attempt=attempt; PayloadSha256=payload; TargetSha256=target; ContextSha256=context;
        NativeNonce=nativeNonce; Pid=pid; Session=session;
        ProcessCreationFiletime=processCreationFiletime; ClientSha256=client;
        NativeSha256=native; EngineSha256=engine; ConsentRevision=consentRevision;
        ReceiptSha256=receipt; IssuedUnixMs=issuedUnixMs;
    }

    // The supplied identity is obtained by the native receiver from the
    // retained kernel pipe peer and independently approved binary pins.
    // This is a consistency veto, not an authentication or admission API.
    internal void RequireAuthenticatedPeer(int actualPid,int actualSession,long actualCreation,
        string approvedClient,string approvedNative,string approvedEngine)
    {
        ViaLocalImmediateActionSequenceGuard.Validate(this);
        if(Pid!=actualPid||Session!=actualSession||ProcessCreationFiletime!=actualCreation||
            ClientSha256!=approvedClient||NativeSha256!=approvedNative||EngineSha256!=approvedEngine)
            throw new InvalidOperationException("IMMEDIATE_V2_AUTHENTICATED_PEER_BINDING");
    }

    internal const int MaxFrame = 4096;
    static readonly System.Text.RegularExpressions.Regex WireField =
        new System.Text.RegularExpressions.Regex(@"\A *""([a-z0-9_]+)"" *: *(?:""([A-Za-z0-9._-]*)""|([0-9]+)) *\z",
            System.Text.RegularExpressions.RegexOptions.CultureInvariant);

    static void AddString(StringBuilder b,string name,string value,bool first)
    {
        if(!first)b.Append(',');
        b.Append('"').Append(name).Append("\":\"").Append(value).Append('"');
    }
    static void AddNumber(StringBuilder b,string name,long value)
    {
        b.Append(',').Append('"').Append(name).Append("\":").Append(value.ToString(CultureInfo.InvariantCulture));
    }

    // The request schema is intentionally closed and scalar-only. No JSON
    // escaping, nested object, command, executable, arguments or UI selector
    // can enter this native action protocol.
    internal byte[] EncodeFrame()
    {
        ViaLocalImmediateActionSequenceGuard.Validate(this);
        var b=new StringBuilder("{");
        AddString(b,"protocol",Protocol,true); AddString(b,"phase",Phase,false);
        AddString(b,"challenge",Challenge,false); AddString(b,"action_id",ActionId,false);
        AddNumber(b,"attempt",Attempt); AddString(b,"payload_sha256",PayloadSha256,false);
        AddString(b,"target_sha256",TargetSha256,false); AddString(b,"context_sha256",ContextSha256,false);
        AddString(b,"native_nonce",NativeNonce,false); AddNumber(b,"pid",Pid);
        AddNumber(b,"session",Session); AddNumber(b,"process_creation_filetime",ProcessCreationFiletime);
        AddString(b,"client_sha256",ClientSha256,false); AddString(b,"native_sha256",NativeSha256,false);
        AddString(b,"engine_sha256",EngineSha256,false); AddNumber(b,"consent_revision",ConsentRevision);
        AddString(b,"receipt_sha256",ReceiptSha256,false); AddNumber(b,"issued_unix_ms",IssuedUnixMs);
        b.Append("}\n");
        byte[] frame=Encoding.ASCII.GetBytes(b.ToString());
        if(frame.Length>MaxFrame)throw new FormatException("IMMEDIATE_V2_FRAME_OVERSIZE");
        return frame;
    }

    // Read exactly one bounded ASCII line. The caller must enforce its own
    // connection deadline. No StreamReader or buffered read-ahead is used:
    // bytes after the first LF remain available to the caller.
    internal static byte[] ReadFrame(System.IO.Stream stream,int maxWireBytes)
    {
        if(stream==null||maxWireBytes<2||maxWireBytes>MaxFrame)
            throw new ArgumentException("IMMEDIATE_V2_FRAME_READER_ARGUMENT");
        using(var bytes=new System.IO.MemoryStream()) {
            for(int i=0;i<maxWireBytes;i++) {
                int next=stream.ReadByte();
                if(next<0)throw new System.IO.EndOfStreamException("IMMEDIATE_V2_FRAME_TRUNCATED");
                if(next==10) {
                    if(bytes.Length==0)throw new FormatException("IMMEDIATE_V2_FRAME_EMPTY");
                    bytes.WriteByte(10);
                    return bytes.ToArray();
                }
                if(next<32||next>126)throw new FormatException("IMMEDIATE_V2_FRAME_ASCII");
                bytes.WriteByte((byte)next);
            }
        }
        throw new FormatException("IMMEDIATE_V2_FRAME_OVERSIZE");
    }

    internal static ViaLocalImmediateActionRequestV2 ParseFrame(byte[] frame)
    {
        if(frame==null||frame.Length<2||frame.Length>MaxFrame||frame[frame.Length-1]!=10)
            throw new FormatException("IMMEDIATE_V2_FRAME_BOUNDARY");
        for(int i=0;i<frame.Length-1;i++)
            if(frame[i]<32||frame[i]>126)throw new FormatException("IMMEDIATE_V2_FRAME_ASCII");
        string json=Encoding.ASCII.GetString(frame,0,frame.Length-1).Trim(' ');
        if(json.Length<2||json[0]!='{'||json[json.Length-1]!='}')
            throw new FormatException("IMMEDIATE_V2_FRAME_OBJECT");
        var values=new System.Collections.Generic.Dictionary<string,string>(StringComparer.Ordinal);
        var numeric=new System.Collections.Generic.HashSet<string>(StringComparer.Ordinal);
        string[] required={"protocol","phase","challenge","action_id","attempt","payload_sha256",
            "target_sha256","context_sha256","native_nonce","pid","session","process_creation_filetime",
            "client_sha256","native_sha256","engine_sha256","consent_revision","receipt_sha256","issued_unix_ms"};
        var numericNames=new System.Collections.Generic.HashSet<string>(new[]{"attempt","pid","session","process_creation_filetime","consent_revision","issued_unix_ms"},StringComparer.Ordinal);
        string body=json.Substring(1,json.Length-2);
        foreach(string part in body.Split(',')) {
            var match=WireField.Match(part);
            if(!match.Success)throw new FormatException("IMMEDIATE_V2_FRAME_FIELD");
            string key=match.Groups[1].Value;
            if(values.ContainsKey(key))throw new FormatException("IMMEDIATE_V2_FRAME_DUPLICATE");
            if(Array.IndexOf(required,key)<0)throw new FormatException("IMMEDIATE_V2_FRAME_UNKNOWN");
            bool isNumeric=match.Groups[3].Success;
            if(isNumeric!=numericNames.Contains(key))throw new FormatException("IMMEDIATE_V2_FRAME_TYPE");
            string value=match.Groups[isNumeric?3:2].Value;
            values.Add(key,value);
            if(isNumeric)numeric.Add(key);
        }
        if(values.Count!=required.Length)throw new FormatException("IMMEDIATE_V2_FRAME_FIELD_SET");
        foreach(string key in required)if(!values.ContainsKey(key))throw new FormatException("IMMEDIATE_V2_FRAME_FIELD_SET");
        Func<string,bool,long> readNumber=(name,allowZero)=>{
            string value=values[name];
            if(value.Length==0||(value.Length>1&&value[0]=='0'))throw new FormatException("IMMEDIATE_V2_FRAME_NUMBER");
            long number;
            if(!Int64.TryParse(value,NumberStyles.None,CultureInfo.InvariantCulture,out number)||
               (allowZero?number<0:number<=0))throw new FormatException("IMMEDIATE_V2_FRAME_NUMBER");
            return number;
        };
        long attempt=readNumber("attempt",false),pid=readNumber("pid",false),session=readNumber("session",false);
        if(attempt>Int32.MaxValue||pid>Int32.MaxValue||session>Int32.MaxValue)throw new FormatException("IMMEDIATE_V2_FRAME_NUMBER_RANGE");
        var request=new ViaLocalImmediateActionRequestV2(
            values["protocol"],values["phase"],values["challenge"],values["action_id"],(int)attempt,
            values["payload_sha256"],values["target_sha256"],values["context_sha256"],values["native_nonce"],
            (int)pid,(int)session,readNumber("process_creation_filetime",false),
            values["client_sha256"],values["native_sha256"],values["engine_sha256"],
            readNumber("consent_revision",true),values["receipt_sha256"],readNumber("issued_unix_ms",false));
        ViaLocalImmediateActionSequenceGuard.Validate(request);
        return request;
    }
}

// One exchange, one challenge, one immutable binding and one accepted phase
// transition at a time. Durable nonce consumption remains the responsibility
// of ViaLocalActionJournal. A rejected phase never advances this guard.
internal sealed class ViaLocalImmediateActionSequenceGuard
{
    readonly object gate = new object();
    ViaLocalImmediateActionRequestV2 before, tryOnce, after;
    ViaLocalImmediateActionAttestationV2 beforeAttestation;
    bool beforeSigningAttempted;
    string preparedReadyNonce;
    long preparedReadyRevision,preparedReadyValidUntil;
    string terminalReceiptDigest;
    long terminalReceiptIssuedUnixMs;

    static bool IsHex(string value, int length)
    {
        if(value==null||value.Length!=length)return false;
        bool nonzero=false;
        foreach(char c in value) {
            if(!((c>='0'&&c<='9')||(c>='a'&&c<='f')))return false;
            if(c!='0')nonzero=true;
        }
        return nonzero;
    }
    static void Require(bool ok,string code)
    { if(!ok)throw new ArgumentException(code); }

    internal static void Validate(ViaLocalImmediateActionRequestV2 r)
    {
        Require(r!=null,"IMMEDIATE_V2_REQUEST_REQUIRED");
        Require(r.Protocol==ViaLocalImmediateActionRequestV2.ProtocolName,"IMMEDIATE_V2_PROTOCOL");
        Require(r.Phase=="BEFORE"||r.Phase=="TRY_ONCE"||r.Phase=="AFTER","IMMEDIATE_V2_PHASE");
        Require(IsHex(r.Challenge,64)&&IsHex(r.ActionId,64)&&r.Attempt==1,"IMMEDIATE_V2_ACTION_BINDING");
        Require(IsHex(r.PayloadSha256,64)&&IsHex(r.TargetSha256,64)&&IsHex(r.ContextSha256,64),"IMMEDIATE_V2_DIGESTS");
        Require(r.Pid>0&&r.Session>0&&r.ProcessCreationFiletime>0&&r.IssuedUnixMs>0,"IMMEDIATE_V2_PROCESS_IDENTITY");
        Require(r.IssuedUnixMs<=DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()+1000&&
            r.IssuedUnixMs>=DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()-5000,"IMMEDIATE_V2_REQUEST_FRESHNESS");
        Require(IsHex(r.ClientSha256,64)&&IsHex(r.NativeSha256,64)&&IsHex(r.EngineSha256,64),"IMMEDIATE_V2_BINARY_PINS");
        if(r.Phase=="BEFORE") {
            Require(String.IsNullOrEmpty(r.NativeNonce)&&r.ConsentRevision==0&&String.IsNullOrEmpty(r.ReceiptSha256),
                "IMMEDIATE_V2_BEFORE_PHASE_FIELDS");
        } else {
            Require(IsHex(r.NativeNonce,32)&&r.ConsentRevision>0,"IMMEDIATE_V2_NATIVE_CONSENT_FIELDS");
            if(r.Phase=="TRY_ONCE")
                Require(String.IsNullOrEmpty(r.ReceiptSha256),"IMMEDIATE_V2_TRY_ONCE_RECEIPT");
            else
                Require(IsHex(r.ReceiptSha256,64),"IMMEDIATE_V2_AFTER_RECEIPT");
        }
    }

    static bool SameBinding(ViaLocalImmediateActionRequestV2 a,ViaLocalImmediateActionRequestV2 b)
    {
        return a.Protocol==b.Protocol&&a.Challenge==b.Challenge&&a.ActionId==b.ActionId&&
            a.Attempt==b.Attempt&&a.PayloadSha256==b.PayloadSha256&&a.TargetSha256==b.TargetSha256&&
            a.ContextSha256==b.ContextSha256&&a.Pid==b.Pid&&a.Session==b.Session&&
            a.ProcessCreationFiletime==b.ProcessCreationFiletime&&a.ClientSha256==b.ClientSha256&&
            a.NativeSha256==b.NativeSha256&&a.EngineSha256==b.EngineSha256;
    }

    internal void Accept(ViaLocalImmediateActionRequestV2 next)
    {
        Validate(next);
        lock(gate) {
            if(before==null) {
                if(next.Phase!="BEFORE")throw new InvalidOperationException("IMMEDIATE_V2_EXPECT_BEFORE");
                before=next;
                return;
            }
            if(!SameBinding(before,next))
                throw new InvalidOperationException("IMMEDIATE_V2_BINDING_CHANGED");
            if(tryOnce==null) {
                if(next.Phase!="TRY_ONCE"||next.IssuedUnixMs<=before.IssuedUnixMs)
                    throw new InvalidOperationException("IMMEDIATE_V2_EXPECT_TRY_ONCE");
                if(beforeAttestation==null||beforeAttestation.Outcome!="READY"||
                    next.IssuedUnixMs<beforeAttestation.IssuedUnixMs||
                    DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()-beforeAttestation.IssuedUnixMs>5000)
                    throw new InvalidOperationException("IMMEDIATE_V2_BEFORE_READY_REQUIRED");
                if(preparedReadyNonce!=null&&(next.NativeNonce!=preparedReadyNonce||
                    next.ConsentRevision!=preparedReadyRevision||
                    next.IssuedUnixMs>=preparedReadyValidUntil||
                    DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()>=preparedReadyValidUntil))
                    throw new InvalidOperationException("IMMEDIATE_V2_TRY_PREPARATION_CHANGED");
                tryOnce=next;
                return;
            }
            if(after!=null)throw new InvalidOperationException("IMMEDIATE_V2_TERMINAL");
            if(next.Phase!="AFTER"||next.IssuedUnixMs<=tryOnce.IssuedUnixMs||
               next.NativeNonce!=tryOnce.NativeNonce||next.ConsentRevision!=tryOnce.ConsentRevision)
                throw new InvalidOperationException("IMMEDIATE_V2_EXPECT_AFTER");
            if(terminalReceiptDigest==null||next.ReceiptSha256!=terminalReceiptDigest)
                throw new InvalidOperationException("IMMEDIATE_V2_TERMINAL_RECEIPT_NOT_BOUND");
            if(next.IssuedUnixMs<terminalReceiptIssuedUnixMs)
                throw new InvalidOperationException("IMMEDIATE_V2_AFTER_PRECEDES_TERMINAL_RECEIPT");
            after=next;
        }
    }

    // The authenticated producer supplies the verified receipt and its exact
    // protocol digest only after durable terminal read-back. This consistency
    // veto does not authenticate the signature, prove an effect or grant an action.
    // Called by the authenticated producer only after successful signing of
    // the BEFORE reply. This consistency check is not signature verification,
    // a live consent check or an execution grant. A refusal closes admission.
    internal void BindBeforeAttestation(ViaLocalImmediateActionAttestationV2 attestation)
    {
        lock(gate) {
            if(beforeSigningAttempted)
                throw new InvalidOperationException("IMMEDIATE_V2_READY_SIGN_ALREADY_ATTEMPTED");
            BindBeforeAttestationCore(attestation);
        }
    }

    private void BindBeforeAttestationCore(ViaLocalImmediateActionAttestationV2 attestation)
    {
        if(attestation==null)throw new ArgumentNullException("attestation");
        lock(gate) {
            if(before==null||beforeAttestation!=null||tryOnce!=null||after!=null)
                throw new InvalidOperationException("IMMEDIATE_V2_BEFORE_ATTESTATION_STATE");
            attestation.Canonical(DateTimeOffset.UtcNow.ToUnixTimeMilliseconds());
            if(attestation.Phase!="BEFORE"||attestation.Challenge!=before.Challenge||
                attestation.ActionId!=before.ActionId||attestation.Attempt!=before.Attempt||
                attestation.PayloadSha256!=before.PayloadSha256||attestation.TargetSha256!=before.TargetSha256||
                attestation.ContextSha256!=before.ContextSha256||attestation.Pid!=before.Pid||
                attestation.Session!=before.Session||attestation.ProcessCreationFiletime!=before.ProcessCreationFiletime||
                attestation.ClientSha256!=before.ClientSha256||attestation.NativeSha256!=before.NativeSha256||
                attestation.EngineSha256!=before.EngineSha256||attestation.IssuedUnixMs<before.IssuedUnixMs)
                throw new InvalidOperationException("IMMEDIATE_V2_BEFORE_ATTESTATION_BINDING");
            beforeAttestation=attestation;
        }
    }

    // The host must authenticate the peer, durable owner consent, STOP and
    // live observation before entry. No grant, action or listener is created.
    // The READY DTO is derived only from the retained typed preparation.
    internal byte[] SignPreparedBeforeReady(ViaLocalImmediateActionRequestV2 request,
        string[] fields,string nonce,ViaLocalOnDemandActivation.Consent consent,
        string owner,string device,long currentRevision,string directory,string approvedClient,
        string attestationX,string attestationY,string receiptX,string receiptY,
        string statusX,string statusY)
    {
        lock(gate) {
            BeginReadySigningAttempt(request);
            return SignPreparedBeforeReadyCore(request,fields,nonce,consent,owner,device,currentRevision,
                directory,approvedClient,attestationX,attestationY,receiptX,receiptY,statusX,statusY);
        }
    }

    void BeginReadySigningAttempt(ViaLocalImmediateActionRequestV2 request)
    {
        if(before==null||!Object.ReferenceEquals(before,request)||beforeAttestation!=null||
            beforeSigningAttempted||tryOnce!=null||after!=null)
            throw new InvalidOperationException("IMMEDIATE_V2_READY_SIGN_STATE");
        beforeSigningAttempted=true;
        Validate(request);
    }

    // Production engine entry: read existing protected owner consent by
    // exact action and binary pins; never create, consume or renew it here.
    // TRY_ONCE must still acquire the live one-use durable consent lease.
    internal byte[] SignPreparedBeforeReadyFromStore(ViaLocalImmediateActionRequestV2 request,
        string[] fields,string nonce,string directory,string deviceId,string approvedClient,
        string attestationX,string attestationY,string receiptX,string receiptY,string statusX,string statusY)
    {
        lock(gate) {
            BeginReadySigningAttempt(request);
            long revision;
            var consent=ViaLocalImmediateConsentStore.ReadCurrent(directory,deviceId,request.ActionId,
                request.PayloadSha256,request.TargetSha256,request.Attempt,request.ClientSha256,
                request.NativeSha256,request.EngineSha256,DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(),out revision);
            if(consent==null)
                throw new InvalidOperationException("IMMEDIATE_V2_READY_CONSENT_NOT_CURRENT");
            return SignPreparedBeforeReadyCore(request,fields,nonce,consent,consent.OwnerHash,consent.DeviceHash,
                revision,directory,approvedClient,attestationX,attestationY,receiptX,receiptY,statusX,statusY);
        }
    }

    byte[] SignPreparedBeforeReadyCore(ViaLocalImmediateActionRequestV2 request,
        string[] fields,string nonce,ViaLocalOnDemandActivation.Consent consent,
        string owner,string device,long currentRevision,string directory,string approvedClient,
        string attestationX,string attestationY,string receiptX,string receiptY,string statusX,string statusY)
    {
        long now=DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        var pair=ViaLocalOnDemandActivation.ParseEngineFields(fields,nonce);
        var bound=ViaLocalOnDemandActivation.CheckPrepared(pair.Item1,pair.Item2,consent,
            owner,device,currentRevision,now,request.ContextSha256);
        if(request.ActionId!=bound.ActionId||request.Attempt!=bound.Attempt||
            request.PayloadSha256!=bound.PayloadHash||request.TargetSha256!=bound.TargetHash||
            request.NativeSha256!=bound.NativeHash||request.EngineSha256!=bound.EngineHash||
            request.ClientSha256!=pair.Item2.ClientHash||request.ClientSha256!=approvedClient||
            request.Session!=pair.Item1.Session||now<request.IssuedUnixMs)
            throw new InvalidOperationException("IMMEDIATE_V2_READY_PREPARATION_BINDING");
        var ready=new ViaLocalImmediateActionAttestationV2("BEFORE",request.Challenge,
            bound.ActionId,bound.Attempt,bound.PayloadHash,bound.TargetHash,bound.ContextHash,
            "READY",bound.ContextHash,"","",false,"",0,request.Pid,request.Session,
            request.ProcessCreationFiletime,request.ClientSha256,bound.NativeHash,bound.EngineHash,now);
        byte[] frame=ready.EncodeSigned(directory,approvedClient,attestationX,attestationY,
            receiptX,receiptY,statusX,statusY,now);
        if(DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()>=pair.Item2.ValidUntil)
            throw new InvalidOperationException("IMMEDIATE_V2_READY_PREPARATION_EXPIRED");
        BindBeforeAttestationCore(ready);
        preparedReadyNonce=bound.Nonce;
        preparedReadyRevision=currentRevision;
        preparedReadyValidUntil=pair.Item2.ValidUntil;
        return frame;
    }

    bool preparedAdmissionAttempted;
    // Only the exact retained TRY_ONCE following a real signed preparation
    // can enter this production path. A fixture/raw READY binding is not
    // authority. Consuming this attempt cannot be undone by a later failure.
    internal void BeginPreparedAdmissionAttempt(ViaLocalImmediateActionRequestV2 request)
    {
        lock(gate) {
            if(request==null||!Object.ReferenceEquals(tryOnce,request)||after!=null||
                terminalReceiptDigest!=null||preparedAdmissionAttempted||
                !beforeSigningAttempted||preparedReadyNonce==null||
                preparedReadyNonce!=request.NativeNonce||preparedReadyRevision!=request.ConsentRevision||
                DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()>=preparedReadyValidUntil)
                throw new InvalidOperationException("IMMEDIATE_V2_PREPARED_ADMISSION_STATE");
            preparedAdmissionAttempted=true;
            Validate(request);
        }
    }

    internal void RequirePendingTerminalRequest(ViaLocalImmediateActionRequestV2 request)
    {
        lock(gate) {
            if(request==null||!Object.ReferenceEquals(tryOnce,request)||after!=null||terminalReceiptDigest!=null)
                throw new InvalidOperationException("IMMEDIATE_V2_TERMINAL_REQUEST_NOT_PENDING");
        }
    }

    internal void BindTerminalReceiptDigest(ViaLocalImmediateActionReceiptV2 receipt,
        string receiptSha256,long lastJournalRevision)
    {
        Require(receipt!=null&&IsHex(receiptSha256,64),"IMMEDIATE_V2_TERMINAL_RECEIPT_DIGEST");
        lock(gate) {
            if(tryOnce==null||after!=null||terminalReceiptDigest!=null)
                throw new InvalidOperationException("IMMEDIATE_V2_TERMINAL_RECEIPT_BIND_STATE");
            receipt.Canonical(lastJournalRevision);
            // Go V97 sends the verified receipt's EvidenceSHA256 in AFTER.
            if(receiptSha256!=receipt.EvidenceSha256)
                throw new InvalidOperationException("IMMEDIATE_V2_TERMINAL_EVIDENCE_DIGEST_MISMATCH");
            if(receipt.Outcome!="completed"||receipt.NeverAdmitted||
                receipt.Challenge!=tryOnce.Challenge||receipt.ActionId!=tryOnce.ActionId||
                receipt.Attempt!=tryOnce.Attempt||receipt.PayloadSha256!=tryOnce.PayloadSha256||
                receipt.TargetSha256!=tryOnce.TargetSha256||receipt.ContextSha256!=tryOnce.ContextSha256||
                receipt.NativeNonce!=tryOnce.NativeNonce||receipt.Pid!=tryOnce.Pid||
                receipt.Session!=tryOnce.Session||receipt.ProcessCreationFiletime!=tryOnce.ProcessCreationFiletime||
                receipt.ClientSha256!=tryOnce.ClientSha256||receipt.NativeSha256!=tryOnce.NativeSha256||
                receipt.EngineSha256!=tryOnce.EngineSha256)
                throw new InvalidOperationException("IMMEDIATE_V2_TERMINAL_RECEIPT_EXCHANGE");
            long now=DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
            if(receipt.IssuedUnixMs<tryOnce.IssuedUnixMs||receipt.IssuedUnixMs>now+1000||
                receipt.IssuedUnixMs<now-5000)
                throw new InvalidOperationException("IMMEDIATE_V2_TERMINAL_RECEIPT_TIME");
            terminalReceiptIssuedUnixMs=receipt.IssuedUnixMs;
            terminalReceiptDigest=receiptSha256;
        }
    }

    // The host supplies a new, independently obtained native foreground
    // observation, not the terminal proof or a client-supplied digest.
    // No action or signing is performed by this preparation helper.
    internal ViaLocalImmediateActionAttestationV2 PrepareObservedAfter(
        ViaLocalImmediateActionRequestV2 request,string[] originalFields,
        string originalNonce,string[] afterFields)
    {
        lock(gate) {
            if(after==null||!Object.ReferenceEquals(after,request)||terminalReceiptDigest==null)
                throw new InvalidOperationException("IMMEDIATE_V2_AFTER_OBSERVATION_STATE");
            Validate(request);
            long now=DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
            var pair=ViaLocalOnDemandActivation.ParseEngineFields(originalFields,originalNonce);
            var t=pair.Item1;var p=pair.Item2;
            var bound=ViaLocalOnDemandActivation.Build(t,p);
            if(bound.ActionId!=request.ActionId||bound.Attempt!=request.Attempt||
                bound.PayloadHash!=request.PayloadSha256||bound.TargetHash!=request.TargetSha256||
                bound.ContextHash!=request.ContextSha256||bound.Nonce!=request.NativeNonce||
                bound.NativeHash!=request.NativeSha256||bound.EngineHash!=request.EngineSha256||
                p.ClientHash!=request.ClientSha256||t.Session!=request.Session||
                afterFields==null||afterFields.Length!=8)
                throw new InvalidOperationException("IMMEDIATE_V2_AFTER_PREPARATION_BINDING");
            var fields=(string[])afterFields.Clone();
            var inv=CultureInfo.InvariantCulture;
            string[] expected={t.Window.ToString(inv),t.PID.ToString(inv),t.Thread.ToString(inv),
                t.Session.ToString(inv),t.CreationFiletime.ToString(inv),t.ImageHash,t.TitleHash};
            for(int index=0;index<expected.Length;index++)
                if(fields[index]!=expected[index])
                    throw new InvalidDataException("IMMEDIATE_V2_AFTER_OBSERVATION_TARGET");
            long observed;
            if(!Int64.TryParse(fields[7],NumberStyles.None,inv,out observed)||observed.ToString(inv)!=fields[7]||
                observed<request.IssuedUnixMs||observed<=terminalReceiptIssuedUnixMs||
                observed>now||now-observed>1000)
                throw new InvalidDataException("IMMEDIATE_V2_AFTER_OBSERVATION_TIME");
            string canonical=String.Join("\n",new[]{"via.local-action.independent-post-observation.v2",
                request.Challenge,bound.ActionId,"1",bound.PayloadHash,bound.TargetHash,bound.ContextHash,
                terminalReceiptDigest,bound.Nonce,request.ConsentRevision.ToString(inv),
                String.Join("\n",fields),"LOCAL_ONLY"})+"\n";
            string digest=BitConverter.ToString(ViaLocalActionReceiptContract.Digest(
                Encoding.ASCII.GetBytes(canonical))).Replace("-","").ToLowerInvariant();
            var result=new ViaLocalImmediateActionAttestationV2("AFTER",request.Challenge,
                bound.ActionId,bound.Attempt,bound.PayloadHash,bound.TargetHash,bound.ContextHash,
                "POST_OBSERVED","",terminalReceiptDigest,digest,true,bound.Nonce,request.ConsentRevision,
                request.Pid,request.Session,request.ProcessCreationFiletime,request.ClientSha256,
                bound.NativeHash,bound.EngineHash,now);
            result.Canonical(now);
            return result;
        }
    }

    internal void RequirePendingAfterRequest(ViaLocalImmediateActionRequestV2 request)
    {
        lock(gate) {
            if(after==null||!Object.ReferenceEquals(after,request)||terminalReceiptDigest==null||afterSigningAttempted)
                throw new InvalidOperationException("IMMEDIATE_V2_AFTER_SIGN_STATE");
        }
    }

    bool afterSigningAttempted;
    // One attempt with the separate approved attestation key. The host
    // retains and authenticates the peer and supplies a fresh OS observation.
    internal byte[] SignObservedAfter(ViaLocalImmediateActionRequestV2 request,
        string[] originalFields,string originalNonce,string[] afterFields,
        string directory,string approvedClient,string attestationX,string attestationY,
        string receiptX,string receiptY,string statusX,string statusY)
    {
        lock(gate) {
            if(after==null||!Object.ReferenceEquals(after,request)||afterSigningAttempted)
                throw new InvalidOperationException("IMMEDIATE_V2_AFTER_SIGN_STATE");
            afterSigningAttempted=true;
            var attestation=PrepareObservedAfter(request,originalFields,originalNonce,afterFields);
            return attestation.EncodeSigned(directory,approvedClient,attestationX,attestationY,
                receiptX,receiptY,statusX,statusY,DateTimeOffset.UtcNow.ToUnixTimeMilliseconds());
        }
    }

    internal string CurrentPhase
    {
        get {
            lock(gate) {
                if(after!=null)return "AFTER";
                if(tryOnce!=null)return "TRY_ONCE";
                if(before!=null)return "BEFORE";
                return "";
            }
        }
    }
}


// Native encoder for the distinct LITE ImmediateReceipt.v2 signed terminal.
// This class only canonicalizes and encodes a signature supplied by the
// authenticated producer after durable read-back. It never signs, authorizes,
// executes or claims a terminal outcome on its own.
internal sealed class ViaLocalImmediateActionReceiptV2
{
    internal const string ProtocolName = "via.companion.local-action.immediate-receipt.v2";
    internal const int MaxFrame = 6144;

    internal readonly string Challenge, ActionId, PayloadSha256, TargetSha256, ContextSha256;
    internal readonly string NativeNonce, Outcome, EvidenceSha256, EffectSha256;
    internal readonly string ClientSha256, NativeSha256, EngineSha256, Mode;
    internal readonly int Attempt, Pid, Session;
    internal readonly bool NeverAdmitted;
    internal readonly long Revision, ProcessCreationFiletime, IssuedUnixMs;

    internal ViaLocalImmediateActionReceiptV2(string challenge,string actionId,int attempt,
        string payload,string target,string context,string nativeNonce,string outcome,bool neverAdmitted,
        string evidence,string effect,long revision,int pid,int session,long processCreationFiletime,
        string client,string native,string engine,string mode,long issuedUnixMs)
    {
        Challenge=challenge;ActionId=actionId;Attempt=attempt;PayloadSha256=payload;TargetSha256=target;
        ContextSha256=context;NativeNonce=nativeNonce;Outcome=outcome;NeverAdmitted=neverAdmitted;
        EvidenceSha256=evidence;EffectSha256=effect;Revision=revision;Pid=pid;Session=session;
        ProcessCreationFiletime=processCreationFiletime;ClientSha256=client;NativeSha256=native;
        EngineSha256=engine;Mode=mode;IssuedUnixMs=issuedUnixMs;
    }

    static bool IsHex(string value,int length)
    {
        if(value==null||value.Length!=length)return false;
        bool nonzero=false;
        foreach(char c in value) {
            if(!((c>='0'&&c<='9')||(c>='a'&&c<='f')))return false;
            if(c!='0')nonzero=true;
        }
        return nonzero;
    }
    static string N(long value)
    { if(value<=0)throw new ArgumentException("IMMEDIATE_V2_RECEIPT_NUMBER");return value.ToString(CultureInfo.InvariantCulture); }
    static string Hex(byte[] value)
    { return BitConverter.ToString(value).Replace("-","").ToLowerInvariant(); }

    void Validate(long lastRevision)
    {
        if(!IsHex(Challenge,64)||!IsHex(ActionId,64)||Attempt!=1||
           !IsHex(PayloadSha256,64)||!IsHex(TargetSha256,64)||!IsHex(ContextSha256,64)||
           !IsHex(NativeNonce,32)||!IsHex(EvidenceSha256,64)||
           !IsHex(ClientSha256,64)||!IsHex(NativeSha256,64)||!IsHex(EngineSha256,64)||
           Pid<=0||Session<=0||ProcessCreationFiletime<=0||IssuedUnixMs<=0||
           Revision<=lastRevision||Revision>Int64.MaxValue||lastRevision<0||Mode!="LOCAL_ONLY")
            throw new ArgumentException("IMMEDIATE_V2_RECEIPT_BINDING");
        if(Outcome=="completed") {
            if(NeverAdmitted||!IsHex(EffectSha256,64))
                throw new ArgumentException("IMMEDIATE_V2_RECEIPT_COMPLETED_EVIDENCE");
        } else if(Outcome=="busy"||Outcome=="unavailable"||Outcome=="denied") {
            if(!NeverAdmitted||!String.IsNullOrEmpty(EffectSha256))
                throw new ArgumentException("IMMEDIATE_V2_RECEIPT_NONADMISSION");
        } else throw new ArgumentException("IMMEDIATE_V2_RECEIPT_OUTCOME");
    }

    internal byte[] Canonical(long lastRevision)
    {
        Validate(lastRevision);
        string canonical=String.Join("\n",new[]{
            ProtocolName,Challenge,ActionId,Attempt.ToString(CultureInfo.InvariantCulture),
            PayloadSha256,TargetSha256,ContextSha256,NativeNonce,Outcome,
            NeverAdmitted?"true":"false",EvidenceSha256,EffectSha256,
            N(Revision),N(Pid),N(Session),N(ProcessCreationFiletime),
            ClientSha256,NativeSha256,EngineSha256,Mode,N(IssuedUnixMs)
        })+"\n";
        return Encoding.ASCII.GetBytes(canonical);
    }

    // Production signing entry point for a caller that has already read back
    // and independently verified this exact terminal candidate. The DTO is a
    // serialization value, not evidence of admission or terminal durability.
    // Key access is owner-pinned and non-exportable; no key is created here.
    // Testable/key-injected variant: callers must provide the exact approved
    // key name and public pins. ValidateKey enforces non-exportability, usage,
    // algorithm, key-name separation and the public pin. Production callers
    // should use EncodeSigned(directory,...) below, which opens the approved
    // owner key through the protected public-pin document.
    internal byte[] EncodeSignedWithKey(CngKey key,string expectedKeyName,string approvedClientSha256,
        string receiptX,string receiptY,string statusX,string statusY,long lastRevision,long nowUnixMs)
    {
        if(key==null)throw new ArgumentNullException("key");
        if(approvedClientSha256!=ClientSha256)
            throw new InvalidOperationException("IMMEDIATE_V2_RECEIPT_CLIENT_PIN");
        if(nowUnixMs<=0||IssuedUnixMs>nowUnixMs+1000||IssuedUnixMs<nowUnixMs-5000)
            throw new InvalidOperationException("IMMEDIATE_V2_RECEIPT_FRESHNESS");
        ViaLocalActionReceiptContract.ValidateKey(key,expectedKeyName,receiptX,receiptY,statusX,statusY);
        byte[] canonical=Canonical(lastRevision);
        byte[] signature;
        using(var signer=new ECDsaCng(key))
            signature=signer.SignHash(ViaLocalActionReceiptContract.Digest(canonical));
        if(signature==null||signature.Length!=64)
            throw new CryptographicException("IMMEDIATE_V2_RECEIPT_SIGNATURE");
        return Encode(signature,lastRevision);
    }

    // Production signing entry point for a caller that has already read back
    // and independently verified this exact terminal candidate. The DTO is a
    // serialization value, not evidence of admission or terminal durability.
    // Key access is owner-pinned and non-exportable; no key is created here.
    internal byte[] EncodeSigned(string directory,string approvedClientSha256,
        string receiptX,string receiptY,string statusX,string statusY,long lastRevision,long nowUnixMs)
    {
        if(approvedClientSha256!=ClientSha256)
            throw new InvalidOperationException("IMMEDIATE_V2_RECEIPT_CLIENT_PIN");
        using(var key=ViaLocalActionReceiptContract.OpenApprovedReceiptKey(directory,
            approvedClientSha256,receiptX,receiptY,statusX,statusY))
            return EncodeSignedWithKey(key,ViaLocalActionReceiptContract.ReceiptKeyName,
                approvedClientSha256,receiptX,receiptY,statusX,statusY,lastRevision,nowUnixMs);
    }

    internal byte[] Encode(byte[] p1363Signature,long lastRevision)
    {
        if(p1363Signature==null||p1363Signature.Length!=64)
            throw new ArgumentException("IMMEDIATE_V2_RECEIPT_SIGNATURE_LENGTH");
        // Construct the exact signed bytes first; caller is responsible for
        // signing SHA-256(Canonical(...)) using the owner-approved receipt key.
        byte[] canonical=Canonical(lastRevision);
        string[] fields=Encoding.ASCII.GetString(canonical).Split('\n');
        if(fields.Length!=22||fields[21]!="")throw new InvalidOperationException("IMMEDIATE_V2_RECEIPT_CANONICAL_FIELDS");
        string[] names={"protocol","challenge","action_id","attempt","payload_sha256","target_sha256",
            "context_sha256","native_nonce","outcome","never_admitted","evidence_sha256","effect_sha256",
            "revision","pid","session","process_creation_filetime","client_sha256","native_sha256",
            "engine_sha256","mode","issued_unix_ms"};
        var json=new StringBuilder("{");
        for(int i=0;i<names.Length;i++) {
            if(i!=0)json.Append(',');
            json.Append('"').Append(names[i]).Append("\":");
            bool literal=i==3||i==9||i==12||i==13||i==14||i==15||i==20;
            if(!literal)json.Append('"');
            json.Append(fields[i]);
            if(!literal)json.Append('"');
        }
        json.Append(",\"signature\":\"").Append(Hex(p1363Signature)).Append("\"}\n");
        byte[] frame=Encoding.ASCII.GetBytes(json.ToString());
        if(frame.Length>MaxFrame)throw new InvalidOperationException("IMMEDIATE_V2_RECEIPT_FRAME_OVERSIZE");
        return frame;
    }
}


// Signed response envelope for the two non-terminal phases of the same
// ImmediateActivation.v2 exchange. TRY_ONCE continues to use the distinct
// ImmediateReceipt.v2 terminal receipt above. This class only validates and
// serializes canonical response bytes; it does not observe a window, obtain
// consent, acquire a lane, sign, admit or execute an action.
internal sealed class ViaLocalImmediateActionAttestationV2
{
    internal const string ProtocolName = "via.companion.local-action.immediate-attestation.v2";
    internal const int MaxFrame = 6144;
    internal readonly string Phase, Challenge, ActionId, PayloadSha256, TargetSha256, ContextSha256;
    internal readonly string Outcome, TokenSha256, ReceiptSha256, ObservationSha256, NativeNonce;
    internal readonly string ClientSha256, NativeSha256, EngineSha256;
    internal readonly int Attempt, Pid, Session;
    internal readonly long ConsentRevision, ProcessCreationFiletime, IssuedUnixMs;
    internal readonly bool EffectVerified;

    internal ViaLocalImmediateActionAttestationV2(string phase,string challenge,string actionId,int attempt,
        string payload,string target,string context,string outcome,string token,string receipt,string observation,
        bool effectVerified,string nativeNonce,long consentRevision,int pid,int session,long processCreationFiletime,
        string client,string native,string engine,long issuedUnixMs)
    {
        Phase=phase;Challenge=challenge;ActionId=actionId;Attempt=attempt;PayloadSha256=payload;
        TargetSha256=target;ContextSha256=context;Outcome=outcome;TokenSha256=token;
        ReceiptSha256=receipt;ObservationSha256=observation;EffectVerified=effectVerified;
        NativeNonce=nativeNonce;ConsentRevision=consentRevision;Pid=pid;Session=session;
        ProcessCreationFiletime=processCreationFiletime;ClientSha256=client;NativeSha256=native;
        EngineSha256=engine;IssuedUnixMs=issuedUnixMs;
    }

    static bool Hex(string value,int length)
    {
        if(value==null||value.Length!=length)return false;
        bool nonzero=false;
        foreach(char c in value) {
            if(!((c>='0'&&c<='9')||(c>='a'&&c<='f')))return false;
            if(c!='0')nonzero=true;
        }
        return nonzero;
    }
    static string N(long value)
    { if(value<=0)throw new ArgumentException("IMMEDIATE_V2_ATTEST_NUMBER");return value.ToString(CultureInfo.InvariantCulture); }

    void Validate(long nowUnixMs)
    {
        if((Phase!="BEFORE"&&Phase!="AFTER")||!Hex(Challenge,64)||!Hex(ActionId,64)||Attempt!=1||
           !Hex(PayloadSha256,64)||!Hex(TargetSha256,64)||!Hex(ContextSha256,64)||
           !Hex(ClientSha256,64)||!Hex(NativeSha256,64)||!Hex(EngineSha256,64)||
           Pid<=0||Session<=0||ProcessCreationFiletime<=0||IssuedUnixMs<=0||
           nowUnixMs<=0||IssuedUnixMs>nowUnixMs+1000||IssuedUnixMs<nowUnixMs-5000)
            throw new ArgumentException("IMMEDIATE_V2_ATTEST_BINDING");
        if(Phase=="BEFORE") {
            if(Outcome=="READY") {
                if(TokenSha256!=ContextSha256||!String.IsNullOrEmpty(ReceiptSha256)||
                   !String.IsNullOrEmpty(ObservationSha256)||EffectVerified||
                   !String.IsNullOrEmpty(NativeNonce)||ConsentRevision!=0)
                    throw new ArgumentException("IMMEDIATE_V2_ATTEST_BEFORE_READY");
            } else if(Outcome=="NOT_ADMITTED_BUSY"||Outcome=="NOT_ADMITTED_UNAVAILABLE"||Outcome=="NOT_ADMITTED_DENIED") {
                if(!String.IsNullOrEmpty(TokenSha256)||!String.IsNullOrEmpty(ReceiptSha256)||
                   !String.IsNullOrEmpty(ObservationSha256)||EffectVerified||
                   !String.IsNullOrEmpty(NativeNonce)||ConsentRevision!=0)
                    throw new ArgumentException("IMMEDIATE_V2_ATTEST_BEFORE_REFUSAL");
            } else throw new ArgumentException("IMMEDIATE_V2_ATTEST_BEFORE_OUTCOME");
        } else {
            if(Outcome!="POST_OBSERVED"||!String.IsNullOrEmpty(TokenSha256)||
               !Hex(ReceiptSha256,64)||!Hex(ObservationSha256,64)||!EffectVerified||
               !Hex(NativeNonce,32)||ConsentRevision<=0||ObservationSha256==ContextSha256||
               ObservationSha256==ReceiptSha256)
                throw new ArgumentException("IMMEDIATE_V2_ATTEST_AFTER");
        }
    }

    // Canonical newline-delimited signed content. Field order is fixed and
    // shared by the Go LITE verifier. No optional JSON members are omitted.
    internal byte[] Canonical(long nowUnixMs)
    {
        Validate(nowUnixMs);
        string canonical=String.Join("\n",new[]{
            ProtocolName,Phase,Challenge,ActionId,Attempt.ToString(CultureInfo.InvariantCulture),
            PayloadSha256,TargetSha256,ContextSha256,Outcome,TokenSha256,ReceiptSha256,ObservationSha256,
            EffectVerified?"true":"false",NativeNonce,ConsentRevision.ToString(CultureInfo.InvariantCulture),
            N(Pid),N(Session),N(ProcessCreationFiletime),ClientSha256,NativeSha256,EngineSha256,
            "LOCAL_ONLY",N(IssuedUnixMs)
        })+"\n";
        return Encoding.ASCII.GetBytes(canonical);
    }

    // Signing is restricted to the independently pinned attestation key.
    // A caller must still verify the live phase evidence before using this
    // codec; it cannot grant an action or make an observation authentic.
    internal byte[] EncodeSignedWithKey(CngKey key,string expectedKeyName,string approvedClientSha256,
        string attestationX,string attestationY,string receiptX,string receiptY,
        string statusX,string statusY,long nowUnixMs)
    {
        if(approvedClientSha256!=ClientSha256)
            throw new InvalidOperationException("IMMEDIATE_V2_ATTEST_CLIENT_PIN");
        ViaLocalActionReceiptContract.ValidateAttestationKey(key,expectedKeyName,
            attestationX,attestationY,receiptX,receiptY,statusX,statusY);
        byte[] canonical=Canonical(nowUnixMs);
        byte[] signature;
        using(var signer=new ECDsaCng(key))
            signature=signer.SignHash(ViaLocalActionReceiptContract.Digest(canonical));
        if(signature==null||signature.Length!=64)
            throw new CryptographicException("IMMEDIATE_V2_ATTEST_SIGNATURE");
        return Encode(signature,nowUnixMs);
    }

    // Only opens existing, separately approved key material. No provisioning,
    // implicit adoption or use of the status/receipt private keys.
    internal byte[] EncodeSigned(string directory,string approvedClientSha256,
        string attestationX,string attestationY,string receiptX,string receiptY,
        string statusX,string statusY,long nowUnixMs)
    {
        if(approvedClientSha256!=ClientSha256)
            throw new InvalidOperationException("IMMEDIATE_V2_ATTEST_CLIENT_PIN");
        using(var key=ViaLocalActionReceiptContract.OpenApprovedAttestationKey(directory,
            approvedClientSha256,attestationX,attestationY,receiptX,receiptY,statusX,statusY))
            return EncodeSignedWithKey(key,ViaLocalActionReceiptContract.AttestationKeyName,
                approvedClientSha256,attestationX,attestationY,receiptX,receiptY,statusX,statusY,nowUnixMs);
    }

    internal byte[] Encode(byte[] p1363Signature,long nowUnixMs)
    {
        if(p1363Signature==null||p1363Signature.Length!=64)
            throw new ArgumentException("IMMEDIATE_V2_ATTEST_SIGNATURE_LENGTH");
        byte[] canonical=Canonical(nowUnixMs);
        string[] values=Encoding.ASCII.GetString(canonical).Split('\n');
        if(values.Length!=24||values[23]!="")
            throw new InvalidOperationException("IMMEDIATE_V2_ATTEST_CANONICAL_FIELDS");
        string[] names={"protocol","phase","challenge","action_id","attempt","payload_sha256",
            "target_sha256","context_sha256","outcome","token_sha256","receipt_sha256","observation_sha256",
            "effect_verified","native_nonce","consent_revision","pid","session","process_creation_filetime",
            "client_sha256","native_sha256","engine_sha256","mode","issued_unix_ms"};
        var json=new StringBuilder("{");
        for(int i=0;i<names.Length;i++) {
            if(i!=0)json.Append(',');
            json.Append('"').Append(names[i]).Append("\":");
            bool literal=i==4||i==12||i==14||i==15||i==16||i==17||i==22;
            if(!literal)json.Append('"');
            json.Append(values[i]);
            if(!literal)json.Append('"');
        }
        json.Append(",\"signature\":\"").Append(BitConverter.ToString(p1363Signature).Replace("-","").ToLowerInvariant()).Append("\"}\n");
        byte[] frame=Encoding.ASCII.GetBytes(json.ToString());
        if(frame.Length>MaxFrame)throw new InvalidOperationException("IMMEDIATE_V2_ATTEST_FRAME_OVERSIZE");
        return frame;
    }
}


// Outbound transport verifier: no private key, action, or authority lookup.
// Only exact frames produced by the native codecs can be delivered. The
// independently approved receipt/attestation pins come from the host.
internal static class ViaLocalImmediateResponseFrame
{
    static readonly CultureInfo Inv=CultureInfo.InvariantCulture;
    static void Require(bool ok)
    { if(!ok)throw new InvalidDataException("IMMEDIATE_V2_RESPONSE_BINDING"); }
    static byte[] HexBytes(string value,int count)
    {
        Require(value!=null&&value.Length==count*2);
        byte[] bytes=new byte[count];
        for(int i=0;i<value.Length;i++)
            Require((value[i]>='0'&&value[i]<='9')||(value[i]>='a'&&value[i]<='f'));
        for(int i=0;i<count;i++)bytes[i]=Byte.Parse(value.Substring(i*2,2),NumberStyles.HexNumber,Inv);
        return bytes;
    }
    // Validate both independently approved P-256 public keys before any
    // producer callback, not just the key selected by the response phase.
    internal static void RequireApprovedPins(string receiptX,string receiptY,
        string attestationX,string attestationY,long lastRevision)
    {
        Require(lastRevision>=0&&(receiptX!=attestationX||receiptY!=attestationY));
        foreach(var pair in new[]{new[]{receiptX,receiptY},new[]{attestationX,attestationY}}) {
            byte[] x=HexBytes(pair[0],32),y=HexBytes(pair[1],32);
            byte[] blob=new byte[72];
            Buffer.BlockCopy(BitConverter.GetBytes(0x31534345U),0,blob,0,4);
            Buffer.BlockCopy(BitConverter.GetBytes(32),0,blob,4,4);
            Buffer.BlockCopy(x,0,blob,8,32);Buffer.BlockCopy(y,0,blob,40,32);
            using(var pub=CngKey.Import(blob,CngKeyBlobFormat.EccPublicBlob))
            using(var verifier=new ECDsaCng(pub)) Require(verifier.KeySize==256);
        }
    }
    static long Number(string s)
    {
        long n;Require(Int64.TryParse(s,NumberStyles.None,Inv,out n)&&n>=0&&n.ToString(Inv)==s);
        return n;
    }
    static int Small(string s) { long n=Number(s);Require(n<=Int32.MaxValue);return (int)n; }
    static bool BooleanValue(string s) { Require(s=="true"||s=="false");return s=="true"; }

    internal static byte[] Verify(ViaLocalImmediateActionRequestV2 request,byte[] input,
        string receiptX,string receiptY,string attestationX,string attestationY,long lastRevision,long now)
    {
        string outcome;
        return Verify(request,input,receiptX,receiptY,attestationX,attestationY,lastRevision,now,out outcome);
    }

    internal static byte[] Verify(ViaLocalImmediateActionRequestV2 request,byte[] input,
        string receiptX,string receiptY,string attestationX,string attestationY,long lastRevision,long now,
        out string verifiedOutcome)
    {
        verifiedOutcome=null;
        Require(request!=null&&input!=null&&input.Length>=2&&input.Length<=6144&&
            (request.Phase=="BEFORE"||request.Phase=="TRY_ONCE"||request.Phase=="AFTER")&&
            (receiptX!=attestationX||receiptY!=attestationY));
        byte[] frame=(byte[])input.Clone();
        Require(frame[0]==123&&frame[frame.Length-2]==125&&frame[frame.Length-1]==10);
        for(int i=0;i<frame.Length-1;i++)Require(frame[i]>=32&&frame[i]<=126);
        bool terminal=request.Phase=="TRY_ONCE";
        string[] names=terminal?new[]{"protocol","challenge","action_id","attempt","payload_sha256","target_sha256",
            "context_sha256","native_nonce","outcome","never_admitted","evidence_sha256","effect_sha256",
            "revision","pid","session","process_creation_filetime","client_sha256","native_sha256","engine_sha256",
            "mode","issued_unix_ms","signature"}:new[]{"protocol","phase","challenge","action_id","attempt",
            "payload_sha256","target_sha256","context_sha256","outcome","token_sha256","receipt_sha256",
            "observation_sha256","effect_verified","native_nonce","consent_revision","pid","session",
            "process_creation_filetime","client_sha256","native_sha256","engine_sha256","mode","issued_unix_ms","signature"};
        string[] parts=Encoding.ASCII.GetString(frame,1,frame.Length-3).Split(',');
        Require(parts.Length==names.Length);
        var values=new System.Collections.Generic.Dictionary<string,string>(StringComparer.Ordinal);
        for(int i=0;i<names.Length;i++) {
            string prefix="\""+names[i]+"\":";
            Require(parts[i].StartsWith(prefix,StringComparison.Ordinal));
            string value=parts[i].Substring(prefix.Length);
            if(value.Length>=2&&value[0]=='"'&&value[value.Length-1]=='"')
                value=value.Substring(1,value.Length-2);
            values.Add(names[i],value);
        }
        Func<string,string> v=name=>values[name];
        Require(v("protocol")== (terminal?ViaLocalImmediateActionReceiptV2.ProtocolName:ViaLocalImmediateActionAttestationV2.ProtocolName)&&
            v("challenge")==request.Challenge&&v("action_id")==request.ActionId&&Small(v("attempt"))==request.Attempt&&
            v("payload_sha256")==request.PayloadSha256&&v("target_sha256")==request.TargetSha256&&
            v("context_sha256")==request.ContextSha256&&v("native_nonce")==request.NativeNonce&&
            Small(v("pid"))==request.Pid&&Small(v("session"))==request.Session&&
            Number(v("process_creation_filetime"))==request.ProcessCreationFiletime&&
            v("client_sha256")==request.ClientSha256&&v("native_sha256")==request.NativeSha256&&
            v("engine_sha256")==request.EngineSha256&&v("mode")=="LOCAL_ONLY");
        long issued=Number(v("issued_unix_ms"));
        Require(now>0&&issued>=request.IssuedUnixMs&&issued>=now-5000&&issued<=now+1000);
        byte[] signature=HexBytes(v("signature"),64),canonical,encoded;
        if(terminal) {
            var receipt=new ViaLocalImmediateActionReceiptV2(v("challenge"),v("action_id"),Small(v("attempt")),
                v("payload_sha256"),v("target_sha256"),v("context_sha256"),v("native_nonce"),v("outcome"),
                BooleanValue(v("never_admitted")),v("evidence_sha256"),v("effect_sha256"),Number(v("revision")),
                Small(v("pid")),Small(v("session")),Number(v("process_creation_filetime")),
                v("client_sha256"),v("native_sha256"),v("engine_sha256"),v("mode"),issued);
            canonical=receipt.Canonical(lastRevision);encoded=receipt.Encode(signature,lastRevision);
        } else {
            Require(v("phase")==request.Phase&&Number(v("consent_revision"))==request.ConsentRevision&&
                v("receipt_sha256")==request.ReceiptSha256);
            var attestation=new ViaLocalImmediateActionAttestationV2(v("phase"),v("challenge"),v("action_id"),
                Small(v("attempt")),v("payload_sha256"),v("target_sha256"),v("context_sha256"),v("outcome"),
                v("token_sha256"),v("receipt_sha256"),v("observation_sha256"),BooleanValue(v("effect_verified")),
                v("native_nonce"),Number(v("consent_revision")),Small(v("pid")),Small(v("session")),
                Number(v("process_creation_filetime")),v("client_sha256"),v("native_sha256"),v("engine_sha256"),issued);
            canonical=attestation.Canonical(now);encoded=attestation.Encode(signature,now);
        }
        Require(System.Linq.Enumerable.SequenceEqual(frame,encoded));
        byte[] rx=HexBytes(receiptX,32),ry=HexBytes(receiptY,32),ax=HexBytes(attestationX,32),ay=HexBytes(attestationY,32);
        byte[] blob=new byte[72];Buffer.BlockCopy(BitConverter.GetBytes(0x31534345U),0,blob,0,4);
        Buffer.BlockCopy(BitConverter.GetBytes(32),0,blob,4,4);
        Buffer.BlockCopy(terminal?rx:ax,0,blob,8,32);Buffer.BlockCopy(terminal?ry:ay,0,blob,40,32);
        using(var pub=CngKey.Import(blob,CngKeyBlobFormat.EccPublicBlob))
        using(var verifier=new ECDsaCng(pub))
            if(!verifier.VerifyHash(ViaLocalActionReceiptContract.Digest(canonical),signature))
                throw new CryptographicException("IMMEDIATE_V2_RESPONSE_SIGNATURE");
        verifiedOutcome=v("outcome");
        return frame;
    }
}
