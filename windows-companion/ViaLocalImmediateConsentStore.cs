using System;
using System.IO;
using System.Text;
using System.Globalization;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Security.AccessControl;
using System.Threading;
using System.Windows.Forms;
using System.Collections.Generic;

internal sealed class ViaLocalImmediateConsentStore : IDisposable
{
    const string IdentitySchema="via.local-action.owner-consent-identity.v2";
    const string HeadSchema="via.local-action.owner-consent-head.v2";
    const string RecordSchema="via.local-action.owner-consent-record.v2";
    const int MaxBytes=8192;
    static readonly CultureInfo Inv=CultureInfo.InvariantCulture;
    static readonly byte[] IdentityEntropy=Encoding.ASCII.GetBytes("VIA.LOCAL.OWNER.CONSENT.IDENTITY.V2");
    readonly string root,storeId,ownerHash,deviceHash,deviceId;
    readonly SecurityIdentifier ownerSid;
    readonly Mutex gate;
    bool disposed;

    internal sealed class ConsentLease : IDisposable
    {
        readonly ViaLocalImmediateConsentStore store;
        readonly int ownerThread;
        bool disposed;
        internal readonly ViaLocalOnDemandActivation.Consent Consent;
        internal readonly long CurrentRevision,StoreRevision;
        internal ConsentLease(ViaLocalImmediateConsentStore s,ViaLocalOnDemandActivation.Consent c,long cr,long sr)
        {
            store=s;Consent=c;CurrentRevision=cr;StoreRevision=sr;
            ownerThread=Thread.CurrentThread.ManagedThreadId;
        }
        internal void RequireHeld()
        {
            if(Thread.CurrentThread.ManagedThreadId!=ownerThread)
                throw new InvalidOperationException("LOCAL_CONSENT_LEASE_WRONG_THREAD");
            if(disposed)throw new InvalidOperationException("LOCAL_CONSENT_LEASE_RELEASED");
        }
        public void Dispose()
        {
            if(disposed)return;
            if(Thread.CurrentThread.ManagedThreadId!=ownerThread)
                throw new InvalidOperationException("LOCAL_CONSENT_LEASE_WRONG_THREAD");
            disposed=true;
            store.gate.ReleaseMutex();
            store.Dispose();
        }
    }

    sealed class LedgerRecord
    {
        internal long StoreRevision,ConsentRevision,Approved,Expires,EventAt;
        internal string Event,ApprovalId,OwnerHash,DeviceHash,ActionId,PayloadHash,TargetHash,ClientHash,NativeHash,EngineHash;
        internal int Attempt;
        internal string Encode(string id)
        {
            return String.Join("\n",new[]{RecordSchema,id,StoreRevision.ToString(Inv),ConsentRevision.ToString(Inv),Event,
                ApprovalId,OwnerHash,DeviceHash,ActionId,Attempt.ToString(Inv),PayloadHash,TargetHash,ClientHash,
                NativeHash,EngineHash,Approved.ToString(Inv),Expires.ToString(Inv),EventAt.ToString(Inv)})+"\n";
        }
    }

    ViaLocalImmediateConsentStore(string directory,string id,string device,string owner,
        SecurityIdentifier sid)
    {
        root=directory;storeId=id;deviceId=device;ownerHash=owner;deviceHash=Hash(new UTF8Encoding(false,true).GetBytes(device));
        ownerSid=sid;gate=new Mutex(false,@"Local\VIA.LocalActionConsent.v2."+id);
    }

    static string Hex(byte[] b){return BitConverter.ToString(b).Replace("-","").ToLowerInvariant();}
    static string Hash(byte[] b){using(var sha=SHA256.Create())return Hex(sha.ComputeHash(b));}
    static string HashAscii(string s){return Hash(Encoding.ASCII.GetBytes(s));}
    static bool IsHex(string s,int n)
    {
        if(s==null||s.Length!=n)return false;bool nz=false;
        foreach(char c in s){if(!((c>='0'&&c<='9')||(c>='a'&&c<='f')))return false;if(c!='0')nz=true;}
        return nz;
    }
    static long Number(string s)
    {
        long n;
        if(!Int64.TryParse(s,NumberStyles.None,Inv,out n)||n<0||n.ToString(Inv)!=s)
            throw new InvalidDataException("LOCAL_CONSENT_NUMBER");
        return n;
    }
    static void Require(bool ok,string code){if(!ok)throw new InvalidDataException(code);}
    static SecurityIdentifier CurrentSid()
    {
        using(var id=WindowsIdentity.GetCurrent())
            if(id.User==null)throw new InvalidOperationException("LOCAL_CONSENT_OWNER_SID");else return id.User;
    }
    static string DeviceHash(string id)
    {
        if(String.IsNullOrWhiteSpace(id)||id.IndexOf('\0')>=0)throw new ArgumentException("LOCAL_CONSENT_DEVICE");
        return Hash(new UTF8Encoding(false,true).GetBytes(id));
    }
    static string ConsentRoot(string mel)
    {
        if(String.IsNullOrWhiteSpace(mel)||!Path.IsPathRooted(mel))throw new ArgumentException("LOCAL_CONSENT_ROOT");
        string path=Path.GetFullPath(Path.Combine(mel,"via-local-action-consent-v2"));
        string drive=Path.GetPathRoot(path);
        if(String.IsNullOrEmpty(drive)||new DriveInfo(drive).DriveType!=DriveType.Fixed)
            throw new IOException("LOCAL_CONSENT_FIXED_DISK_REQUIRED");
        for(DirectoryInfo d=new DirectoryInfo(path);d!=null;d=d.Parent)
            if(d.Exists&&(d.Attributes&FileAttributes.ReparsePoint)!=0)throw new IOException("LOCAL_CONSENT_REPARSE");
        return path;
    }

    static DirectorySecurity NewDirectorySecurity(SecurityIdentifier owner)
    {
        var sec=new DirectorySecurity();sec.SetOwner(owner);sec.SetAccessRuleProtection(true,false);
        var sys=new SecurityIdentifier(WellKnownSidType.LocalSystemSid,null);
        var inherit=InheritanceFlags.ContainerInherit|InheritanceFlags.ObjectInherit;
        sec.AddAccessRule(new FileSystemAccessRule(owner,FileSystemRights.FullControl,inherit,
            PropagationFlags.None,AccessControlType.Allow));
        sec.AddAccessRule(new FileSystemAccessRule(sys,FileSystemRights.FullControl,inherit,
            PropagationFlags.None,AccessControlType.Allow));
        return sec;
    }
    static FileSecurity NewFileSecurity(SecurityIdentifier owner)
    {
        var sec=new FileSecurity();sec.SetOwner(owner);sec.SetAccessRuleProtection(true,false);
        var sys=new SecurityIdentifier(WellKnownSidType.LocalSystemSid,null);
        sec.AddAccessRule(new FileSystemAccessRule(owner,FileSystemRights.FullControl,AccessControlType.Allow));
        sec.AddAccessRule(new FileSystemAccessRule(sys,FileSystemRights.FullControl,AccessControlType.Allow));
        return sec;
    }
    static void CheckAcl(CommonObjectSecurity sec,SecurityIdentifier owner)
    {
        if(!owner.Equals(sec.GetOwner(typeof(SecurityIdentifier)))||sec.AreAccessRulesProtected==false)
            throw new IOException("LOCAL_CONSENT_ACL_OWNER_OR_INHERITANCE");
        bool user=false,system=false;
        var sys=new SecurityIdentifier(WellKnownSidType.LocalSystemSid,null);
        foreach(AuthorizationRule r in sec.GetAccessRules(true,true,typeof(SecurityIdentifier)))
        {
            var a=r as FileSystemAccessRule;
            if(a==null||a.IsInherited||a.AccessControlType!=AccessControlType.Allow||
                a.FileSystemRights!=FileSystemRights.FullControl||a.PropagationFlags!=PropagationFlags.None)
                throw new IOException("LOCAL_CONSENT_ACL_RULE");
            var sid=(SecurityIdentifier)a.IdentityReference;
            if(sid.Equals(owner)&&!user)user=true;else if(sid.Equals(sys)&&!system)system=true;
            else throw new IOException("LOCAL_CONSENT_ACL_EXTRA_PRINCIPAL");
        }
        if(!user||!system)throw new IOException("LOCAL_CONSENT_ACL_MISSING");
    }
    string IdentityPath { get { return Path.Combine(root,"identity.bin"); } }
    string HeadPath { get { return Path.Combine(root,"head.bin"); } }
    string RecordPath(long n){return Path.Combine(root,n.ToString("D20",Inv)+".record");}
    byte[] Entropy(string path,bool identity)
    {
        return Encoding.ASCII.GetBytes("VIA.LOCAL.OWNER.CONSENT.STORE.V2\n"+
            (identity?"IDENTITY":storeId)+"\n"+Hash(Encoding.UTF8.GetBytes(root))+"\n"+
            Path.GetFileName(path)+"\n");
    }
    byte[] Protect(string path,byte[] plain,bool identity)
    {return ProtectedData.Protect(plain,Entropy(path,identity),DataProtectionScope.CurrentUser);}
    byte[] Unprotect(string path,byte[] cipher,bool identity)
    {return ProtectedData.Unprotect(cipher,Entropy(path,identity),DataProtectionScope.CurrentUser);}
    void WriteNew(string path,byte[] plain,bool identity=false)
    {
        if(File.Exists(path)||Directory.Exists(path))throw new IOException("LOCAL_CONSENT_CREATE_ONLY");
        byte[] cipher=Protect(path,plain,identity);
        using(var stream=new FileStream(path,FileMode.CreateNew,FileSystemRights.FullControl,FileShare.None,
            4096,FileOptions.WriteThrough,NewFileSecurity(ownerSid)))
        {stream.Write(cipher,0,cipher.Length);stream.Flush(true);}
        byte[] read=ReadProtected(path,identity);
        if(read.Length!=plain.Length)throw new IOException("LOCAL_CONSENT_READBACK_LENGTH");
        for(int i=0;i<plain.Length;i++)if(read[i]!=plain[i])throw new IOException("LOCAL_CONSENT_READBACK_MISMATCH");
        Array.Clear(cipher,0,cipher.Length);Array.Clear(read,0,read.Length);
    }
    byte[] ReadProtected(string path,bool identity=false)
    {
        if((File.GetAttributes(path)&(FileAttributes.Directory|FileAttributes.ReparsePoint))!=0)
            throw new IOException("LOCAL_CONSENT_FILE_PATH");
        using(var stream=new FileStream(path,FileMode.Open,FileAccess.Read,FileShare.Read))
        {
            CheckAcl(new FileInfo(path).GetAccessControl(AccessControlSections.Owner|AccessControlSections.Access),ownerSid);
            if(stream.Length<=0||stream.Length>MaxBytes)throw new IOException("LOCAL_CONSENT_FILE_SIZE");
            byte[] cipher=new byte[(int)stream.Length];int offset=0;
            while(offset<cipher.Length){int n=stream.Read(cipher,offset,cipher.Length-offset);if(n<=0)throw new EndOfStreamException();offset+=n;}
            if(stream.Length!=cipher.Length)throw new IOException("LOCAL_CONSENT_FILE_CHANGED");
            byte[] plain=Unprotect(path,cipher,identity);Array.Clear(cipher,0,cipher.Length);return plain;
        }
    }
    static string[] ParseLines(byte[] bytes,int count,string code)
    {
        string[] fields=new UTF8Encoding(false,true).GetString(bytes).Split('\n');
        if(fields.Length!=count+1||fields[count]!="")throw new InvalidDataException(code);
        return fields;
    }
    void CheckRoot()
    {
        var info=new DirectoryInfo(root);
        if(!info.Exists||(info.Attributes&FileAttributes.ReparsePoint)!=0)
            throw new IOException("LOCAL_CONSENT_DIRECTORY");
        CheckAcl(info.GetAccessControl(AccessControlSections.Owner|AccessControlSections.Access),ownerSid);
    }

    static long[] ParseHead(byte[] bytes,string expectedStore)
    {
        string[] f=ParseLines(bytes,6,"LOCAL_CONSENT_HEAD_FIELDS");
        Require(f[0]==HeadSchema&&f[1]==expectedStore,"LOCAL_CONSENT_HEAD_IDENTITY");
        long sr=Number(f[2]),cr=Number(f[3]);
        Require(f[4]=="GENESIS"||f[4]=="APPROVE"||f[4]=="REVOKE"||f[4]=="CONSUME","LOCAL_CONSENT_HEAD_PHASE");
        if(f[4]=="GENESIS")Require(sr==0&&cr==0&&f[5]=="","LOCAL_CONSENT_HEAD_GENESIS");
        else Require(IsHex(f[5],64)&&cr>0,"LOCAL_CONSENT_HEAD_APPROVAL");
        return new[]{sr,cr};
    }
    void WriteHead(long storeRevision,long consentRevision,string phase,string approvalId,bool initial)
    {
        string text=String.Join("\n",new[]{HeadSchema,storeId,storeRevision.ToString(Inv),
            consentRevision.ToString(Inv),phase,approvalId})+"\n";
        byte[] plain=Encoding.ASCII.GetBytes(text);
        if(initial){WriteNew(HeadPath,plain);return;}
        string temp=HeadPath+"."+Guid.NewGuid().ToString("N")+".tmp";
        byte[] cipher=Protect(HeadPath,plain,false);
        using(var stream=new FileStream(temp,FileMode.CreateNew,FileSystemRights.FullControl,FileShare.None,
            4096,FileOptions.WriteThrough,NewFileSecurity(ownerSid)))
        {stream.Write(cipher,0,cipher.Length);stream.Flush(true);}
        File.Replace(temp,HeadPath,null);
        byte[] read=ReadProtected(HeadPath);
        if(!String.Equals(Encoding.ASCII.GetString(read),text,StringComparison.Ordinal))
            throw new IOException("LOCAL_CONSENT_HEAD_READBACK");
        Array.Clear(cipher,0,cipher.Length);Array.Clear(read,0,read.Length);
    }
    static byte[] RandomBytes(int count)
    {
        byte[] b=new byte[count];using(var rng=RandomNumberGenerator.Create())rng.GetBytes(b);return b;
    }
    static ViaLocalImmediateConsentStore OpenInternal(string melDirectory,string device,bool allowCreate)
    {
        SecurityIdentifier sid=CurrentSid();
        string owner=HashAscii(sid.Value),deviceHash=DeviceHash(device);
        string path=ConsentRoot(melDirectory);bool existed=Directory.Exists(path);
        if(!existed&&!allowCreate)throw new FileNotFoundException("LOCAL_CONSENT_STORE_NOT_PROVISIONED",path);
        if(!existed)Directory.CreateDirectory(path,NewDirectorySecurity(sid));
        var dir=new DirectoryInfo(path);
        if(!dir.Exists||(dir.Attributes&FileAttributes.ReparsePoint)!=0)throw new IOException("LOCAL_CONSENT_DIRECTORY");
        CheckAcl(dir.GetAccessControl(AccessControlSections.Owner|AccessControlSections.Access),sid);
        string idPath=Path.Combine(path,"identity.bin");
        if(!File.Exists(idPath))
        {
            if(existed)throw new InvalidDataException("LOCAL_CONSENT_PARTIAL_STORE");
            string id=Hex(RandomBytes(32));
            var store=new ViaLocalImmediateConsentStore(path,id,device,owner,sid);
            string identity=String.Join("\n",new[]{IdentitySchema,id,owner,deviceHash})+"\n";
            store.WriteNew(idPath,Encoding.ASCII.GetBytes(identity),true);
            var genesis=new LedgerRecord{StoreRevision=0,ConsentRevision=0,Event="GENESIS",ApprovalId="",
                OwnerHash=owner,DeviceHash=deviceHash,ActionId="",Attempt=0,PayloadHash="",TargetHash="",
                ClientHash="",NativeHash="",EngineHash="",Approved=0,Expires=0,EventAt=DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()};
            store.WriteNew(store.RecordPath(0),Encoding.ASCII.GetBytes(genesis.Encode(id)));
            store.WriteHead(0,0,"GENESIS","",true);
            return store;
        }
        var temp=new ViaLocalImmediateConsentStore(path,new string('0',64),device,owner,sid);
        byte[] saved=temp.ReadProtected(idPath,true);
        string[] fields=ParseLines(saved,4,"LOCAL_CONSENT_IDENTITY_FIELDS");Array.Clear(saved,0,saved.Length);
        if(fields[0]!=IdentitySchema||!IsHex(fields[1],64)||fields[2]!=owner||fields[3]!=deviceHash)
            throw new InvalidDataException("LOCAL_CONSENT_IDENTITY_BINDING");
        temp.Dispose();
        return new ViaLocalImmediateConsentStore(path,fields[1],device,owner,sid);
    }
    LedgerRecord ReadRecord(long revision)
    {
        byte[] raw=ReadProtected(RecordPath(revision));
        string[] f=ParseLines(raw,18,"LOCAL_CONSENT_RECORD_FIELDS");Array.Clear(raw,0,raw.Length);
        Require(f[0]==RecordSchema&&f[1]==storeId,"LOCAL_CONSENT_RECORD_IDENTITY");
        return new LedgerRecord{StoreRevision=Number(f[2]),ConsentRevision=Number(f[3]),Event=f[4],
            ApprovalId=f[5],OwnerHash=f[6],DeviceHash=f[7],ActionId=f[8],Attempt=checked((int)Number(f[9])),
            PayloadHash=f[10],TargetHash=f[11],ClientHash=f[12],NativeHash=f[13],EngineHash=f[14],
            Approved=Number(f[15]),Expires=Number(f[16]),EventAt=Number(f[17])};
    }
    static bool SameScope(LedgerRecord a,LedgerRecord b)
    {
        return a.ApprovalId==b.ApprovalId&&a.OwnerHash==b.OwnerHash&&a.DeviceHash==b.DeviceHash&&
            a.ActionId==b.ActionId&&a.Attempt==b.Attempt&&a.PayloadHash==b.PayloadHash&&
            a.TargetHash==b.TargetHash&&a.ClientHash==b.ClientHash&&a.NativeHash==b.NativeHash&&
            a.EngineHash==b.EngineHash&&a.Approved==b.Approved&&a.Expires==b.Expires;
    }
    void ValidateRecord(LedgerRecord r,long expected,LedgerRecord previous)
    {
        Require(r.StoreRevision==expected&&r.OwnerHash==ownerHash&&r.DeviceHash==deviceHash,
            "LOCAL_CONSENT_RECORD_REVISION_OR_OWNER");
        if(expected==0)
        {
            Require(r.Event=="GENESIS"&&r.ConsentRevision==0&&r.ApprovalId==""&&r.ActionId==""&&r.Attempt==0&&
                r.PayloadHash==""&&r.TargetHash==""&&r.ClientHash==""&&r.NativeHash==""&&r.EngineHash==""&&
                r.Approved==0&&r.Expires==0,"LOCAL_CONSENT_GENESIS");
            return;
        }
        Require(previous!=null&&r.EventAt>0,"LOCAL_CONSENT_RECORD_PREVIOUS");
        if(r.Event=="APPROVE")
            Require(r.ConsentRevision==previous.ConsentRevision+1&&IsHex(r.ApprovalId,64)&&IsHex(r.ActionId,64)&&
                r.Attempt==1&&IsHex(r.PayloadHash,64)&&IsHex(r.TargetHash,64)&&IsHex(r.ClientHash,64)&&
                IsHex(r.NativeHash,64)&&IsHex(r.EngineHash,64)&&r.Approved>0&&r.Expires>r.Approved&&
                r.Expires-r.Approved<=60000&&r.EventAt==r.Approved,"LOCAL_CONSENT_APPROVAL_RECORD");
        else if(r.Event=="REVOKE")
            Require(previous.Event=="APPROVE"&&SameScope(r,previous)&&r.ConsentRevision==previous.ConsentRevision+1&&
                r.EventAt>=r.Approved,"LOCAL_CONSENT_REVOKE_RECORD");
        else if(r.Event=="CONSUME")
            Require(previous.Event=="APPROVE"&&SameScope(r,previous)&&r.ConsentRevision==previous.ConsentRevision&&
                r.EventAt>=r.Approved&&r.EventAt<r.Expires,"LOCAL_CONSENT_CONSUME_RECORD");
        else throw new InvalidDataException("LOCAL_CONSENT_RECORD_EVENT");
    }

    List<LedgerRecord> ReadLedgerSnapshot()
    {
        CheckRoot();
        byte[] identity=ReadProtected(IdentityPath,true);
        string[] id=ParseLines(identity,4,"LOCAL_CONSENT_IDENTITY_FIELDS");Array.Clear(identity,0,identity.Length);
        Require(id[0]==IdentitySchema&&id[1]==storeId&&id[2]==ownerHash&&id[3]==deviceHash,
            "LOCAL_CONSENT_IDENTITY_BINDING");
        byte[] headBytes=ReadProtected(HeadPath);
        string[] head=ParseLines(headBytes,6,"LOCAL_CONSENT_HEAD_FIELDS");
        long[] numbers=ParseHead(headBytes,storeId);Array.Clear(headBytes,0,headBytes.Length);
        long end=numbers[0];Require(end<=100000,"LOCAL_CONSENT_LEDGER_LIMIT");
        string[] recordFiles=Directory.GetFiles(root,"*.record");
        if(recordFiles.Length!=end+1||Directory.GetFiles(root,"*.tmp").Length!=0)
            throw new InvalidDataException("LOCAL_CONSENT_LEDGER_PARTIAL");
        var records=new List<LedgerRecord>();LedgerRecord previous=null;
        for(long i=0;i<=end;i++)
        {
            if(!File.Exists(RecordPath(i)))throw new InvalidDataException("LOCAL_CONSENT_LEDGER_GAP");
            LedgerRecord current=ReadRecord(i);ValidateRecord(current,i,previous);
            records.Add(current);previous=current;
        }
        Require(previous!=null&&previous.ConsentRevision==numbers[1]&&
            previous.Event==head[4]&&previous.ApprovalId==head[5],
            "LOCAL_CONSENT_HEAD_READBACK_MISMATCH");
        return records;
    }
    static LedgerRecord CurrentRecord(List<LedgerRecord> records)
    {
        if(records==null||records.Count==0)throw new InvalidDataException("LOCAL_CONSENT_LEDGER_EMPTY");
        return records[records.Count-1];
    }
    void AppendRecord(LedgerRecord record)
    {
        AppendRecordBeforeDeadline(record,0);
    }
    // The approval lifetime begins at the attended decision, never after
    // observation or journal I/O. Reject wall-clock rollback and expiry.
    internal static void RequireApprovalWriteWindow(long approved,long expires,long now)
    {
        if(approved<=0||expires<=approved||expires-approved>60000||
            now<approved||now>=expires)
            throw new InvalidOperationException("LOCAL_CONSENT_APPROVAL_EXPIRED");
    }

    void AppendRecordBeforeDeadline(LedgerRecord record,long deadline,Action finalObservation=null)
    {
        LedgerRecord previous=CurrentRecord(ReadLedgerSnapshot());
        if(deadline!=0) {
            if(record.Event=="APPROVE") {
                if(deadline!=record.Expires||finalObservation==null)
                    throw new InvalidOperationException("LOCAL_CONSENT_DEADLINE_BINDING");
                finalObservation();
                RequireApprovalWriteWindow(record.Approved,record.Expires,DateTimeOffset.UtcNow.ToUnixTimeMilliseconds());
            } else {
                if(record.Event!="CONSUME"||deadline>record.Expires||finalObservation!=null)
                    throw new InvalidOperationException("LOCAL_CONSENT_DEADLINE_BINDING");
                record.EventAt=Math.Max(record.EventAt,DateTimeOffset.UtcNow.ToUnixTimeMilliseconds());
                if(record.EventAt>=deadline)
                    throw new InvalidOperationException("LOCAL_CONSENT_ADMISSION_EXPIRED");
            }
        } else if(record.Event=="APPROVE"||finalObservation!=null)
            throw new InvalidOperationException("LOCAL_CONSENT_DEADLINE_BINDING");
        record.StoreRevision=previous.StoreRevision+1;
        ValidateRecord(record,record.StoreRevision,previous);
        WriteNew(RecordPath(record.StoreRevision),Encoding.ASCII.GetBytes(record.Encode(storeId)));
        WriteHead(record.StoreRevision,record.ConsentRevision,record.Event,record.ApprovalId,false);
        LedgerRecord last=CurrentRecord(ReadLedgerSnapshot());
        Require(last.StoreRevision==record.StoreRevision&&last.Event==record.Event&&
            last.ApprovalId==record.ApprovalId,"LOCAL_CONSENT_APPEND_READBACK");
    }
    static LedgerRecord NewEvent(string eventName,string approval,string owner,string device,string action,
        int attempt,string payload,string target,string client,string native,string engine,
        long approved,long expires,long eventAt,long consentRevision)
    {
        return new LedgerRecord{ConsentRevision=consentRevision,Event=eventName,ApprovalId=approval,
            OwnerHash=owner,DeviceHash=device,ActionId=action,Attempt=attempt,PayloadHash=payload,
            TargetHash=target,ClientHash=client,NativeHash=native,EngineHash=engine,
            Approved=approved,Expires=expires,EventAt=eventAt};
    }
    ViaLocalOnDemandActivation.Consent ToConsent(LedgerRecord r)
    {
        return new ViaLocalOnDemandActivation.Consent{
            ApprovalId=r.ApprovalId,OwnerHash=r.OwnerHash,DeviceHash=r.DeviceHash,ActionId=r.ActionId,
            PayloadHash=r.PayloadHash,TargetHash=r.TargetHash,Attempt=r.Attempt,Approved=r.Approved,
            Expires=r.Expires,Revision=r.ConsentRevision,ClientHash=r.ClientHash,NativeHash=r.NativeHash,
            EngineHash=r.EngineHash
        };
    }
    bool WaitGate(int milliseconds)
    {
        try{return gate.WaitOne(milliseconds);}
        catch(AbandonedMutexException){return true;}
    }
    void ReleaseGate(){gate.ReleaseMutex();}
    void CheckAlive(){if(disposed)throw new ObjectDisposedException("ViaLocalImmediateConsentStore");}

    // Recheck the exact target after the attended decision and ledger wait.
    internal static void RequireUnchangedAttendedTarget(string actionId,string[] original,
        Func<ViaLocalOnDemandActivation.Target> observeCurrent)
    {
        if(original==null||original.Length!=2||observeCurrent==null)
            throw new InvalidOperationException("LOCAL_CONSENT_OBSERVATION_REQUIRED");
        var fresh=ViaLocalOnDemandActivation.Intent(observeCurrent(),actionId);
        if(fresh[0]!=original[0]||fresh[1]!=original[1])
            throw new InvalidOperationException("LOCAL_CONSENT_TARGET_CHANGED");
    }

    internal static ViaLocalOnDemandActivation.Consent ApproveAttended(string melDirectory,string deviceId,
        ViaLocalOnDemandActivation.Target target,string actionId,string clientHash,string nativeHash,string engineHash,Func<ViaLocalOnDemandActivation.Target> observeCurrent)
    {
        using(var process=System.Diagnostics.Process.GetCurrentProcess())
            if(!Environment.UserInteractive||process.SessionId<=0||Thread.CurrentThread.GetApartmentState()!=ApartmentState.STA)
                throw new InvalidOperationException("LOCAL_CONSENT_INTERACTIVE_REQUIRED");
        string[] pair=ViaLocalOnDemandActivation.Intent(target,actionId);
        RequireUnchangedAttendedTarget(actionId,pair,observeCurrent);
        if(!IsHex(clientHash,64)||!IsHex(nativeHash,64)||!IsHex(engineHash,64)||nativeHash==engineHash)
            throw new ArgumentException("LOCAL_CONSENT_BINARY_PINS");
        SecurityIdentifier sid=CurrentSid();
        string owner=HashAscii(sid.Value),device=DeviceHash(deviceId);
        string prompt="Autoriser UNE activation de cette fenetre Notepad ?\n\nAction: "+actionId+
            "\nPID: "+target.PID.ToString(Inv)+" Session: "+target.Session.ToString(Inv)+
            "\nFenetre: "+target.Window.ToString(Inv)+"\nCible SHA-256: "+pair[1]+
            "\nPayload SHA-256: "+pair[0]+"\nClient SHA-256: "+clientHash+
            "\nCompanion SHA-256: "+nativeHash+"\nMoteur SHA-256: "+engineHash+
            "\n\nValidite: 60 secondes. Usage unique. Aucun script ou clic generique.";
        if(MessageBox.Show(prompt,"VIA - consentement local LITE",MessageBoxButtons.YesNo,
            MessageBoxIcon.Warning,MessageBoxDefaultButton.Button2)!=DialogResult.Yes)return null;
        long approved=DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(),expires=approved+60000;
        RequireUnchangedAttendedTarget(actionId,pair,observeCurrent);
        RequireApprovalWriteWindow(approved,expires,DateTimeOffset.UtcNow.ToUnixTimeMilliseconds());
        string approval=Hex(RandomBytes(32));
        var store=OpenInternal(melDirectory,deviceId,true);
        try {
            if(!store.WaitGate(5000))throw new IOException("LOCAL_CONSENT_BUSY");
            try {
                LedgerRecord last=CurrentRecord(store.ReadLedgerSnapshot());
                if(last.Event=="APPROVE"&&last.Expires>DateTimeOffset.UtcNow.ToUnixTimeMilliseconds())
                    throw new InvalidOperationException("LOCAL_CONSENT_ALREADY_ACTIVE");
                RequireApprovalWriteWindow(approved,expires,DateTimeOffset.UtcNow.ToUnixTimeMilliseconds());
                store.AppendRecordBeforeDeadline(NewEvent("APPROVE",approval,owner,device,actionId,1,pair[0],pair[1],
                    clientHash,nativeHash,engineHash,approved,expires,approved,last.ConsentRevision+1),
                    expires,()=>RequireUnchangedAttendedTarget(actionId,pair,observeCurrent));
                LedgerRecord saved=CurrentRecord(store.ReadLedgerSnapshot());
                Require(saved.Event=="APPROVE"&&saved.ApprovalId==approval,"LOCAL_CONSENT_APPROVAL_READBACK");
                return store.ToConsent(saved);
            } finally {store.ReleaseGate();}
        } finally {store.Dispose();}
    }

    internal static bool RevokeAttended(string melDirectory,string deviceId)
    {
        using(var process=System.Diagnostics.Process.GetCurrentProcess())
            if(!Environment.UserInteractive||process.SessionId<=0)
                throw new InvalidOperationException("LOCAL_CONSENT_INTERACTIVE_REQUIRED");
        var store=OpenInternal(melDirectory,deviceId,false);
        try {
            if(!store.WaitGate(5000))throw new IOException("LOCAL_CONSENT_BUSY");
            try {
                LedgerRecord current=CurrentRecord(store.ReadLedgerSnapshot());
                if(current.Event!="APPROVE"||current.Expires<=DateTimeOffset.UtcNow.ToUnixTimeMilliseconds())return false;
                string prompt="Revoquer le consentement local courant ?\n\nAction: "+current.ActionId+
                    "\nApproval: "+current.ApprovalId+"\nCible SHA-256: "+current.TargetHash+
                    "\nLa prochaine phase TRY_ONCE sera refusee.";
                if(MessageBox.Show(prompt,"VIA - revoquer le consentement LITE",MessageBoxButtons.YesNo,
                    MessageBoxIcon.Warning,MessageBoxDefaultButton.Button2)!=DialogResult.Yes)return false;
                LedgerRecord latest=CurrentRecord(store.ReadLedgerSnapshot());
                if(latest.Event!="APPROVE"||latest.ApprovalId!=current.ApprovalId)
                    throw new InvalidOperationException("LOCAL_CONSENT_CHANGED_BEFORE_REVOKE");
                store.AppendRecord(NewEvent("REVOKE",latest.ApprovalId,latest.OwnerHash,latest.DeviceHash,
                    latest.ActionId,latest.Attempt,latest.PayloadHash,latest.TargetHash,latest.ClientHash,
                    latest.NativeHash,latest.EngineHash,latest.Approved,latest.Expires,
                    DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(),latest.ConsentRevision+1));
                return true;
            } finally {store.ReleaseGate();}
        } finally {store.Dispose();}
    }

    internal ViaLocalOnDemandActivation.Consent ReadCurrentConsent(string actionId,string payloadHash,
        string targetHash,int attempt,string clientHash,string nativeHash,string engineHash,long now,
        out long currentRevision)
    {
        CheckAlive();
        if(!WaitGate(5000))throw new IOException("LOCAL_CONSENT_BUSY");
        try {
            LedgerRecord last=CurrentRecord(ReadLedgerSnapshot());currentRevision=last.ConsentRevision;
            // A caller timestamp may predate the mutex wait or ledger read.
            // Never return an approval which has expired on the real clock.
            long checkedNow=Math.Max(now,DateTimeOffset.UtcNow.ToUnixTimeMilliseconds());
            if(last.Event!="APPROVE"||last.Expires<=checkedNow)return null;
            if(last.OwnerHash!=ownerHash||last.DeviceHash!=deviceHash||last.ActionId!=actionId||
                last.PayloadHash!=payloadHash||last.TargetHash!=targetHash||last.Attempt!=attempt||
                last.ClientHash!=clientHash||last.NativeHash!=nativeHash||last.EngineHash!=engineHash)return null;
            return ToConsent(last);
        } finally {ReleaseGate();}
    }
    internal static ViaLocalOnDemandActivation.Consent ReadCurrent(string melDirectory,string deviceId,
        string actionId,string payloadHash,string targetHash,int attempt,string clientHash,string nativeHash,
        string engineHash,long now,out long currentRevision)
    {
        var store=OpenInternal(melDirectory,deviceId,false);
        try{return store.ReadCurrentConsent(actionId,payloadHash,targetHash,attempt,clientHash,nativeHash,engineHash,now,out currentRevision);}
        finally{store.Dispose();}
    }

    // The authenticated local host supplies an actual fresh observation,
    // a native nonce and independently approved binary pins. Read only the
    // existing protected approval; no provisioning, renewal or consumption.
    // The resulting preparation is not admission or permission to act.
    internal static string[] PrepareObservedFieldsFromStore(string directory,string deviceId,
        string[] observedFields,string nonce,out long revision)
    {
        revision=0;
        if(observedFields==null)throw new ArgumentNullException("observedFields");
        string[] fields=(string[])observedFields.Clone();
        var pair=ViaLocalOnDemandActivation.ParseUnsealedEngineFields(fields,nonce);
        var target=pair.Item1;var preparation=pair.Item2;
        long now=DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        if(now<preparation.Observed||now>=preparation.ValidUntil)
            throw new InvalidOperationException("LOCAL_CONSENT_PREPARATION_STALE");
        var intent=ViaLocalOnDemandActivation.Intent(target,preparation.ActionId);
        long current;
        var consent=ReadCurrent(directory,deviceId,preparation.ActionId,intent[0],intent[1],1,
            preparation.ClientHash,preparation.NativeHash,preparation.EngineHash,now,out current);
        if(consent==null)
            throw new InvalidOperationException("LOCAL_CONSENT_PREPARATION_NOT_CURRENT");
        now=DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        preparation.GrantEvidence=ViaLocalOnDemandActivation.ConsentEvidence(target,preparation,consent,
            consent.OwnerHash,consent.DeviceHash,current,now)[1];
        fields[11]=preparation.GrantEvidence;
        var bound=ViaLocalOnDemandActivation.Build(target,preparation);
        ViaLocalOnDemandActivation.CheckPrepared(target,preparation,consent,consent.OwnerHash,
            consent.DeviceHash,current,DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(),bound.ContextHash);
        revision=current;
        return fields;
    }

    // The instance method consumes this exact opened store. It deliberately
    // retains the mutex and store inside ConsentLease on the calling thread.
    internal ConsentLease AcquireCurrentConsent(string melDirectory,string device,
        ViaLocalOnDemandActivation.Target target,ViaLocalOnDemandActivation.Preparation preparation,
        string expectedPreparedContext)
    {
        return AcquireCurrentConsentCore(melDirectory,device,target,preparation,expectedPreparedContext,null);
    }

    ConsentLease AcquireCurrentConsentCore(string melDirectory,string device,
        ViaLocalOnDemandActivation.Target target,ViaLocalOnDemandActivation.Preparation preparation,
        string expectedPreparedContext,long? expectedRevision)
    {
        CheckAlive();
        string expectedRoot=ConsentRoot(melDirectory);
        if(!String.Equals(expectedRoot,root,StringComparison.OrdinalIgnoreCase)||
            !String.Equals(device,deviceId,StringComparison.Ordinal))
            throw new InvalidOperationException("LOCAL_CONSENT_STORE_BINDING");
        if(!WaitGate(5000))throw new IOException("LOCAL_CONSENT_BUSY");
        bool handed=false;
        try {
            LedgerRecord last=CurrentRecord(ReadLedgerSnapshot());
            long admittedNow=DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
            if(last.Event!="APPROVE"||last.Expires<=admittedNow)
                throw new InvalidOperationException("LOCAL_CONSENT_NOT_CURRENT");
            // Compare the signed READY revision under the same mutex, before CONSUME.
            if(expectedRevision.HasValue&&last.ConsentRevision!=expectedRevision.Value)
                throw new InvalidOperationException("LOCAL_CONSENT_REVISION_CHANGED");
            var consent=ToConsent(last);
            ViaLocalOnDemandActivation.CheckPrepared(target,preparation,consent,ownerHash,
                deviceHash,last.ConsentRevision,admittedNow,expectedPreparedContext);
            AppendRecordBeforeDeadline(NewEvent("CONSUME",last.ApprovalId,last.OwnerHash,last.DeviceHash,last.ActionId,
                last.Attempt,last.PayloadHash,last.TargetHash,last.ClientHash,last.NativeHash,last.EngineHash,
                last.Approved,last.Expires,admittedNow,last.ConsentRevision),Math.Min(last.Expires,preparation.ValidUntil));
            LedgerRecord terminal=CurrentRecord(ReadLedgerSnapshot());
            Require(terminal.Event=="CONSUME"&&terminal.ApprovalId==last.ApprovalId,
                "LOCAL_CONSENT_CONSUME_READBACK");
            handed=true;
            return new ConsentLease(this,consent,last.ConsentRevision,terminal.StoreRevision);
        } finally {
            if(!handed)ReleaseGate();
        }
    }

    // Typed factory for the authenticated native producer. The returned lease
    // owns the exact opened store and mutex until Dispose on this same thread.
    // On every pre-admission failure, the store is disposed and no lease escapes.
    internal static ConsentLease AcquireCurrent(string melDirectory,string device,
        ViaLocalOnDemandActivation.Target target,ViaLocalOnDemandActivation.Preparation preparation,
        string expectedPreparedContext)
    {
        var store=OpenInternal(melDirectory,device,false);
        try {
            return store.AcquireCurrentConsent(melDirectory,device,target,preparation,expectedPreparedContext);
        } catch {
            store.Dispose();
            throw;
        }
    }

    internal static ConsentLease AcquireExactCurrent(string melDirectory,string device,
        ViaLocalOnDemandActivation.Target target,ViaLocalOnDemandActivation.Preparation preparation,
        string expectedPreparedContext,long expectedRevision)
    {
        if(expectedRevision<=0)throw new ArgumentOutOfRangeException("expectedRevision");
        var store=OpenInternal(melDirectory,device,false);
        try {
            return store.AcquireCurrentConsentCore(melDirectory,device,target,preparation,
                expectedPreparedContext,expectedRevision);
        } catch {
            store.Dispose();
            throw;
        }
    }

    public void Dispose()
    {
        if(disposed)return;disposed=true;gate.Dispose();
    }
}

