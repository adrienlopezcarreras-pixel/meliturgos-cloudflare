$script:ViaRestrictedIdentityFixtureSource = @'
public static class ViaRestrictedIdentityFixture
{
    [System.Runtime.InteropServices.DllImport("kernel32.dll")]
    static extern System.IntPtr GetCurrentProcess();
    [System.Runtime.InteropServices.DllImport("advapi32.dll", SetLastError=true)]
    static extern bool OpenProcessToken(System.IntPtr process, uint access,
        out Microsoft.Win32.SafeHandles.SafeFileHandle token);
    [System.Runtime.InteropServices.DllImport("advapi32.dll", SetLastError=true)]
    static extern bool IsTokenRestricted(System.IntPtr token);
    [System.Runtime.InteropServices.DllImport("advapi32.dll", CharSet=System.Runtime.InteropServices.CharSet.Unicode, SetLastError=true)]
    static extern bool LogonUser(string name, string domain, System.IntPtr password, int kind, int provider,
        out Microsoft.Win32.SafeHandles.SafeFileHandle token);

    static void Check(bool value, string error) { if (!value) throw new System.InvalidOperationException(error); }
    static void Reject(System.Action action, string error)
    {
        try { action(); } catch (System.InvalidOperationException ex) {
            if (ex.Message == error) return;
            throw;
        }
        throw new System.InvalidOperationException("EXPECTED_" + error);
    }

    public static void TestCurrentIdentity()
    {
        Microsoft.Win32.SafeHandles.SafeFileHandle token;
        if (!OpenProcessToken(GetCurrentProcess(), 0x0b, out token))
            throw new System.ComponentModel.Win32Exception(System.Runtime.InteropServices.Marshal.GetLastWin32Error());
        using (token)
        using (var current = System.Security.Principal.WindowsIdentity.GetCurrent()) {
            string sid = current.User.Value;
            string other = "S-1-5-21-1-2-3-4001";
            string third = "S-1-5-21-1-2-3-4002";
            bool missingRejected = false;
            try { ViaRestrictedIdentity.CreateForDistinctIdentity(System.IntPtr.Zero, other, third); }
            catch (System.ArgumentException ex) { missingRejected = ex.Message == "RESTRICTED_TOKEN_REQUIRED"; }
            Check(missingRejected, "RESTRICTED_TOKEN_MISSING_ACCEPTED");
            Reject(() => ViaRestrictedIdentity.CreateForDistinctIdentity(token.DangerousGetHandle(), sid, sid),
                "RESTRICTED_TOKEN_OWNER_IDENTITY");
            Reject(() => ViaRestrictedIdentity.CreateForDistinctIdentity(token.DangerousGetHandle(), sid, other),
                "RESTRICTED_TOKEN_HOST_IDENTITY");
            var groupCheck = typeof(ViaRestrictedIdentity).GetMethod("IsPrivilegedGroup",
                System.Reflection.BindingFlags.NonPublic | System.Reflection.BindingFlags.Static);
            Check(groupCheck != null, "RESTRICTED_TOKEN_GROUP_CHECK_MISSING");
            Check((bool)groupCheck.Invoke(null, new object[] { new System.Security.Principal.SecurityIdentifier("S-1-5-32-544") }),
                "RESTRICTED_TOKEN_ADMIN_GROUP_ACCEPTED");
            Check(!(bool)groupCheck.Invoke(null, new object[] { new System.Security.Principal.SecurityIdentifier("S-1-5-32-545") }),
                "RESTRICTED_TOKEN_USERS_GROUP_REJECTED");
            // A restricted current-user token is a fixture, not an isolated account.
            var method = typeof(ViaRestrictedIdentity).GetMethod("RestrictToken",
                System.Reflection.BindingFlags.NonPublic | System.Reflection.BindingFlags.Static);
            Check(method != null, "RESTRICTED_TOKEN_FIXTURE_METHOD_MISSING");
            using (var restricted = (Microsoft.Win32.SafeHandles.SafeFileHandle)method.Invoke(null, new object[] { token.DangerousGetHandle() }))
            using (var identity = new System.Security.Principal.WindowsIdentity(restricted.DangerousGetHandle())) {
                Check(IsTokenRestricted(restricted.DangerousGetHandle()), "RESTRICTED_TOKEN_FIXTURE_NOT_RESTRICTED");
                Check(identity.User.Value == sid, "RESTRICTED_TOKEN_FIXTURE_IDENTITY_CHANGED");
                Reject(() => ViaRestrictedIdentity.CreateForDistinctIdentity(restricted.DangerousGetHandle(), other, third),
                    "RESTRICTED_TOKEN_IDENTITY_MISMATCH");
            }
        }
    }

    public static void TestDistinctFixture(string user, System.Security.SecureString password)
    {
        System.IntPtr secret = System.Runtime.InteropServices.Marshal.SecureStringToGlobalAllocUnicode(password);
        try {
            Microsoft.Win32.SafeHandles.SafeFileHandle source;
            if (!LogonUser(user, ".", secret, 2, 0, out source))
                throw new System.ComponentModel.Win32Exception(System.Runtime.InteropServices.Marshal.GetLastWin32Error(), "LAB_FIXTURE_LOGON_FAILED");
            using (source)
            using (var identity = new System.Security.Principal.WindowsIdentity(source.DangerousGetHandle()))
            using (var owner = System.Security.Principal.WindowsIdentity.GetCurrent())
            using (var restricted = ViaRestrictedIdentity.CreateForDistinctIdentity(source.DangerousGetHandle(), identity.User.Value, owner.User.Value)) {
                Check(IsTokenRestricted(restricted.DangerousGetHandle()), "LAB_FIXTURE_NOT_RESTRICTED");
            }
        } finally { System.Runtime.InteropServices.Marshal.ZeroFreeGlobalAllocUnicode(secret); }
    }
}
'@
