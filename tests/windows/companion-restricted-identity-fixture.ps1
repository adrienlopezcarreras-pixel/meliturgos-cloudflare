$script:ViaRestrictedIdentityFixtureSource = @'
public static class ViaRestrictedIdentityFixture
{
    [System.Runtime.InteropServices.DllImport("kernel32.dll")]
    static extern System.IntPtr GetCurrentProcess();
    [System.Runtime.InteropServices.DllImport("kernel32.dll")]
    static extern System.IntPtr GetCurrentThread();
    [System.Runtime.InteropServices.DllImport("advapi32.dll", SetLastError=true)]
    static extern bool OpenProcessToken(System.IntPtr process, uint access,
        out Microsoft.Win32.SafeHandles.SafeFileHandle token);
    [System.Runtime.InteropServices.DllImport("advapi32.dll", SetLastError=true)]
    static extern bool IsTokenRestricted(System.IntPtr token);
    [System.Runtime.InteropServices.DllImport("advapi32.dll", CharSet=System.Runtime.InteropServices.CharSet.Unicode, SetLastError=true)]
    static extern bool LogonUser(string name, string domain, System.IntPtr password, int kind, int provider,
        out Microsoft.Win32.SafeHandles.SafeFileHandle token);
    [System.Runtime.InteropServices.DllImport("advapi32.dll", SetLastError=true)]
    static extern bool DuplicateTokenEx(System.IntPtr source, uint access, System.IntPtr attributes,
        int impersonationLevel, int tokenType, out Microsoft.Win32.SafeHandles.SafeFileHandle token);
    [System.Runtime.InteropServices.DllImport("advapi32.dll", SetLastError=true)]
    static extern bool ImpersonateLoggedOnUser(System.IntPtr token);
    [System.Runtime.InteropServices.DllImport("advapi32.dll", SetLastError=true)]
    static extern bool RevertToSelf();
    [System.Runtime.InteropServices.DllImport("advapi32.dll", SetLastError=true)]
    static extern bool OpenThreadToken(System.IntPtr thread, uint access, bool openAsSelf,
        out Microsoft.Win32.SafeHandles.SafeFileHandle token);
    [System.Runtime.InteropServices.StructLayout(System.Runtime.InteropServices.LayoutKind.Sequential)]
    struct SidAndAttributes { public System.IntPtr Sid; public uint Attributes; }
    [System.Runtime.InteropServices.DllImport("advapi32.dll", SetLastError=true)]
    static extern bool CreateRestrictedToken(System.IntPtr token, uint flags, uint disableCount,
        System.IntPtr disabled, uint privilegeCount, System.IntPtr privileges, uint restrictedCount,
        System.IntPtr restricted, out Microsoft.Win32.SafeHandles.SafeFileHandle result);

    static void Check(bool value, string error) { if (!value) throw new System.InvalidOperationException(error); }
    static void Reject(System.Action action, string error)
    {
        try { action(); } catch (System.InvalidOperationException ex) {
            if (ex.Message == error) return;
            throw;
        }
        throw new System.InvalidOperationException("EXPECTED_" + error);
    }

    static object InvokeLauncher(Microsoft.Win32.SafeHandles.SafeFileHandle token, string executable,
        string command, int timeout, System.Func<bool> authorized)
    {
        var method = typeof(ViaIsolatedProcess).GetMethod("RunRestricted",
            System.Reflection.BindingFlags.NonPublic | System.Reflection.BindingFlags.Static);
        Check(method != null, "LAB_LAUNCHER_MISSING");
        try {
            return method.Invoke(null, new object[] { token, executable, command,
                System.Environment.SystemDirectory, timeout, authorized });
        } catch (System.Reflection.TargetInvocationException ex) {
            throw ex.InnerException;
        }
    }

    public static void TestLauncherLifecycle()
    {
        Microsoft.Win32.SafeHandles.SafeFileHandle token;
        if (!OpenProcessToken(GetCurrentProcess(), 0x0b, out token))
            throw new System.ComponentModel.Win32Exception(System.Runtime.InteropServices.Marshal.GetLastWin32Error());
        using (token)
        using (var fixtureToken = CreateLauncherFixtureToken(token)) {
            string cmd = System.IO.Path.Combine(System.Environment.SystemDirectory, "cmd.exe");
            string quit = "\"" + cmd + "\" /d /c exit 17";
            string loop = "\"" + cmd + "\" /d /c for /L %i in (1,0,2) do @ver >nul";
            bool denied = false;
            try { InvokeLauncher(fixtureToken, cmd, quit, 5000, () => false); }
            catch (System.OperationCanceledException ex) { denied = ex.Message == "ISOLATED_AUTHORIZATION_DENIED"; }
            Check(denied, "LAB_LAUNCHER_ADMISSION_NOT_DENIED");
            uint exitCode = (uint)InvokeLauncher(fixtureToken, cmd, quit, 5000, () => true);
            Check(exitCode == 17, "LAB_LAUNCHER_EXIT_INVALID_0x" + exitCode.ToString("X8"));
            int calls = 0;
            denied = false;
            try { InvokeLauncher(fixtureToken, cmd, quit, 5000, () => ++calls == 1); }
            catch (System.OperationCanceledException ex) { denied = ex.Message == "ISOLATED_AUTHORIZATION_DENIED"; }
            Check(denied && calls == 2, "LAB_LAUNCHER_PRE_RESUME_NOT_DENIED");
            calls = 0;
            denied = false;
            try { InvokeLauncher(fixtureToken, cmd, loop, 5000, () => ++calls < 5); }
            catch (System.OperationCanceledException ex) { denied = ex.Message == "ISOLATED_AUTHORIZATION_REVOKED"; }
            Check(denied, "LAB_LAUNCHER_REVOCATION_NOT_ENFORCED");
            bool timedOut = false;
            try { InvokeLauncher(fixtureToken, cmd, loop, 200, () => true); }
            catch (System.TimeoutException ex) { timedOut = ex.Message == "ISOLATED_PROCESS_TIMEOUT"; }
            Check(timedOut, "LAB_LAUNCHER_TIMEOUT_NOT_ENFORCED");
        }
    }

    static Microsoft.Win32.SafeHandles.SafeFileHandle CreateLauncherFixtureToken(Microsoft.Win32.SafeHandles.SafeFileHandle source)
    {
        var everyone = new System.Security.Principal.SecurityIdentifier(
            System.Security.Principal.WellKnownSidType.WorldSid, null);
        byte[] binary = new byte[everyone.BinaryLength];
        everyone.GetBinaryForm(binary, 0);
        var pin = System.Runtime.InteropServices.GCHandle.Alloc(binary, System.Runtime.InteropServices.GCHandleType.Pinned);
        System.IntPtr entry = System.IntPtr.Zero;
        try {
            entry = System.Runtime.InteropServices.Marshal.AllocHGlobal(
                System.Runtime.InteropServices.Marshal.SizeOf(typeof(SidAndAttributes)));
            System.Runtime.InteropServices.Marshal.StructureToPtr(
                new SidAndAttributes { Sid = pin.AddrOfPinnedObject(), Attributes = 0 }, entry, false);
            Microsoft.Win32.SafeHandles.SafeFileHandle result;
            if (!CreateRestrictedToken(source.DangerousGetHandle(), 1, 0, System.IntPtr.Zero, 0,
                System.IntPtr.Zero, 1, entry, out result))
                throw new System.ComponentModel.Win32Exception(System.Runtime.InteropServices.Marshal.GetLastWin32Error(), "LAB_LAUNCHER_TOKEN_FAILED");
            return result;
        } finally {
            if (entry != System.IntPtr.Zero) System.Runtime.InteropServices.Marshal.FreeHGlobal(entry);
            pin.Free();
        }
    }

    static void CheckFixtureAccess(System.IntPtr restricted, string root)
    {
        string expectedSid;
        using (var identity = new System.Security.Principal.WindowsIdentity(restricted))
            expectedSid = identity.User.Value;
        Microsoft.Win32.SafeHandles.SafeFileHandle impersonation;
        if (!DuplicateTokenEx(restricted, 0x000c, System.IntPtr.Zero, 2, 2, out impersonation))
            throw new System.ComponentModel.Win32Exception(System.Runtime.InteropServices.Marshal.GetLastWin32Error(), "LAB_DUPLICATE_IMPERSONATION_FAILED");
        using (impersonation) {
            if (!ImpersonateLoggedOnUser(impersonation.DangerousGetHandle()))
                throw new System.ComponentModel.Win32Exception(System.Runtime.InteropServices.Marshal.GetLastWin32Error(), "LAB_IMPERSONATION_FAILED");
            try {
                Microsoft.Win32.SafeHandles.SafeFileHandle threadToken;
                if (!OpenThreadToken(GetCurrentThread(), 0x0008, true, out threadToken))
                    throw new System.ComponentModel.Win32Exception(System.Runtime.InteropServices.Marshal.GetLastWin32Error(), "LAB_THREAD_TOKEN_FAILED");
                using (threadToken)
                using (var threadIdentity = new System.Security.Principal.WindowsIdentity(threadToken.DangerousGetHandle())) {
                    Check(threadIdentity.User.Value == expectedSid, "LAB_THREAD_IDENTITY_MISMATCH");
                    Check(IsTokenRestricted(threadToken.DangerousGetHandle()), "LAB_THREAD_TOKEN_NOT_RESTRICTED");
                }
                string allowed = System.IO.Path.Combine(root, "allowed.txt");
                string denied = System.IO.Path.Combine(root, "denied.txt");
                Check(System.IO.File.ReadAllText(allowed) == "synthetic-data", "LAB_ALLOWED_CONTENT_INVALID");
                bool refused = false;
                try { System.IO.File.ReadAllText(denied); }
                catch (System.UnauthorizedAccessException) { refused = true; }
                Check(refused, "LAB_DENIED_FILE_READABLE");
            } finally {
                if (!RevertToSelf())
                    System.Environment.FailFast("LAB_REVERT_IMPERSONATION_FAILED");
            }
        }
    }

    public static void TestCurrentIdentity(string root)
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
                CheckFixtureAccess(restricted.DangerousGetHandle(), root);
            }
        }
    }

    public static void TestDistinctFixture(string user, System.Security.SecureString password, string expectedSid, string root)
    {
        System.IntPtr secret = System.Runtime.InteropServices.Marshal.SecureStringToGlobalAllocUnicode(password);
        try {
            Microsoft.Win32.SafeHandles.SafeFileHandle source;
            if (!LogonUser(user, ".", secret, 2, 0, out source))
                throw new System.ComponentModel.Win32Exception(System.Runtime.InteropServices.Marshal.GetLastWin32Error(), "LAB_FIXTURE_LOGON_FAILED");
            using (source)
            using (var identity = new System.Security.Principal.WindowsIdentity(source.DangerousGetHandle()))
            using (var owner = System.Security.Principal.WindowsIdentity.GetCurrent())
            using (var restricted = ViaRestrictedIdentity.CreateForDistinctIdentity(source.DangerousGetHandle(), expectedSid, owner.User.Value)) {
                Check(identity.User.Value == expectedSid, "LAB_FIXTURE_SID_MISMATCH");
                Check(IsTokenRestricted(restricted.DangerousGetHandle()), "LAB_FIXTURE_NOT_RESTRICTED");
                CheckFixtureAccess(restricted.DangerousGetHandle(), root);
            }
        } finally { System.Runtime.InteropServices.Marshal.ZeroFreeGlobalAllocUnicode(secret); }
    }
}
'@

function Set-RestrictedFixtureAcl([string]$Root, [Security.Principal.SecurityIdentifier]$FixtureSid) {
  . (Join-Path $PSScriptRoot 'companion-isolation-lab-common.ps1')
  $root = Get-FixtureRoot $Root
  $owner = [Security.Principal.WindowsIdentity]::GetCurrent().User
  $directoryAcl = Get-Acl -LiteralPath $root
  $directoryAcl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule(
    $FixtureSid, [Security.AccessControl.FileSystemRights]::ReadAndExecute,
    [Security.AccessControl.AccessControlType]::Allow)))
  Set-Acl -LiteralPath $root -AclObject $directoryAcl
  foreach ($name in @('allowed.txt', 'denied.txt')) {
    $path = Join-Path $root $name
    $acl = Get-Acl -LiteralPath $path
    $acl.SetAccessRuleProtection($true, $false)
    $acl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule(
      $owner, [Security.AccessControl.FileSystemRights]::FullControl,
      [Security.AccessControl.AccessControlType]::Allow)))
    $acl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule(
      $FixtureSid, [Security.AccessControl.FileSystemRights]::Read,
      [Security.AccessControl.AccessControlType]::Allow)))
    if ($name -eq 'denied.txt') {
      $acl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule(
        $FixtureSid, [Security.AccessControl.FileSystemRights]::ReadData,
        [Security.AccessControl.AccessControlType]::Deny)))
    }
    Set-Acl -LiteralPath $path -AclObject $acl
  }
}
