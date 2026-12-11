# Read-only Windows process identity evidence. Not an activation or control API.
# Requires PROCESS_QUERY_LIMITED_INFORMATION, SYNCHRONIZE and TOKEN_QUERY.
# A zero-time wait checks liveness on the same handle; exit code 259 is ambiguous.
# Both identity values and the process creation time are read from one handle.
# https://learn.microsoft.com/windows/win32/api/appmodel/nf-appmodel-getapplicationusermodelid
# https://learn.microsoft.com/windows/win32/api/appmodel/nf-appmodel-getpackagefullname

function Initialize-MelPackagedProcessIdentity {
    if ('MelPackagedIdentity.NativeReader' -as [type]) { return }
    Add-Type -TypeDefinition @'
using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Security.Principal;
using System.Text;
namespace MelPackagedIdentity {
    public sealed class Evidence {
        public uint ProcessId { get; set; }
        public long CreationFileTime { get; set; }
        public string AppUserModelId { get; set; }
        public string PackageFullName { get; set; }
    }
    public static class NativeReader {
        const uint QueryLimited = 0x1000;
        const uint Synchronize = 0x00100000;
        const uint TokenQuery = 0x0008;
        const int TokenSessionId = 12;
        const int BufferTooSmall = 122;
        const uint WaitTimeout = 258;
        const uint MaxChars = 1024;

        [DllImport("kernel32.dll", SetLastError=true)]
        static extern IntPtr OpenProcess(uint access, bool inherit, uint processId);
        [DllImport("kernel32.dll", SetLastError=true)]
        static extern bool CloseHandle(IntPtr handle);
        [DllImport("kernel32.dll", SetLastError=true)]
        static extern uint WaitForSingleObject(IntPtr process, uint milliseconds);
        [DllImport("kernel32.dll", SetLastError=true)]
        static extern bool GetProcessTimes(IntPtr process, out long creation, out long exit,
                                           out long kernel, out long user);
        [DllImport("advapi32.dll", SetLastError=true)]
        static extern bool OpenProcessToken(IntPtr process, uint access, out IntPtr token);
        [DllImport("advapi32.dll", SetLastError=true)]
        static extern bool GetTokenInformation(IntPtr token, int informationClass, out uint value,
                                               uint length, out uint returnedLength);
        [DllImport("kernel32.dll", CharSet=CharSet.Unicode, ExactSpelling=true)]
        static extern int GetApplicationUserModelId(IntPtr process, ref uint length, StringBuilder value);
        [DllImport("kernel32.dll", CharSet=CharSet.Unicode, ExactSpelling=true)]
        static extern int GetPackageFullName(IntPtr process, ref uint length, StringBuilder value);

        delegate int IdentityQuery(IntPtr process, ref uint length, StringBuilder value);
        static string ReadString(IntPtr process, IdentityQuery query) {
            uint length=0;
            if (query(process, ref length, null)!=BufferTooSmall || length<2 || length>MaxChars) return null;
            var value=new StringBuilder((int)length);
            if (query(process, ref length, value)!=0 || length<2 || length>MaxChars) return null;
            var result=value.ToString();
            return result.Length+1==length ? result : null;
        }
        public static Evidence Read(uint processId) {
            if (processId==0) return null;
            IntPtr process=OpenProcess(QueryLimited | Synchronize, false, processId);
            if (process==IntPtr.Zero) return null;
            IntPtr token=IntPtr.Zero;
            try {
                if (!OpenProcessToken(process, TokenQuery, out token)) return null;
                using (var owner=new WindowsIdentity(token))
                using (var current=WindowsIdentity.GetCurrent())
                using (var self=Process.GetCurrentProcess()) {
                    if (owner.User==null || current.User==null || !owner.User.Equals(current.User)) return null;
                    uint session, returned;
                    if (!GetTokenInformation(token,TokenSessionId,out session,4,out returned) ||
                        returned!=4 || session!=(uint)self.SessionId) return null;
                }
                long creation, exit, kernel, user;
                if (!GetProcessTimes(process,out creation,out exit,out kernel,out user) || creation<=0) return null;
                if (WaitForSingleObject(process,0)!=WaitTimeout) return null;
                string aumid=ReadString(process, GetApplicationUserModelId);
                string package=ReadString(process, GetPackageFullName);
                if (String.IsNullOrEmpty(aumid) || String.IsNullOrEmpty(package)) return null;
                if (WaitForSingleObject(process,0)!=WaitTimeout) return null;
                return new Evidence { ProcessId=processId, CreationFileTime=creation,
                    AppUserModelId=aumid, PackageFullName=package };
            } catch (SystemException) { return null; }
            finally {
                if (token!=IntPtr.Zero) CloseHandle(token);
                CloseHandle(process);
            }
        }
    }
}
'@ -ErrorAction Stop
}
function Get-MelOwnPackagedProcessIdentity {
    param([Parameter(Mandatory=$true)][uint32]$ProcessId)
    Initialize-MelPackagedProcessIdentity
    [MelPackagedIdentity.NativeReader]::Read($ProcessId)
}
function Test-MelPackagedIdentityEvidence {
    param($RegisteredIdentity,$ProcessEvidence)
    if ($null -eq $RegisteredIdentity -or $null -eq $ProcessEvidence) { return $false }
    if ($RegisteredIdentity.schema -cne 'mel.packaged-app-identity.v1' -or
        $RegisteredIdentity.kind -cne 'packaged' -or
        $RegisteredIdentity.control_authorized -isnot [bool] -or $RegisteredIdentity.control_authorized) { return $false }
    if ($ProcessEvidence.ProcessId -isnot [uint32] -or $ProcessEvidence.ProcessId -eq 0 -or
        $ProcessEvidence.CreationFileTime -isnot [long] -or $ProcessEvidence.CreationFileTime -le 0) { return $false }
    if ([string]::IsNullOrWhiteSpace([string]$RegisteredIdentity.app_user_model_id) -or
        [string]::IsNullOrWhiteSpace([string]$RegisteredIdentity.package_full_name)) { return $false }
    # Matching is evidence of identity only, never permission to launch or act.
    return ([string]$ProcessEvidence.AppUserModelId -ceq [string]$RegisteredIdentity.app_user_model_id -and
            [string]$ProcessEvidence.PackageFullName -ceq [string]$RegisteredIdentity.package_full_name)
}


# Read-only evidence for a directly owned, visible, top-level window.
# Hosted windows intentionally remain unverified: the host PID is not proof
# of the application displayed inside it. No focus, input or grant changes.
function Initialize-MelPackagedWindowEvidence {
    if ('MelPackagedIdentity.WindowReader' -as [type]) { return }
    Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
namespace MelPackagedIdentity {
    public static class WindowReader {
        [DllImport("user32.dll")] static extern bool IsWindow(IntPtr window);
        [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
        [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr window, uint flags);
        [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint pid);
        public static uint ReadDirectOwner(IntPtr window) {
            uint pid;
            if (window==IntPtr.Zero || !IsWindow(window) || !IsWindowVisible(window) ||
                GetAncestor(window,2)!=window || GetWindowThreadProcessId(window,out pid)==0) return 0;
            return pid;
        }
    }
}
'@ -ErrorAction Stop
}
function Test-MelDirectPackagedWindowEvidence {
    param([IntPtr]$WindowHandle,$RegisteredIdentity,
        [Parameter(Mandatory=$true)][scriptblock]$ReadWindowOwner,
        [Parameter(Mandatory=$true)][scriptblock]$ReadProcess)
    if ($WindowHandle -eq [IntPtr]::Zero) { return $false }
    try {
        $ownerBefore=& $ReadWindowOwner $WindowHandle
        if ($ownerBefore -isnot [uint32] -or $ownerBefore -eq 0) { return $false }
        $firstEvidence=& $ReadProcess $ownerBefore
        if (-not (Test-MelPackagedIdentityEvidence $RegisteredIdentity $firstEvidence) -or
            $firstEvidence.ProcessId -ne $ownerBefore) { return $false }
        $ownerAfter=& $ReadWindowOwner $WindowHandle
        if ($ownerAfter -isnot [uint32] -or $ownerAfter -ne $ownerBefore) { return $false }
        $secondEvidence=& $ReadProcess $ownerAfter
        if (-not (Test-MelPackagedIdentityEvidence $RegisteredIdentity $secondEvidence) -or
            $secondEvidence.ProcessId -ne $ownerAfter -or
            $secondEvidence.CreationFileTime -ne $firstEvidence.CreationFileTime) { return $false }
        $lastOwner=& $ReadWindowOwner $WindowHandle
        return ($lastOwner -is [uint32] -and $lastOwner -eq $ownerBefore)
    } catch { return $false }
}
function Test-MelOwnDirectPackagedWindowEvidence {
    param([IntPtr]$WindowHandle,$RegisteredIdentity)
    Initialize-MelPackagedWindowEvidence
    Test-MelDirectPackagedWindowEvidence -WindowHandle $WindowHandle -RegisteredIdentity $RegisteredIdentity -ReadWindowOwner {
        param($handle) [MelPackagedIdentity.WindowReader]::ReadDirectOwner($handle)
    } -ReadProcess {
        param($processId) Get-MelOwnPackagedProcessIdentity -ProcessId $processId
    }
}
