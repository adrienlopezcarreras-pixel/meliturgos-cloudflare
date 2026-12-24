using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Security.Principal;
using Microsoft.Win32.SafeHandles;

// Candidate primitive only: no process launch, IPC or authorization grant.
internal static class ViaRestrictedIdentity
{
    const uint DisableMaxPrivilege = 0x1;
    const int TokenType = 8, TokenPrivileges = 3, TokenSandboxInert = 15;
    const int TokenElevation = 20, TokenIntegrityLevel = 25;

    [StructLayout(LayoutKind.Sequential)]
    struct SidAndAttributes { public IntPtr Sid; public uint Attributes; }
    [StructLayout(LayoutKind.Sequential)]
    struct Luid { public uint Low; public int High; }

    [DllImport("advapi32.dll", SetLastError=true)]
    static extern bool CreateRestrictedToken(IntPtr token, uint flags, uint disableCount,
        IntPtr disabled, uint privilegeCount, IntPtr privileges, uint restrictedCount,
        IntPtr restricted, out SafeFileHandle result);
    [DllImport("advapi32.dll", SetLastError=true)]
    static extern bool GetTokenInformation(IntPtr token, int kind, IntPtr buffer,
        int length, out int returned);
    [DllImport("advapi32.dll", SetLastError=true)]
    static extern bool IsTokenRestricted(IntPtr token);
    [DllImport("advapi32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
    static extern bool LookupPrivilegeValue(string system, string name, out Luid luid);
    [DllImport("kernel32.dll")]
    static extern IntPtr GetCurrentProcess();
    [DllImport("advapi32.dll", SetLastError=true)]
    static extern bool OpenProcessToken(IntPtr process, uint access, out SafeFileHandle token);
    [DllImport("advapi32.dll", SetLastError=true)]
    static extern bool DuplicateTokenEx(IntPtr source, uint access, IntPtr attributes,
        int impersonationLevel, int tokenType, out SafeFileHandle result);

    static IntPtr Query(IntPtr token, int kind, out int length)
    {
        int size;
        GetTokenInformation(token, kind, IntPtr.Zero, 0, out size);
        if (size < 4 || size > 65536) throw new InvalidOperationException("RESTRICTED_TOKEN_QUERY_SIZE");
        IntPtr data = Marshal.AllocHGlobal(size);
        try {
            if (!GetTokenInformation(token, kind, data, size, out length))
                throw new Win32Exception(Marshal.GetLastWin32Error(), "RESTRICTED_TOKEN_QUERY_FAILED");
            if (length < 4 || length > size) throw new InvalidOperationException("RESTRICTED_TOKEN_QUERY_LENGTH");
            return data;
        } catch { Marshal.FreeHGlobal(data); throw; }
    }

    static int QueryInt(IntPtr token, int kind)
    {
        int length;
        IntPtr data = Query(token, kind, out length);
        try { return Marshal.ReadInt32(data); }
        finally { Marshal.FreeHGlobal(data); }
    }

    static void CheckIntegrity(IntPtr token)
    {
        int length;
        IntPtr data = Query(token, TokenIntegrityLevel, out length);
        try {
            if (length < IntPtr.Size) throw new InvalidOperationException("RESTRICTED_TOKEN_INTEGRITY_INVALID");
            IntPtr sid = Marshal.ReadIntPtr(data);
            if (sid == IntPtr.Zero) throw new InvalidOperationException("RESTRICTED_TOKEN_INTEGRITY_INVALID");
            string value = new SecurityIdentifier(sid).Value;
            uint rid;
            if (!value.StartsWith("S-1-16-", StringComparison.Ordinal) ||
                !UInt32.TryParse(value.Substring(7), out rid) || rid > 0x2000)
                throw new InvalidOperationException("RESTRICTED_TOKEN_INTEGRITY_TOO_HIGH");
        } finally { Marshal.FreeHGlobal(data); }
    }

    static void CheckRestrictedPrivileges(IntPtr token)
    {
        int length;
        IntPtr data = Query(token, TokenPrivileges, out length);
        try {
            int count = Marshal.ReadInt32(data);
            if (count < 0 || count > 1 || (count == 1 && length < 16))
                throw new InvalidOperationException("RESTRICTED_TOKEN_PRIVILEGES");
            if (count == 1) {
                Luid permitted;
                if (!LookupPrivilegeValue(null, "SeChangeNotifyPrivilege", out permitted))
                    throw new Win32Exception(Marshal.GetLastWin32Error(), "RESTRICTED_TOKEN_PRIVILEGE_LOOKUP");
                if (unchecked((uint)Marshal.ReadInt32(data, 4)) != permitted.Low ||
                    Marshal.ReadInt32(data, 8) != permitted.High)
                    throw new InvalidOperationException("RESTRICTED_TOKEN_PRIVILEGES");
            }
        } finally { Marshal.FreeHGlobal(data); }
    }

    static bool IsPrivilegedGroup(SecurityIdentifier sid)
    {
        string value = sid.Value;
        return value == "S-1-5-32-544" || value == "S-1-5-32-548" ||
            value == "S-1-5-32-549" || value == "S-1-5-32-550" ||
            value == "S-1-5-32-551" || value == "S-1-5-32-552" ||
            value == "S-1-5-32-578" || value == "S-1-5-32-580";
    }

    // expectedSid and ownerSid must come from trusted local configuration, never a request.
    internal static SafeFileHandle CreateForDistinctIdentity(IntPtr source, string expectedSid, string ownerSid)
    {
        if (source == IntPtr.Zero) throw new ArgumentException("RESTRICTED_TOKEN_REQUIRED");
        var expected = new SecurityIdentifier(expectedSid);
        var owner = new SecurityIdentifier(ownerSid);
        if (expected.Equals(owner)) throw new InvalidOperationException("RESTRICTED_TOKEN_OWNER_IDENTITY");
        SafeFileHandle processToken;
        if (!OpenProcessToken(GetCurrentProcess(), 0x0008, out processToken))
            throw new Win32Exception(Marshal.GetLastWin32Error(), "RESTRICTED_TOKEN_HOST_QUERY_FAILED");
        using (processToken)
        using (var current = new WindowsIdentity(processToken.DangerousGetHandle()))
            if (expected.Equals(current.User)) throw new InvalidOperationException("RESTRICTED_TOKEN_HOST_IDENTITY");
        if (QueryInt(source, TokenType) != 1) throw new InvalidOperationException("RESTRICTED_TOKEN_SOURCE_INVALID");
        SafeFileHandle snapshot;
        if (!DuplicateTokenEx(source, 0x000b, IntPtr.Zero, 2, 1, out snapshot))
            throw new Win32Exception(Marshal.GetLastWin32Error(), "RESTRICTED_TOKEN_DUPLICATE_FAILED");
        using (snapshot) {
            IntPtr token = snapshot.DangerousGetHandle();
            using (var identity = new WindowsIdentity(token))
                if (!expected.Equals(identity.User)) throw new InvalidOperationException("RESTRICTED_TOKEN_IDENTITY_MISMATCH");
            if (QueryInt(token, TokenElevation) != 0 || QueryInt(token, TokenSandboxInert) != 0)
                throw new InvalidOperationException("RESTRICTED_TOKEN_SOURCE_INVALID");
            CheckIntegrity(token);
            using (var identity = new WindowsIdentity(token)) {
                if (identity.User.AccountDomainSid == null) throw new InvalidOperationException("RESTRICTED_TOKEN_ACCOUNT_REQUIRED");
                foreach (IdentityReference group in identity.Groups)
                    if (IsPrivilegedGroup((SecurityIdentifier)group))
                        throw new InvalidOperationException("RESTRICTED_TOKEN_PRIVILEGED_GROUP");
            }
            return RestrictToken(token);
        }
    }

    static SafeFileHandle RestrictToken(IntPtr source)
    {
        using (var identity = new WindowsIdentity(source)) {
            var user = identity.User;
            byte[] binary = new byte[user.BinaryLength];
            user.GetBinaryForm(binary, 0);
            GCHandle pin = GCHandle.Alloc(binary, GCHandleType.Pinned);
            IntPtr entry = IntPtr.Zero;
            try {
                entry = Marshal.AllocHGlobal(Marshal.SizeOf(typeof(SidAndAttributes)));
                Marshal.StructureToPtr(new SidAndAttributes { Sid = pin.AddrOfPinnedObject(), Attributes = 0 }, entry, false);
                SafeFileHandle result;
                if (!CreateRestrictedToken(source, DisableMaxPrivilege, 0, IntPtr.Zero, 0,
                    IntPtr.Zero, 1, entry, out result))
                    throw new Win32Exception(Marshal.GetLastWin32Error(), "RESTRICTED_TOKEN_CREATE_FAILED");
                try {
                    if (result.IsInvalid || !IsTokenRestricted(result.DangerousGetHandle()))
                        throw new InvalidOperationException("RESTRICTED_TOKEN_NOT_RESTRICTED");
                    using (var restricted = new WindowsIdentity(result.DangerousGetHandle()))
                        if (!user.Equals(restricted.User))
                            throw new InvalidOperationException("RESTRICTED_TOKEN_IDENTITY_CHANGED");
                    CheckRestrictedPrivileges(result.DangerousGetHandle());
                    return result;
                } catch { result.Dispose(); throw; }
            } finally { if (entry != IntPtr.Zero) Marshal.FreeHGlobal(entry); pin.Free(); }
        }
    }
}
