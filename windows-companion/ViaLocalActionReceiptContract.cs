using System;
using System.IO;
using System.Diagnostics;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Collections.Generic;
using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;

// Native wire codec only. No listener, admission, signing key or action API.
// A parsed query is untrusted. A terminal record must originate from the
// authoritative native execution journal, not from this query or LITE.
internal static class ViaLocalActionReceiptContract
{
    internal const string QueryProtocol = "via.companion.local-action-receipt-query.v1";
    internal const string ReceiptProtocol = "via.companion.local-action-receipt.v1";
    internal const string PipeName = "VIA.Companion.LocalActionReceipt.v1";
    internal const int MaxFrame = 4096;
    static readonly CultureInfo Inv = CultureInfo.InvariantCulture;
    static readonly Regex Field = new Regex(@"\A *""([a-z_0-9]+)"" *: *(?:""([a-z0-9.\-]+)""|([0-9]+)) *\z", RegexOptions.CultureInvariant);

    internal sealed class Query
    {
        internal readonly string Challenge, ActionId, PayloadHash, TargetHash, ContextHash;
        internal readonly int Attempt;
        internal Query(string challenge, string actionId, int attempt, string payload, string target, string context)
        { Challenge=challenge; ActionId=actionId; Attempt=attempt; PayloadHash=payload; TargetHash=target; ContextHash=context; }
    }

    static bool Hex64(string s)
    {
        if(s==null || s.Length!=64)return false;
        foreach(char c in s)if(!((c>='0'&&c<='9')||(c>='a'&&c<='f')))return false;
        return true;
    }

    // Only the exact seven fields are legal. No escapes, duplicate keys,
    // extra fields, control characters, UTF8 BOM or embedded newlines.
    internal static Query ParseQuery(byte[] frame)
    {
        if(frame==null || frame.Length<3 || frame.Length>MaxFrame || frame[frame.Length-1]!=10)
            throw new FormatException("LOCAL_RECEIPT_QUERY_FRAME");
        for(int i=0;i<frame.Length-1;i++)
            if(frame[i]<32 || frame[i]>126)throw new FormatException("LOCAL_RECEIPT_QUERY_ASCII");
        string json=Encoding.ASCII.GetString(frame,0,frame.Length-1).Trim(' ');
        if(json.Length<2 || json[0]!='{' || json[json.Length-1]!='}')
            throw new FormatException("LOCAL_RECEIPT_QUERY_OBJECT");
        var values=new Dictionary<string,string>(StringComparer.Ordinal);
        var numeric=new HashSet<string>(StringComparer.Ordinal);
        foreach(string part in json.Substring(1,json.Length-2).Split(','))
        {
            var match=Field.Match(part);
            if(!match.Success)throw new FormatException("LOCAL_RECEIPT_QUERY_FIELD");
            string key=match.Groups[1].Value;
            if(values.ContainsKey(key))throw new FormatException("LOCAL_RECEIPT_QUERY_DUPLICATE");
            bool isNumeric=match.Groups[3].Success;
            if(isNumeric)numeric.Add(key);
            values.Add(key,match.Groups[isNumeric?3:2].Value);
        }
        string[] required={"protocol","challenge","action_id","attempt","payload_sha256","target_sha256","context_sha256"};
        if(values.Count!=required.Length)throw new FormatException("LOCAL_RECEIPT_QUERY_FIELD_SET");
        foreach(string k in required)if(!values.ContainsKey(k))throw new FormatException("LOCAL_RECEIPT_QUERY_FIELD_SET");
        if(values["protocol"]!=QueryProtocol || numeric.Count!=1 || !numeric.Contains("attempt"))
            throw new FormatException("LOCAL_RECEIPT_QUERY_PROTOCOL");
        int attempt;
        if(!Int32.TryParse(values["attempt"],NumberStyles.None,Inv,out attempt)||attempt<1||attempt>4||
           values["attempt"]!=attempt.ToString(Inv))throw new FormatException("LOCAL_RECEIPT_QUERY_ATTEMPT");
        foreach(string k in new[]{"challenge","action_id","payload_sha256","target_sha256","context_sha256"})
            if(!Hex64(values[k]))throw new FormatException("LOCAL_RECEIPT_QUERY_HASH");
        return new Query(values["challenge"],values["action_id"],attempt,values["payload_sha256"],values["target_sha256"],values["context_sha256"]);
    }

    // Only the consultation contract for *already durable terminal evidence*.
    // Unknown, absent or uncertain evidence cannot be encoded as non-admitted.
    // No method here signs, stores, executes, retries or establishes durability.
    internal static byte[] CanonicalTerminal(Query q, string actionId, int attempt,
        string payload, string target, string context, string evidenceHash,
        long revision, int pid, int session, string nativeHash, string engineHash, long issuedUnix)
    {
        if(q==null||!Hex64(q.Challenge)||!Hex64(actionId)||q.ActionId!=actionId||
           attempt<1||attempt>4||q.Attempt!=attempt||!Hex64(payload)||q.PayloadHash!=payload||
           !Hex64(target)||q.TargetHash!=target||!Hex64(context)||q.ContextHash!=context||
           !Hex64(evidenceHash)||!Hex64(nativeHash)||!Hex64(engineHash)||
           revision<=0||pid<=0||session<=0||issuedUnix<=0)
            throw new ArgumentException("LOCAL_RECEIPT_TERMINAL_BINDING");
        string canonical=String.Join("\n",new[]{ReceiptProtocol,q.Challenge,actionId,attempt.ToString(Inv),
            payload,target,context,"TERMINAL_DURABLE","false",evidenceHash,revision.ToString(Inv),
            pid.ToString(Inv),session.ToString(Inv),nativeHash,engineHash,"LOCAL_ONLY",issuedUnix.ToString(Inv)})+"\n";
        return Encoding.ASCII.GetBytes(canonical);
    }

    // Wire serialization only: no signature generation, lookup, authority,
    // execution or listener. A caller must first obtain authoritative durable
    // terminal evidence and authenticate the peer, then sign the exact canonical
    // bytes. A structurally valid frame is not itself proof of durability.
    internal static byte[] EncodeTerminalResponse(Query q, string actionId, int attempt,
        string payload, string target, string context, string evidenceHash,
        long revision, int pid, int session, string nativeHash, string engineHash, long issuedUnix,
        byte[] signature)
    {
        if(signature==null||signature.Length!=64)
            throw new ArgumentException("LOCAL_RECEIPT_SIGNATURE_P1363_LENGTH");
        byte[] canonical=CanonicalTerminal(q,actionId,attempt,payload,target,context,evidenceHash,
            revision,pid,session,nativeHash,engineHash,issuedUnix);
        string[] values=Encoding.ASCII.GetString(canonical).Split('\n');
        if(values.Length!=18||values[17]!="")throw new InvalidOperationException("LOCAL_RECEIPT_CANONICAL_FIELDS");
        string[] names={"protocol","challenge","action_id","attempt","payload_sha256","target_sha256",
            "context_sha256","outcome","never_admitted","evidence_sha256","revision","pid","session",
            "native_sha256","engine_sha256","mode","issued_unix"};
        var json=new StringBuilder("{");
        for(int i=0;i<names.Length;i++) {
            if(i!=0)json.Append(',');
            json.Append('"').Append(names[i]).Append("\":");
            bool literal=i==3||i==8||i==10||i==11||i==12||i==16;
            // CanonicalTerminal admits only fixed ASCII tokens, hex and
            // invariant positive decimal integers; no caller JSON or escapes.
            if(!literal)json.Append('"');
            json.Append(values[i]);
            if(!literal)json.Append('"');
        }
        json.Append(",\"signature\":\"").Append(BitConverter.ToString(signature).Replace("-","").ToLowerInvariant()).Append("\"}\n");
        byte[] frame=Encoding.ASCII.GetBytes(json.ToString());
        if(frame.Length>MaxFrame)throw new InvalidOperationException("LOCAL_RECEIPT_RESPONSE_FRAME");
        return frame;
    }

    // Dedicated receipt key. Unlike the native remote proposal HMAC or the
    // local status key, it is used only for the separate receipt protocol.
    // Open only an independently provisioned key; startup never creates,
    // exports a private key, replaces a key, or grants execution.
    internal const string ReceiptKeyName = "VIA.Companion.LocalActionReceipt.v1";
    internal const string StatusKeyName = "VIA.Companion.LocalStatus.v1";

    internal static CngKey OpenPinnedReceiptKey(string x,string y,string statusX,string statusY)
    {
        ValidateDistinctPins(x,y,statusX,statusY);
        using(var status=CngKey.Open(StatusKeyName,CngProvider.MicrosoftSoftwareKeyStorageProvider,CngKeyOpenOptions.None))
            ValidateKeyPolicy(status,StatusKeyName,statusX,statusY);
        var key=CngKey.Open(ReceiptKeyName,CngProvider.MicrosoftSoftwareKeyStorageProvider,CngKeyOpenOptions.None);
        try {
            ValidateKey(key,ReceiptKeyName,x,y,statusX,statusY);
            return key;
        } catch { key.Dispose();throw; }
    }

    static void ValidateDistinctPins(string x,string y,string statusX,string statusY)
    {
        if(!Hex64(x)||!Hex64(y)||!Hex64(statusX)||!Hex64(statusY)||(x==statusX&&y==statusY))
            throw new ArgumentException("LOCAL_RECEIPT_KEY_PINS");
    }

    // Internal policy validator also exercised on random named test keys.
    // Production lookup always fixes expectedName to ReceiptKeyName above.
    internal static void ValidateKey(CngKey key,string expectedName,string x,string y,string statusX,string statusY)
    {
        ValidateDistinctPins(x,y,statusX,statusY);
        if(expectedName==StatusKeyName)throw new ArgumentException("LOCAL_RECEIPT_KEY_POLICY");
        ValidateKeyPolicy(key,expectedName,x,y);
    }

    static void ValidateKeyPolicy(CngKey key,string expectedName,string x,string y)
    {
        if(!Hex64(x)||!Hex64(y)||key==null||String.IsNullOrEmpty(expectedName)||
           key.IsEphemeral||key.IsMachineKey||key.KeyName!=expectedName||
           key.Provider.Provider!=CngProvider.MicrosoftSoftwareKeyStorageProvider.Provider||
           key.Algorithm.Algorithm!=CngAlgorithm.ECDsaP256.Algorithm||
           key.KeyUsage!=CngKeyUsages.Signing||key.ExportPolicy!=CngExportPolicies.None)
            throw new ArgumentException("LOCAL_RECEIPT_KEY_POLICY");
        string[] coordinates=PublicCoordinates(key);
        if(coordinates[0]!=x||coordinates[1]!=y)throw new ArgumentException("LOCAL_RECEIPT_KEY_PIN_MISMATCH");
    }

    static string[] PublicCoordinates(CngKey key)
    {
        byte[] blob=key.Export(CngKeyBlobFormat.EccPublicBlob);
        if(blob.Length!=72||BitConverter.ToUInt32(blob,0)!=0x31534345||BitConverter.ToInt32(blob,4)!=32)
            throw new ArgumentException("LOCAL_RECEIPT_KEY_FORMAT");
        return new[]{BitConverter.ToString(blob,8,32).Replace("-","").ToLowerInvariant(),
            BitConverter.ToString(blob,40,32).Replace("-","").ToLowerInvariant()};
    }

    internal const string ReceiptPublicFileName="via-local-action-receipt-public.json";

    // Both endpoints must use an independently approved client hash and two
    // independent public keys. A pin file is not an approval source. The
    // returned handle is only a key; never an action or listener permission.
    static byte[] PublicDocument(string clientHash,string x,string y,string statusX,string statusY)
    {
        if(!Hex64(clientHash))throw new ArgumentException("LOCAL_RECEIPT_CLIENT_PIN");
        ValidateDistinctPins(x,y,statusX,statusY);
        return Encoding.ASCII.GetBytes("{\"protocol\":\""+ReceiptProtocol+"\",\"x\":\""+x+
            "\",\"y\":\""+y+"\",\"client_sha256\":\""+clientHash+
            "\",\"status_x\":\""+statusX+"\",\"status_y\":\""+statusY+"\"}\n");
    }

    static string ApprovedPublicPath(string directory)
    {
        if(String.IsNullOrEmpty(directory)||!Path.IsPathRooted(directory))
            throw new IOException("LOCAL_RECEIPT_PROVISION_PATH");
        directory=Path.GetFullPath(directory);
        string drive=Path.GetPathRoot(directory);
        if(drive==null||drive.Length!=3||drive[1]!=':'||drive[2]!=Path.DirectorySeparatorChar||new DriveInfo(drive).DriveType!=DriveType.Fixed)
            throw new IOException("LOCAL_RECEIPT_PROVISION_PATH");
        for(var part=new DirectoryInfo(directory);part!=null;part=part.Parent)
            if(!part.Exists||(part.Attributes&FileAttributes.ReparsePoint)!=0)
                throw new IOException("LOCAL_RECEIPT_PROVISION_PATH");
        return Path.Combine(directory,ReceiptPublicFileName);
    }

    static void CheckPublicFileAcl(FileStream stream)
    {
        var security=stream.GetAccessControl();
        using(var identity=WindowsIdentity.GetCurrent()) {
            var user=identity.User;
            var system=new SecurityIdentifier(WellKnownSidType.LocalSystemSid,null);
            if(user==null||user.Equals(system)||!security.AreAccessRulesProtected||
                !user.Equals(security.GetOwner(typeof(SecurityIdentifier))))
                throw new IOException("LOCAL_RECEIPT_PUBLIC_ACL");
            bool ownerAllowed=false,systemAllowed=false;
            foreach(FileSystemAccessRule rule in security.GetAccessRules(true,true,typeof(SecurityIdentifier))) {
                if(rule.IsInherited||rule.AccessControlType!=AccessControlType.Allow||
                    rule.FileSystemRights!=FileSystemRights.FullControl||rule.InheritanceFlags!=InheritanceFlags.None||
                    rule.PropagationFlags!=PropagationFlags.None)
                    throw new IOException("LOCAL_RECEIPT_PUBLIC_ACL");
                if(user.Equals(rule.IdentityReference)&&!ownerAllowed)ownerAllowed=true;
                else if(system.Equals(rule.IdentityReference)&&!systemAllowed)systemAllowed=true;
                else throw new IOException("LOCAL_RECEIPT_PUBLIC_ACL");
            }
            if(!ownerAllowed||!systemAllowed)throw new IOException("LOCAL_RECEIPT_PUBLIC_ACL");
        }
    }

    internal static FileStream OpenApprovedPublicFile(string directory,string clientHash,
        string x,string y,string statusX,string statusY)
    {
        byte[] expected=PublicDocument(clientHash,x,y,statusX,statusY);
        string path=ApprovedPublicPath(directory);
        if((File.GetAttributes(path)&(FileAttributes.Directory|FileAttributes.ReparsePoint))!=0)
            throw new IOException("LOCAL_RECEIPT_PUBLIC_PATH");
        var stream=new FileStream(path,FileMode.Open,FileAccess.Read,FileShare.Read);
        try {
            if(stream.Length!=expected.Length)throw new IOException("LOCAL_RECEIPT_PUBLIC_PIN_MISMATCH");
            CheckPublicFileAcl(stream);
            for(int i=0;i<expected.Length;i++)if(stream.ReadByte()!=expected[i])
                throw new IOException("LOCAL_RECEIPT_PUBLIC_PIN_MISMATCH");
            if(stream.ReadByte()!=-1||stream.Length!=expected.Length||ApprovedPublicPath(directory)!=path||
               (File.GetAttributes(path)&(FileAttributes.Directory|FileAttributes.ReparsePoint))!=0)
                throw new IOException("LOCAL_RECEIPT_PUBLIC_CHANGED");
            stream.Position=0;return stream;
        } catch {stream.Dispose();throw;}
    }

    // No implicit trust in file contents, and no create, adopt or rotation.
    // Keep the public file open without write/delete sharing while opening the
    // real CNG keys. This does not certify the running executable or peer.
    internal static CngKey OpenApprovedReceiptKey(string directory,string clientHash,
        string x,string y,string statusX,string statusY)
    {
        using(var pins=OpenApprovedPublicFile(directory,clientHash,x,y,statusX,statusY))
            return OpenPinnedReceiptKey(x,y,statusX,statusY);
    }


    // Dedicated attestation purpose: the existing status key is read-only
    // and the receipt key is terminal-only. Never create or adopt a key here.
    internal const string AttestationKeyName="VIA.Companion.ImmediateAttestation.v2";
    internal const string AttestationPublicFileName="via-local-action-attestation-public.json";

    internal static void ValidateAttestationKey(CngKey key,string expectedName,
        string x,string y,string receiptX,string receiptY,string statusX,string statusY)
    {
        ValidateDistinctPins(receiptX,receiptY,statusX,statusY);
        ValidateDistinctPins(x,y,receiptX,receiptY);
        ValidateDistinctPins(x,y,statusX,statusY);
        if(expectedName==ReceiptKeyName||expectedName==StatusKeyName)
            throw new ArgumentException("LOCAL_ATTESTATION_KEY_PURPOSE");
        ValidateKeyPolicy(key,expectedName,x,y);
    }

    static byte[] AttestationPublicDocument(string clientHash,string x,string y,
        string receiptX,string receiptY,string statusX,string statusY)
    {
        if(!Hex64(clientHash))throw new ArgumentException("LOCAL_ATTESTATION_CLIENT_PIN");
        ValidateDistinctPins(receiptX,receiptY,statusX,statusY);
        ValidateDistinctPins(x,y,receiptX,receiptY);
        ValidateDistinctPins(x,y,statusX,statusY);
        return Encoding.ASCII.GetBytes("{\"protocol\":\"via.companion.local-action.immediate-attestation.v2\",\"x\":\""+x+
            "\",\"y\":\""+y+"\",\"client_sha256\":\""+clientHash+
            "\",\"receipt_x\":\""+receiptX+"\",\"receipt_y\":\""+receiptY+
            "\",\"status_x\":\""+statusX+"\",\"status_y\":\""+statusY+"\"}\n");
    }

    // Requires an independently approved, protected attestation pin file and
    // exact receipt/status pins. The file is not an approval source. Missing
    // material fails closed; provisioning and live dispatch remain separate.
    internal static CngKey OpenApprovedAttestationKey(string directory,string clientHash,
        string x,string y,string receiptX,string receiptY,string statusX,string statusY)
    {
        byte[] expected=AttestationPublicDocument(clientHash,x,y,receiptX,receiptY,statusX,statusY);
        string path=Path.Combine(Path.GetDirectoryName(ApprovedPublicPath(directory)),AttestationPublicFileName);
        if((File.GetAttributes(path)&(FileAttributes.Directory|FileAttributes.ReparsePoint))!=0)
            throw new IOException("LOCAL_ATTESTATION_PUBLIC_PATH");
        using(var pins=OpenApprovedPublicFile(directory,clientHash,receiptX,receiptY,statusX,statusY))
        using(var receipt=OpenPinnedReceiptKey(receiptX,receiptY,statusX,statusY))
        using(var stream=new FileStream(path,FileMode.Open,FileAccess.Read,FileShare.Read)) {
            CheckPublicFileAcl(stream);
            if(stream.Length!=expected.Length)throw new IOException("LOCAL_ATTESTATION_PUBLIC_PIN_MISMATCH");
            for(int i=0;i<expected.Length;i++)if(stream.ReadByte()!=expected[i])
                throw new IOException("LOCAL_ATTESTATION_PUBLIC_PIN_MISMATCH");
            if(stream.ReadByte()!=-1||stream.Length!=expected.Length||
               Path.Combine(Path.GetDirectoryName(ApprovedPublicPath(directory)),AttestationPublicFileName)!=path||
               (File.GetAttributes(path)&(FileAttributes.Directory|FileAttributes.ReparsePoint))!=0)
                throw new IOException("LOCAL_ATTESTATION_PUBLIC_CHANGED");
            var key=CngKey.Open(AttestationKeyName,CngProvider.MicrosoftSoftwareKeyStorageProvider,CngKeyOpenOptions.None);
            try {
                ValidateAttestationKey(key,AttestationKeyName,x,y,receiptX,receiptY,statusX,statusY);
                return key;
            } catch { key.Dispose();throw; }
        }
    }

    // Explicit attended provisioning, with the original protected receipt
    // pin document held open and both existing keys checked. This method
    // is called only after the native desktop confirmation; no listener or
    // action permission is created.
    internal static string ProvisionOwnerAttestationKey(string directory,string clientHash,
        string receiptX,string receiptY,string statusX,string statusY)
    {
        using(var process=Process.GetCurrentProcess())
            if(!Environment.UserInteractive||process.SessionId<=0||
                Thread.CurrentThread.GetApartmentState()!=ApartmentState.STA)
                throw new InvalidOperationException("LOCAL_ATTESTATION_INTERACTIVE_REQUIRED");
        using(var pins=OpenApprovedPublicFile(directory,clientHash,receiptX,receiptY,statusX,statusY))
        using(var status=CngKey.Open(StatusKeyName,CngProvider.MicrosoftSoftwareKeyStorageProvider,CngKeyOpenOptions.None))
        using(var receipt=OpenPinnedReceiptKey(receiptX,receiptY,statusX,statusY))
            return ProvisionNewAttestationKey(directory,AttestationKeyName,
                receipt,ReceiptKeyName,status,StatusKeyName,clientHash,receiptX,receiptY,statusX,statusY);
    }

    // The same create-only writer is exercised with isolated named fixtures.
    // Orphaned keys and partial files are not automatically repaired.
    internal static string ProvisionNewAttestationKey(string directory,string attestationName,
        CngKey receipt,string receiptName,CngKey status,string statusName,string clientHash,
        string receiptX,string receiptY,string statusX,string statusY)
    {
        if(!Hex64(clientHash)||String.IsNullOrEmpty(attestationName)||receiptName==statusName||
           attestationName==receiptName||attestationName==statusName||
           attestationName==ReceiptKeyName||attestationName==StatusKeyName)
            throw new ArgumentException("LOCAL_ATTESTATION_PROVISION_ARGUMENT");
        ValidateDistinctPins(receiptX,receiptY,statusX,statusY);
        ValidateKeyPolicy(receipt,receiptName,receiptX,receiptY);
        ValidateKeyPolicy(status,statusName,statusX,statusY);
        string path=Path.Combine(Path.GetDirectoryName(ApprovedPublicPath(directory)),AttestationPublicFileName);
        try { File.GetAttributes(path);throw new IOException("LOCAL_ATTESTATION_PUBLIC_ALREADY_PRESENT"); }
        catch(FileNotFoundException) { }
        var provider=CngProvider.MicrosoftSoftwareKeyStorageProvider;
        if(CngKey.Exists(attestationName,provider,CngKeyOpenOptions.None))
            throw new IOException("LOCAL_ATTESTATION_KEY_ALREADY_PRESENT");
        var security=new FileSecurity();
        using(var identity=WindowsIdentity.GetCurrent()) {
            var owner=identity.User;
            var system=new SecurityIdentifier(WellKnownSidType.LocalSystemSid,null);
            if(owner==null||owner.Equals(system))throw new InvalidOperationException("LOCAL_ATTESTATION_OWNER_REQUIRED");
            security.SetOwner(owner);
            security.SetAccessRuleProtection(true,false);
            security.AddAccessRule(new FileSystemAccessRule(owner,FileSystemRights.FullControl,AccessControlType.Allow));
            security.AddAccessRule(new FileSystemAccessRule(system,FileSystemRights.FullControl,AccessControlType.Allow));
        }
        var parameters=new CngKeyCreationParameters{Provider=provider,KeyUsage=CngKeyUsages.Signing,ExportPolicy=CngExportPolicies.None};
        using(var key=CngKey.Create(CngAlgorithm.ECDsaP256,attestationName,parameters)) {
            string[] xy=PublicCoordinates(key);
            ValidateAttestationKey(key,attestationName,xy[0],xy[1],receiptX,receiptY,statusX,statusY);
            byte[] data=AttestationPublicDocument(clientHash,xy[0],xy[1],receiptX,receiptY,statusX,statusY);
            using(var stream=new FileStream(path,FileMode.CreateNew,FileSystemRights.FullControl,
                FileShare.None,4096,FileOptions.WriteThrough,security)) {
                CheckPublicFileAcl(stream);
                stream.Write(data,0,data.Length);stream.Flush(true);stream.Position=0;
                for(int i=0;i<data.Length;i++)if(stream.ReadByte()!=data[i])
                    throw new IOException("LOCAL_ATTESTATION_PUBLIC_READBACK");
                if(stream.ReadByte()!=-1||stream.Length!=data.Length)
                    throw new IOException("LOCAL_ATTESTATION_PUBLIC_READBACK");
                CheckPublicFileAcl(stream);
            }
        }
        return path;
    }

    // Called only after attended confirmation in the native desktop.
    // Requires an already provisioned exact status key. Never a startup
    // action, remote command, IPC listener or action grant.
    internal static string ProvisionOwnerReceiptKey(string directory,string clientHash,string statusX,string statusY)
    {
        using(var process=Process.GetCurrentProcess())
            if(!Environment.UserInteractive||process.SessionId<=0)throw new InvalidOperationException("LOCAL_RECEIPT_INTERACTIVE_REQUIRED");
        using(var status=CngKey.Open(StatusKeyName,CngProvider.MicrosoftSoftwareKeyStorageProvider,CngKeyOpenOptions.None))
            return ProvisionNewKey(directory,ReceiptKeyName,status,StatusKeyName,clientHash,statusX,statusY);
    }

    // Same material writer exercised with random isolated fixture keys.
    // Never adopt, replace, rotate or delete an existing key or pin file.
    // A crash between key creation and publication leaves an orphan which
    // is deliberately refused, for explicit owner reconciliation.
    internal static string ProvisionNewKey(string directory,string receiptName,CngKey status,string statusName,
        string clientHash,string statusX,string statusY)
    {
        if(!Hex64(clientHash)||String.IsNullOrEmpty(receiptName)||receiptName==statusName||receiptName==StatusKeyName)
            throw new ArgumentException("LOCAL_RECEIPT_PROVISION_ARGUMENT");
        ValidateKeyPolicy(status,statusName,statusX,statusY);
        string path=ApprovedPublicPath(directory);
        try { File.GetAttributes(path);throw new IOException("LOCAL_RECEIPT_PUBLIC_ALREADY_PRESENT"); }
        catch(FileNotFoundException) { }
        var provider=CngProvider.MicrosoftSoftwareKeyStorageProvider;
        if(CngKey.Exists(receiptName,provider,CngKeyOpenOptions.None))
            throw new IOException("LOCAL_RECEIPT_KEY_ALREADY_PRESENT");
        var parameters=new CngKeyCreationParameters{Provider=provider,KeyUsage=CngKeyUsages.Signing,ExportPolicy=CngExportPolicies.None};
        using(var key=CngKey.Create(CngAlgorithm.ECDsaP256,receiptName,parameters)) {
            string[] xy=PublicCoordinates(key);
            ValidateKey(key,receiptName,xy[0],xy[1],statusX,statusY);
            byte[] data=PublicDocument(clientHash,xy[0],xy[1],statusX,statusY);
            var security=new FileSecurity();
            using(var identity=WindowsIdentity.GetCurrent()) {
                security.SetOwner(identity.User);
                security.SetAccessRuleProtection(true,false);
                security.AddAccessRule(new FileSystemAccessRule(identity.User,FileSystemRights.FullControl,AccessControlType.Allow));
                security.AddAccessRule(new FileSystemAccessRule(new SecurityIdentifier(WellKnownSidType.LocalSystemSid,null),FileSystemRights.FullControl,AccessControlType.Allow));
            }
            // CreateNew, durable flush and exact readback. Do not repair or
            // remove a partial file; no automatic recovery of key material.
            using(var stream=new FileStream(path,FileMode.CreateNew,FileSystemRights.FullControl,FileShare.None,4096,FileOptions.WriteThrough,security)) {
                stream.Write(data,0,data.Length);stream.Flush(true);stream.Position=0;
                byte[] saved=new byte[data.Length];int offset=0;
                while(offset<saved.Length) { int n=stream.Read(saved,offset,saved.Length-offset);if(n==0)throw new EndOfStreamException();offset+=n; }
                if(stream.Length!=data.Length||!String.Equals(Encoding.ASCII.GetString(saved),Encoding.ASCII.GetString(data),StringComparison.Ordinal))
                    throw new IOException("LOCAL_RECEIPT_PUBLIC_READBACK");
            }
        }
        return path;
    }

    // Proposed two-stage local consent canonicalization. This object proves
    // nothing about who approved it: the future authoritative local owner
    // control must create it only after an attended decision, and independently
    // revalidate revocation, STOP, peer, slot and exact target at admission.
    // The human decision precedes the short nonce. No context-hash cycle.
    internal sealed class LocalConsent
    {
        readonly byte[] canonical;
        readonly long approved, expires, slotUntil;
        internal LocalConsent(string approvalId,string ownerSidHash,string deviceHash,string actionId,int attempt,
            string payload,string target,string slotId,long slotRevision,long slotUntilMs,long approvedMs,long expiresMs,
            string clientHash,string nativeHash,string engineHash,long consentRevision)
        {
            if(attempt!=1||consentRevision<=0||slotRevision<=0||
                approvedMs<=0||expiresMs<=approvedMs||expiresMs-approvedMs>60000||slotUntilMs<expiresMs)
                throw new ArgumentException("LOCAL_CONSENT_INTERVAL_OR_ID");
            foreach(string value in new[]{approvalId,ownerSidHash,deviceHash,actionId,payload,target,slotId,clientHash,nativeHash,engineHash})
                if(!NonzeroHex(value,64))throw new ArgumentException("LOCAL_CONSENT_HASH");
            approved=approvedMs;expires=expiresMs;slotUntil=slotUntilMs;
            canonical=Encoding.ASCII.GetBytes(String.Join("\n",new[]{
                "via.local-action.activation-owner-consent.v1",approvalId,ownerSidHash,deviceHash,
                actionId,attempt.ToString(Inv),payload,target,slotId,slotRevision.ToString(Inv),slotUntilMs.ToString(Inv),
                approvedMs.ToString(Inv),expiresMs.ToString(Inv),clientHash,nativeHash,engineHash,consentRevision.ToString(Inv),"LOCAL_ONLY","ATTENDED_SINGLE_ACTIVATION"})+"\n");
        }
        static bool NonzeroHex(string value,int length)
        {
            if(value==null||value.Length!=length)return false;
            bool nonzero=false;
            foreach(char c in value) {
                if(!((c>='0'&&c<='9')||(c>='a'&&c<='f')))return false;
                if(c!='0')nonzero=true;
            }
            return nonzero;
        }
        internal byte[] ApprovalBytes() { return (byte[])canonical.Clone(); }
        // A digest is not a grant. This pure method never consumes a nonce,
        // grants permission or authorizes execution. No new expiry is allowed.
        internal byte[] BindNonce(string nonce,long observedMs,long validUntilMs)
        {
            if(!NonzeroHex(nonce,32)||observedMs<approved||validUntilMs<=observedMs||
                validUntilMs-observedMs>5000||validUntilMs>expires||validUntilMs>slotUntil)
                throw new ArgumentException("LOCAL_CONSENT_NONCE_INTERVAL");
            string approvalHash=BitConverter.ToString(Digest(canonical)).Replace("-","").ToLowerInvariant();
            return Encoding.ASCII.GetBytes(String.Join("\n",new[]{"via.local-action.activation-consent-evidence.v1",
                approvalHash,nonce,observedMs.ToString(Inv),validUntilMs.ToString(Inv),"LOCAL_ONLY"})+"\n");
        }
    }

    internal static byte[] Digest(byte[] canonical)
    {
        if(canonical==null||canonical.Length==0||canonical.Length>MaxFrame)throw new ArgumentException("LOCAL_RECEIPT_CANONICAL_LENGTH");
        using(var sha=SHA256.Create())return sha.ComputeHash(canonical);
    }
}
