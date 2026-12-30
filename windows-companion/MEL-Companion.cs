using System.Linq;
using System;
using System.IO;
using System.Net;
using System.Text;
using System.Drawing;
using System.Diagnostics;
using System.Collections.Generic;
using System.Security.Cryptography;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;
using System.Web.Script.Serialization;

internal sealed class CompanionExecutionContext
{
    public readonly bool IsLaboratory;
    public readonly string DataDirectory;
    public readonly string ConfigPath;
    public readonly string EnginePath;
    public readonly string DesktopMutexName;
    public readonly string RequiredServer;
    public readonly string RequiredComputerIdPrefix;

    CompanionExecutionContext(bool laboratory, string localAppData)
    {
        if (String.IsNullOrWhiteSpace(localAppData) || !Path.IsPathRooted(localAppData))
            throw new ArgumentException("COMPANION_LOCAL_APPDATA_INVALID");
        // The laboratory must not resolve a different directory via a
        // relative path, UNC path, junction or symbolic link. Production's
        // existing path is deliberately not changed by this check.
        if (laboratory) localAppData = ValidateLabRoot(localAppData);
        IsLaboratory = laboratory;
        DataDirectory = Path.Combine(localAppData, laboratory ? "MEL-Max3-Lab" : "MEL");
        ConfigPath = Path.Combine(DataDirectory, "computer.json");
        EnginePath = Path.Combine(DataDirectory, "MEL-Computer-Companion.ps1");
        DesktopMutexName = laboratory ? @"Global\MEL.Companion.Desktop.Max3Lab.v2" : @"Global\MEL.Companion.Desktop.v2";
        RequiredServer = laboratory ? "http://127.0.0.1:17693" : null;
        RequiredComputerIdPrefix = laboratory ? "max3-lab-" : null;
        if (laboratory) {
            CheckLabPath(DataDirectory, true, true);
            CheckLabPath(ConfigPath, false, true);
            CheckLabPath(EnginePath, false, true);
        }
    }

    // Read-only structural check, not an authorization or a proof of ACL,
    // hard-link, child-process isolation or race-free provisioning. The
    // startup gate remains closed until those independent checks exist.
    static string ValidateLabRoot(string localAppData)
    {
        bool windows = Environment.OSVersion.Platform == PlatformID.Win32NT;
        if (windows && (localAppData.StartsWith(@"\\", StringComparison.Ordinal) ||
            localAppData.Length < 3 || localAppData[1] != ':' ||
            (localAppData[2] != '\\' && localAppData[2] != '/')))
            throw new ArgumentException("MAX3_LAB_ROOT_NOT_LOCAL_ABSOLUTE");
        string canonical = Path.GetFullPath(localAppData);
        StringComparison comparison = windows ? StringComparison.OrdinalIgnoreCase : StringComparison.Ordinal;
        if (!String.Equals(localAppData.TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar),
            canonical.TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar), comparison))
            throw new ArgumentException("MAX3_LAB_ROOT_NOT_CANONICAL");
        for (DirectoryInfo directory = new DirectoryInfo(canonical); directory != null; directory = directory.Parent)
            CheckLabPath(directory.FullName, true, false);
        return canonical;
    }

    static void CheckLabPath(string path, bool directory, bool mayBeAbsent)
    {
        FileAttributes attributes;
        try { attributes = File.GetAttributes(path); }
        catch (FileNotFoundException) { if (mayBeAbsent) return; throw; }
        catch (DirectoryNotFoundException) { if (mayBeAbsent) return; throw; }
        if ((attributes & FileAttributes.ReparsePoint) != 0)
            throw new IOException("MAX3_LAB_REPARSE_POINT");
        if (((attributes & FileAttributes.Directory) != 0) != directory)
            throw new IOException("MAX3_LAB_PATH_WRONG_TYPE");
    }

    // Point-in-time read-only storage inspection. This is not permission to
    // start a process. The two account SIDs must come from an independently
    // reviewed lab/production identity record; this method checks only the
    // effective account and the supplied distinction, not that record's origin.
    public int InspectIsolatedStorage(string approvedLabSid, string productionSid)
    {
        if (!IsLaboratory || Environment.OSVersion.Platform != PlatformID.Win32NT)
            throw new InvalidOperationException("MAX3_LAB_STORAGE_WINDOWS_ONLY");
        var lab = new System.Security.Principal.SecurityIdentifier(approvedLabSid);
        var production = new System.Security.Principal.SecurityIdentifier(productionSid);
        if (!lab.IsAccountSid() || !production.IsAccountSid() || lab.Equals(production))
            throw new InvalidOperationException("MAX3_LAB_STORAGE_IDENTITIES_NOT_DISTINCT");
        using (var identity = System.Security.Principal.WindowsIdentity.GetCurrent())
            if (identity.User == null || !identity.User.Equals(lab))
                throw new InvalidOperationException("MAX3_LAB_STORAGE_ACCOUNT_MISMATCH");
        var drive = new DriveInfo(Path.GetPathRoot(DataDirectory));
        if (drive.DriveType != DriveType.Fixed || !String.Equals(drive.DriveFormat, "NTFS", StringComparison.OrdinalIgnoreCase))
            throw new IOException("MAX3_LAB_STORAGE_NTFS_REQUIRED");
        // Repeat structural checks; construction may have happened earlier.
        ValidateLabRoot(Path.GetDirectoryName(DataDirectory));
        CheckLabPath(DataDirectory, true, false);
        CheckLabPath(ConfigPath, false, false);
        CheckLabPath(EnginePath, false, false);
        var system = new System.Security.Principal.SecurityIdentifier(
            System.Security.Principal.WellKnownSidType.LocalSystemSid, null);
        int discovered = 1, checkedEntries = 0;
        bool configSeen = false, engineSeen = false;
        // Hold the existing ancestry and each directory through enumeration.
        // Query type/link count and DACL from the very same opened entry.
        var ancestors = new List<Microsoft.Win32.SafeHandles.SafeFileHandle>();
        try {
            LabImageLease.PinDirectoryChain(Path.GetDirectoryName(DataDirectory), ancestors, "MAX3_LAB_STORAGE");
            InspectLabEntry(DataDirectory, 0, lab, system, ref discovered, ref checkedEntries,
                ref configSeen, ref engineSeen);
        } finally {
            for (int i = ancestors.Count - 1; i >= 0; i--) ancestors[i].Dispose();
        }
        if (!configSeen || !engineSeen) throw new IOException("MAX3_LAB_STORAGE_REQUIRED_FILE_MISSING");
        // This is still a bounded inspection, not a persistent filesystem
        // sandbox or guarantee against a later same-SID/privileged writer.
        return checkedEntries;
    }

    void InspectLabEntry(string path, int depth, System.Security.Principal.SecurityIdentifier lab,
        System.Security.Principal.SecurityIdentifier system, ref int discovered, ref int checkedEntries,
        ref bool configSeen, ref bool engineSeen)
    {
        if (depth >= 64) throw new IOException("MAX3_LAB_STORAGE_DEPTH_LIMIT");
        using (var handle = LabImageLease.OpenStorageEntry(path)) {
            LabFileInformation info;
            if (!GetFileInformationByHandle(handle, out info))
                throw new IOException("MAX3_LAB_STORAGE_HANDLE_UNAVAILABLE");
            if ((info.FileAttributes & (uint)FileAttributes.ReparsePoint) != 0)
                throw new IOException("MAX3_LAB_REPARSE_POINT");
            bool directory = (info.FileAttributes & (uint)FileAttributes.Directory) != 0;
            bool config = String.Equals(path, ConfigPath, StringComparison.OrdinalIgnoreCase);
            bool engine = String.Equals(path, EnginePath, StringComparison.OrdinalIgnoreCase);
            if ((depth == 0 && !directory) || ((config || engine) && directory))
                throw new IOException("MAX3_LAB_PATH_WRONG_TYPE");
            if (!directory && info.NumberOfLinks != 1)
                throw new IOException("MAX3_LAB_STORAGE_FILE_ALIAS");
            CheckLabAcl(handle, depth == 0, lab, system);
            if (config) configSeen = true;
            if (engine) engineSeen = true;
            checkedEntries++;
            if (directory) {
                foreach (string entry in Directory.EnumerateFileSystemEntries(path)) {
                    if (++discovered > 4096) throw new IOException("MAX3_LAB_STORAGE_ENTRY_LIMIT");
                    InspectLabEntry(entry, depth + 1, lab, system, ref discovered, ref checkedEntries,
                        ref configSeen, ref engineSeen);
                }
            }
        }
    }

    // The operator-visible read-only admission must reject an otherwise
    // valid ACL tree when the current identity is privileged or impersonated.
    // Reuse the native process-token gate, but never start a child here.
    internal int InspectIsolatedStorageForAdmission(string approvedLabSid, string productionSid)
    {
        if (!IsLaboratory) throw new InvalidOperationException("MAX3_LAB_STORAGE_WINDOWS_ONLY");
        CompanionLabChildJob.AssertLaunchIdentity(approvedLabSid, productionSid);
        int entries = InspectIsolatedStorage(approvedLabSid, productionSid);
        CompanionLabChildJob.AssertLaunchIdentity(approvedLabSid, productionSid);
        return entries;
    }

    [DllImport("advapi32.dll")]
    static extern uint GetSecurityInfo(Microsoft.Win32.SafeHandles.SafeFileHandle handle, int objectType,
        uint securityInfo, out IntPtr owner, IntPtr group, out IntPtr dacl, IntPtr sacl, out IntPtr descriptor);
    [DllImport("advapi32.dll")]
    static extern uint GetSecurityDescriptorLength(IntPtr descriptor);
    [DllImport("kernel32.dll")]
    static extern IntPtr LocalFree(IntPtr memory);

    static void CheckLabAcl(Microsoft.Win32.SafeHandles.SafeFileHandle handle, bool root,
        System.Security.Principal.SecurityIdentifier lab, System.Security.Principal.SecurityIdentifier system)
    {
        // SE_FILE_OBJECT=1, OWNER_SECURITY_INFORMATION|DACL_SECURITY_INFORMATION=5.
        // No SACL access, no SeSecurityPrivilege and no pathname reopen.
        IntPtr owner, dacl, descriptor;
        uint result = GetSecurityInfo(handle, 1, 5, out owner, IntPtr.Zero, out dacl, IntPtr.Zero, out descriptor);
        System.Security.AccessControl.RawSecurityDescriptor raw;
        try {
            if (result != 0 || descriptor == IntPtr.Zero)
                throw new IOException("MAX3_LAB_STORAGE_DACL_UNAVAILABLE");
            uint length = GetSecurityDescriptorLength(descriptor);
            if (length < 20 || length > 1024 * 1024)
                throw new IOException("MAX3_LAB_STORAGE_DACL_INVALID_SIZE");
            var bytes = new byte[(int)length];
            Marshal.Copy(descriptor, bytes, 0, bytes.Length);
            raw = new System.Security.AccessControl.RawSecurityDescriptor(bytes, 0);
        } finally { if (descriptor != IntPtr.Zero) LocalFree(descriptor); }
        // Reject null ACL, unsupported callbacks/object ACEs, broad principals
        // and a different owner. All fields refer to the same opened object.
        if (raw.Owner == null || !raw.Owner.Equals(lab))
            throw new IOException("MAX3_LAB_STORAGE_OWNER_MISMATCH");
        var flags = raw.ControlFlags;
        if ((flags & System.Security.AccessControl.ControlFlags.DiscretionaryAclPresent) == 0 ||
            raw.DiscretionaryAcl == null ||
            (root && (flags & System.Security.AccessControl.ControlFlags.DiscretionaryAclProtected) == 0))
            throw new IOException("MAX3_LAB_STORAGE_DACL_UNPROTECTED");
        bool labFullControl = false;
        int fullControl = (int)System.Security.AccessControl.FileSystemRights.FullControl;
        foreach (System.Security.AccessControl.GenericAce entry in raw.DiscretionaryAcl) {
            var ace = entry as System.Security.AccessControl.CommonAce;
            if (ace == null || ace.IsCallback ||
                ace.AceType != System.Security.AccessControl.AceType.AccessAllowed ||
                (!ace.SecurityIdentifier.Equals(lab) && !ace.SecurityIdentifier.Equals(system)))
                throw new IOException("MAX3_LAB_STORAGE_DACL_UNEXPECTED_ACE");
            if (ace.SecurityIdentifier.Equals(lab) &&
                (ace.AceFlags & System.Security.AccessControl.AceFlags.InheritOnly) == 0 &&
                (ace.AccessMask & fullControl) == fullControl)
                labFullControl = true;
        }
        if (!labFullControl) throw new IOException("MAX3_LAB_STORAGE_ACCOUNT_ACCESS_INCOMPLETE");
    }

    [StructLayout(LayoutKind.Sequential)]
    struct LabFileInformation
    {
        public uint FileAttributes;
        public System.Runtime.InteropServices.ComTypes.FILETIME CreationTime;
        public System.Runtime.InteropServices.ComTypes.FILETIME LastAccessTime;
        public System.Runtime.InteropServices.ComTypes.FILETIME LastWriteTime;
        public uint VolumeSerialNumber, FileSizeHigh, FileSizeLow, NumberOfLinks, FileIndexHigh, FileIndexLow;
    }

    [DllImport("kernel32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    static extern bool GetFileInformationByHandle(Microsoft.Win32.SafeHandles.SafeFileHandle handle, out LabFileInformation information);

    // Hold each existing parent directory without delete sharing, root to
    // leaf, then open the final image itself without following a reparse
    // point or allowing write/delete sharing. Hash that exact file handle.
    // This closes ordinary rename/substitution of the selected image while
    // CreateProcess is called; it is not an Authenticode or account grant.
    // Do not infer sandbox security for DLLs, scripts, or other child paths.
    internal sealed class LabImageLease : IDisposable
    {
        const uint FILE_SHARE_READ = 1, FILE_SHARE_WRITE = 2, OPEN_EXISTING = 3;
        const uint GENERIC_READ = 0x80000000, FILE_LIST_DIRECTORY = 1, FILE_FLAG_BACKUP_SEMANTICS = 0x02000000,
            FILE_FLAG_OPEN_REPARSE_POINT = 0x00200000;

        readonly List<Microsoft.Win32.SafeHandles.SafeFileHandle> directories =
            new List<Microsoft.Win32.SafeHandles.SafeFileHandle>();
        FileStream imageStream;

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        static extern Microsoft.Win32.SafeHandles.SafeFileHandle CreateFile(
            string name, uint access, uint share, IntPtr security, uint creation, uint flags, IntPtr template);

        internal static Microsoft.Win32.SafeHandles.SafeFileHandle OpenStorageEntry(string path)
        {
            // GENERIC_READ includes READ_CONTROL, FILE_READ_ATTRIBUTES and
            // read/list access. Do not follow reparse points or share delete.
            var handle = CreateFile(path, GENERIC_READ, FILE_SHARE_READ,
                IntPtr.Zero, OPEN_EXISTING, FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT, IntPtr.Zero);
            if (handle == null || handle.IsInvalid) {
                int error = Marshal.GetLastWin32Error();
                if (handle != null) handle.Dispose();
                if (error == 5) throw new UnauthorizedAccessException("MAX3_LAB_STORAGE_HANDLE_DENIED");
                throw new IOException("MAX3_LAB_STORAGE_HANDLE_UNAVAILABLE");
            }
            return handle;
        }

        static LabFileInformation Information(Microsoft.Win32.SafeHandles.SafeFileHandle handle)
        {
            LabFileInformation info;
            if (handle == null || handle.IsInvalid || !GetFileInformationByHandle(handle, out info))
                throw new IOException("MAX3_LAB_IMAGE_HANDLE_UNAVAILABLE");
            return info;
        }

        static bool HasAttribute(LabFileInformation info, FileAttributes attribute)
        {
            return (info.FileAttributes & (uint)attribute) != 0;
        }

        // Shared by the image and the working-directory lease. Open every
        // directory root-to-leaf, refuse reparse handles, omit delete share.
        internal static void PinDirectoryChain(string path,
            List<Microsoft.Win32.SafeHandles.SafeFileHandle> handles, string errorPrefix)
        {
            var ancestry = new Stack<string>();
            for (DirectoryInfo d = new DirectoryInfo(path); d != null; d = d.Parent) {
                if (ancestry.Count >= 64) throw new IOException(errorPrefix + "_ANCESTRY_LIMIT");
                ancestry.Push(d.FullName);
            }
            while (ancestry.Count != 0) {
                var handle = CreateFile(ancestry.Pop(), FILE_LIST_DIRECTORY, FILE_SHARE_READ | FILE_SHARE_WRITE,
                    IntPtr.Zero, OPEN_EXISTING, FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT, IntPtr.Zero);
                handles.Add(handle);
                LabFileInformation info;
                if (handle == null || handle.IsInvalid || !GetFileInformationByHandle(handle, out info))
                    throw new IOException(errorPrefix + "_HANDLE_UNAVAILABLE");
                if (!HasAttribute(info, FileAttributes.Directory) || HasAttribute(info, FileAttributes.ReparsePoint))
                    throw new IOException(errorPrefix + "_ANCESTRY_INVALID");
            }
        }

        internal LabImageLease(string image, string expectedSha256, bool requireSingleLink)
        {
            if (Environment.OSVersion.Platform != PlatformID.Win32NT)
                throw new InvalidOperationException("MAX3_LAB_IMAGE_WINDOWS_ONLY");
            if (String.IsNullOrEmpty(expectedSha256) || expectedSha256.Length != 64 ||
                expectedSha256.Any(c => !((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f'))))
                throw new ArgumentException("MAX3_LAB_IMAGE_SHA_REQUIRED");
            // Caller supplies the canonical drive-local absolute image.
            // Reject namespace paths and alternate data streams independently.
            if (String.IsNullOrEmpty(image) || image.Length < 4 || image[1] != ':' ||
                image[2] != Path.DirectorySeparatorChar || image.IndexOf(':', 2) >= 0 ||
                !String.Equals(image, Path.GetFullPath(image), StringComparison.OrdinalIgnoreCase))
                throw new IOException("MAX3_LAB_CHILD_IMAGE_OUT_OF_SCOPE");

            try {
                PinDirectoryChain(Path.GetDirectoryName(image), directories, "MAX3_LAB_IMAGE");
                var file = CreateFile(image, GENERIC_READ, FILE_SHARE_READ, IntPtr.Zero, OPEN_EXISTING,
                    FILE_FLAG_OPEN_REPARSE_POINT, IntPtr.Zero);
                try {
                    var info = Information(file);
                    if (HasAttribute(info, FileAttributes.Directory) || HasAttribute(info, FileAttributes.ReparsePoint) ||
                        (requireSingleLink && info.NumberOfLinks != 1))
                        throw new IOException("MAX3_LAB_IMAGE_FILE_ALIAS");
                    // Bound the digest work; this primitive is for the small
                    // native launcher/engine image, never arbitrary giant data.
                    ulong length = ((ulong)info.FileSizeHigh << 32) | info.FileSizeLow;
                    if (length == 0 || length > 128UL * 1024UL * 1024UL)
                        throw new IOException("MAX3_LAB_IMAGE_SIZE_INVALID");
                    imageStream = new FileStream(file, FileAccess.Read);
                    file = null; // ownership transferred to the stream
                    using (var digest = SHA256.Create()) {
                        string actual = BitConverter.ToString(digest.ComputeHash(imageStream)).Replace("-", "").ToLowerInvariant();
                        if (!String.Equals(actual, expectedSha256, StringComparison.Ordinal))
                            throw new IOException("MAX3_LAB_IMAGE_SHA_MISMATCH");
                    }
                } finally { if (file != null) file.Dispose(); }
            } catch {
                Dispose();
                throw;
            }
        }

        public void Dispose()
        {
            try {
                if (imageStream != null) { imageStream.Dispose(); imageStream = null; }
            } finally {
                for (int i = directories.Count - 1; i >= 0; i--)
                    if (directories[i] != null) directories[i].Dispose();
                directories.Clear();
            }
        }
    }

    // Launch-scoped rename protection for environment and working-directory
    // paths, including when powershell.exe lives outside the lab tree.
    // Shares ordinary reads/writes; this is not a filesystem sandbox or a
    // lifetime guarantee after launch, and does not pin arbitrary descendants.
    internal sealed class LabWorkingDirectoryLease : IDisposable
    {
        readonly List<Microsoft.Win32.SafeHandles.SafeFileHandle> handles =
            new List<Microsoft.Win32.SafeHandles.SafeFileHandle>();
        internal LabWorkingDirectoryLease(CompanionExecutionContext context)
        {
            if (context == null || !context.IsLaboratory || Environment.OSVersion.Platform != PlatformID.Win32NT)
                throw new InvalidOperationException("MAX3_LAB_DIRECTORY_WINDOWS_ONLY");
            string root = context.DataDirectory;
            string profile = Path.Combine(root, "profile");
            try {
                foreach (string path in new[] { Path.Combine(root,"tmp"),
                    Path.Combine(profile,"Roaming"), Path.Combine(profile,"Local") })
                    LabImageLease.PinDirectoryChain(path, handles, "MAX3_LAB_DIRECTORY");
            } catch { Dispose(); throw; }
        }
        public void Dispose()
        {
            for (int i = handles.Count - 1; i >= 0; i--)
                if (handles[i] != null) handles[i].Dispose();
            handles.Clear();
        }
    }

    public static bool IsLaboratoryRequested(string[] args)
    {
        return String.Equals(Environment.GetEnvironmentVariable("MEL_LAB_MODE"), "1", StringComparison.Ordinal) ||
            (args != null && Array.Exists(args, a =>
            String.Equals(a, "--lab", StringComparison.OrdinalIgnoreCase) ||
            String.Equals(a, "--max3-lab", StringComparison.OrdinalIgnoreCase)));
    }

    public static CompanionExecutionContext FromArguments(string[] args, string localAppData)
    {
        return new CompanionExecutionContext(IsLaboratoryRequested(args), localAppData);
    }

    public bool IsConfigurationAllowed(string server, string computerId)
    {
        if (!IsLaboratory) return true;
        if (!String.Equals(server, RequiredServer, StringComparison.Ordinal) ||
            String.IsNullOrEmpty(computerId) ||
            !computerId.StartsWith(RequiredComputerIdPrefix, StringComparison.Ordinal) ||
            computerId.Length <= RequiredComputerIdPrefix.Length || computerId.Length > 80) return false;
        return computerId.All(c => (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '-');
    }
}

// Native lifetime boundary for isolated lab children. It deliberately has no
// startup/CLI caller: qualification of the signed engine, separate account,
// pairing and race-free storage is still required before wiring a real launch.
// A Windows job controls descendants and lifetime, not their filesystem ACLs,
// token, UI session or network access.
internal sealed class CompanionLabChildJob : IDisposable
{
    const uint CREATE_SUSPENDED = 0x00000004, CREATE_UNICODE_ENVIRONMENT = 0x00000400, CREATE_NO_WINDOW = 0x08000000;
    const uint JOB_OBJECT_LIMIT_ACTIVE_PROCESS = 0x00000008, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x00002000;
    const uint WAIT_OBJECT_0 = 0, WAIT_TIMEOUT = 258;
    readonly CompanionExecutionContext context;
    readonly string labSid, productionSid;
    readonly Microsoft.Win32.SafeHandles.SafeFileHandle job;
    readonly Mutex supervisorLease;
    readonly CompanionExecutionContext.LabWorkingDirectoryLease directoryLease;
    CompanionExecutionContext.LabImageLease engineLease, authModuleLease, httpModuleLease, bootstrapLease;
    Child engineChild;
    bool engineValidationOnly;
    readonly object gate = new object();
    bool stopConfirmed;

    // JOBOBJECT_BASIC_ACCOUNTING_INFORMATION (JobObjectBasicAccountingInformation = 1).
    [StructLayout(LayoutKind.Sequential)]
    struct BasicAccounting {
        public long TotalUserTime, TotalKernelTime, ThisPeriodTotalUserTime, ThisPeriodTotalKernelTime;
        public uint TotalPageFaultCount, TotalProcesses, ActiveProcesses, TotalTerminatedProcesses;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct BasicLimits {
        public long PerProcessUserTimeLimit, PerJobUserTimeLimit;
        public uint LimitFlags;
        public UIntPtr MinimumWorkingSetSize, MaximumWorkingSetSize;
        public uint ActiveProcessLimit;
        public UIntPtr Affinity;
        public uint PriorityClass, SchedulingClass;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct IoCounters {
        public ulong ReadOperationCount, WriteOperationCount, OtherOperationCount,
            ReadTransferCount, WriteTransferCount, OtherTransferCount;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct ExtendedLimits {
        public BasicLimits BasicLimitInformation;
        public IoCounters IoInfo;
        public UIntPtr ProcessMemoryLimit, JobMemoryLimit, PeakProcessMemoryUsed, PeakJobMemoryUsed;
    }
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct StartupInfo {
        public uint cb;
        public string lpReserved, lpDesktop, lpTitle;
        public uint dwX, dwY, dwXSize, dwYSize, dwXCountChars, dwYCountChars, dwFillAttribute, dwFlags;
        public ushort wShowWindow, cbReserved2;
        public IntPtr lpReserved2, hStdInput, hStdOutput, hStdError;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct ProcessInfo {
        public IntPtr Process, Thread;
        public uint ProcessId, ThreadId;
    }

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern Microsoft.Win32.SafeHandles.SafeFileHandle CreateJobObject(IntPtr attributes, string name);
    [DllImport("kernel32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    static extern bool SetInformationJobObject(Microsoft.Win32.SafeHandles.SafeFileHandle job, int informationClass, ref ExtendedLimits limits, uint length);
    [DllImport("kernel32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    static extern bool TerminateJobObject(Microsoft.Win32.SafeHandles.SafeFileHandle job, uint exitCode);
    [DllImport("kernel32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    static extern bool QueryInformationJobObject(Microsoft.Win32.SafeHandles.SafeFileHandle job, int informationClass,
        out BasicAccounting accounting, uint length, out uint returnLength);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    static extern bool CreateProcess(string application, StringBuilder commandLine, IntPtr processAttributes,
        IntPtr threadAttributes, [MarshalAs(UnmanagedType.Bool)] bool inheritHandles, uint flags,
        IntPtr environment, string currentDirectory, ref StartupInfo startup, out ProcessInfo process);
    [DllImport("kernel32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    static extern bool AssignProcessToJobObject(Microsoft.Win32.SafeHandles.SafeFileHandle job,
        Microsoft.Win32.SafeHandles.SafeFileHandle process);
    [DllImport("kernel32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    static extern bool IsProcessInJob(IntPtr process, Microsoft.Win32.SafeHandles.SafeFileHandle job,
        [MarshalAs(UnmanagedType.Bool)] out bool result);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern uint ResumeThread(Microsoft.Win32.SafeHandles.SafeFileHandle thread);
    [DllImport("kernel32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    static extern bool TerminateProcess(Microsoft.Win32.SafeHandles.SafeFileHandle process, uint code);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern uint WaitForSingleObject(Microsoft.Win32.SafeHandles.SafeFileHandle handle, uint timeout);
    [DllImport("kernel32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    static extern bool GetExitCodeProcess(Microsoft.Win32.SafeHandles.SafeFileHandle process, out uint exitCode);

    static Exception NativeFailure(string code) {
        // Do not surface the command line, credentials or local path.
        return new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error(), code);
    }

    [DllImport("advapi32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    static extern bool GetTokenInformation(IntPtr token, int informationClass, out int information, uint length, out uint returnedLength);

    [DllImport("advapi32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    static extern bool OpenProcessToken(Microsoft.Win32.SafeHandles.SafeFileHandle process, uint desiredAccess,
        out Microsoft.Win32.SafeHandles.SafeFileHandle token);

    static void AssertTokenIdentity(System.Security.Principal.WindowsIdentity identity, System.Security.Principal.SecurityIdentifier lab)
    {
        if (identity.User == null || !identity.User.Equals(lab))
            throw new InvalidOperationException("MAX3_LAB_CHILD_ACCOUNT_MISMATCH");
        var principal = new System.Security.Principal.WindowsPrincipal(identity);
        var admin = new System.Security.Principal.SecurityIdentifier(System.Security.Principal.WellKnownSidType.BuiltinAdministratorsSid, null);
        int elevationType;
        uint returned;
        // TOKEN_INFORMATION_CLASS.TokenElevationType = 18.
        // Only TokenElevationTypeDefault (1) is admissible.
        if (!GetTokenInformation(identity.Token, 18, out elevationType, sizeof(int), out returned) || returned != sizeof(int))
            throw NativeFailure("MAX3_LAB_CHILD_TOKEN_INSPECTION_FAILED");
        if (elevationType != 1 || principal.IsInRole(System.Security.Principal.WindowsBuiltInRole.Administrator) || identity.Groups == null)
            throw new InvalidOperationException("MAX3_LAB_CHILD_PRIVILEGED_TOKEN");
        foreach (var group in identity.Groups)
            if (admin.Equals(group)) throw new InvalidOperationException("MAX3_LAB_CHILD_PRIVILEGED_TOKEN");
    }

    static void AssertSuspendedChildIdentity(Microsoft.Win32.SafeHandles.SafeFileHandle process, string approvedLabSid)
    {
        const uint TOKEN_QUERY = 0x0008, TOKEN_DUPLICATE = 0x0002;
        Microsoft.Win32.SafeHandles.SafeFileHandle token;
        if (!OpenProcessToken(process, TOKEN_QUERY | TOKEN_DUPLICATE, out token) || token == null || token.IsInvalid) {
            var error = NativeFailure("MAX3_LAB_CHILD_TOKEN_INSPECTION_FAILED");
            if (token != null) token.Dispose();
            throw error;
        }
        using (token)
        using (var identity = new System.Security.Principal.WindowsIdentity(token.DangerousGetHandle()))
            AssertTokenIdentity(identity, new System.Security.Principal.SecurityIdentifier(approvedLabSid));
    }

    // CreateProcess uses the primary process token, not an impersonated
    // thread token. A thread-SID check alone must never authorize this launch.
    // Reject split/elevated tokens, including UAC-filtered administrators.
    internal static void AssertLaunchIdentity(string approvedLabSid, string productionSid)
    {
        if (Environment.OSVersion.Platform != PlatformID.Win32NT)
            throw new InvalidOperationException("MAX3_LAB_CHILD_WINDOWS_ONLY");
        using (var impersonated = System.Security.Principal.WindowsIdentity.GetCurrent(true)) {
            if (impersonated != null)
                throw new InvalidOperationException("MAX3_LAB_CHILD_IMPERSONATION_REFUSED");
        }
        var lab = new System.Security.Principal.SecurityIdentifier(approvedLabSid);
        var production = new System.Security.Principal.SecurityIdentifier(productionSid);
        if (!lab.IsAccountSid() || !production.IsAccountSid() || lab.Equals(production))
            throw new InvalidOperationException("MAX3_LAB_CHILD_IDENTITIES_NOT_DISTINCT");
        using (var identity = System.Security.Principal.WindowsIdentity.GetCurrent())
            AssertTokenIdentity(identity, lab);
    }

    internal CompanionLabChildJob(CompanionExecutionContext context, string approvedLabSid, string productionSid)
    {
        if (context == null || !context.IsLaboratory || Environment.OSVersion.Platform != PlatformID.Win32NT)
            throw new InvalidOperationException("MAX3_LAB_CHILD_WINDOWS_ONLY");
        AssertLaunchIdentity(approvedLabSid, productionSid);
        context.InspectIsolatedStorage(approvedLabSid, productionSid);
        // Use the existence of a dedicated named kernel object, not thread
        // ownership or recursive WaitOne, as the supervisor lifetime lease.
        // Another session/account must fail closed even if access is denied.
        bool created;
        var lease = new Mutex(false, context.DesktopMutexName + ".Supervisor", out created);
        if (!created) {
            lease.Dispose();
            throw new InvalidOperationException("MAX3_LAB_SUPERVISOR_ALREADY_ACTIVE");
        }
        try {
        // Pin the private working/profile/temp directory ancestry for the
        // entire supervisor lifetime, including intervals between children.
        // Recheck the storage while the pinned directory handles are held.
        var lifetime = new CompanionExecutionContext.LabWorkingDirectoryLease(context);
        try {
        context.InspectIsolatedStorageForAdmission(approvedLabSid, productionSid);
        // No named job, no inheritable handle and no breakaway flags.
        var handle = CreateJobObject(IntPtr.Zero, null);
        if (handle == null || handle.IsInvalid) {
            var error = NativeFailure("MAX3_LAB_CHILD_JOB_CREATE_FAILED");
            if (handle != null) handle.Dispose();
            throw error;
        }
        try {
            var limits = new ExtendedLimits();
            limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_ACTIVE_PROCESS | JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            limits.BasicLimitInformation.ActiveProcessLimit = 16;
            if (!SetInformationJobObject(handle, 9, ref limits, (uint)Marshal.SizeOf(typeof(ExtendedLimits))))
                throw NativeFailure("MAX3_LAB_CHILD_JOB_LIMIT_FAILED");
        } catch { handle.Dispose(); throw; }
        this.context = context;
        this.labSid = approvedLabSid;
        this.productionSid = productionSid;
        this.job = handle;
        this.supervisorLease = lease;
        this.directoryLease = lifetime;
        } catch { lifetime.Dispose(); throw; }
        } catch { lease.Dispose(); throw; }
    }

    internal static SortedDictionary<string,string> BuildEnvironment(CompanionExecutionContext context)
    {
        if (context == null || !context.IsLaboratory)
            throw new InvalidOperationException("MAX3_LAB_CHILD_CONTEXT_REQUIRED");
        string profile = Path.Combine(context.DataDirectory, "profile");
        string roaming = Path.Combine(profile, "Roaming");
        string local = Path.Combine(profile, "Local");
        string temp = Path.Combine(context.DataDirectory, "tmp");
        if (!Directory.Exists(profile) || !Directory.Exists(roaming) || !Directory.Exists(local) || !Directory.Exists(temp))
            throw new IOException("MAX3_LAB_CHILD_DIRECTORIES_REQUIRED");
        string system = Environment.SystemDirectory, windows = Path.GetDirectoryName(system);
        if (String.IsNullOrEmpty(windows) || !Path.IsPathRooted(system))
            throw new IOException("MAX3_LAB_CHILD_SYSTEM_PATH_INVALID");
        // Construct a fresh allowlist; never copy the parent's environment.
        // System/profile paths are distinct from any inherited secrets, Git
        // credential configuration, proxy, plugin or production pipe variables.
        var env = new SortedDictionary<string,string>(StringComparer.OrdinalIgnoreCase);
        env["SystemRoot"] = windows; env["WINDIR"] = windows;
        env["ComSpec"] = Path.Combine(system, "cmd.exe");
        env["PATH"] = system;
        // Windows PowerShell 5.1 needs PATHEXT even for an absolute git.exe
        // path to return stdout and LASTEXITCODE. Never inherit script extensions.
        env["PATHEXT"] = ".EXE";
        env["USERPROFILE"] = profile; env["HOME"] = profile; env["APPDATA"] = roaming;
        // Legacy consumers of LOCALAPPDATA must not resolve the parent
        // profile or its ordinary MEL directory. This is environment
        // confinement, not a restriction on Windows known-folder APIs.
        env["LOCALAPPDATA"] = local;
        env["TEMP"] = temp; env["TMP"] = temp;
        env["GIT_CONFIG_NOSYSTEM"] = "1";
        env["GIT_CONFIG_GLOBAL"] = Path.Combine(profile, ".gitconfig");
        env["GIT_TERMINAL_PROMPT"] = "0";
        env["GCM_INTERACTIVE"] = "Never";
        env["MEL_LAB_MODE"] = "1"; env["MEL_COMPANION_HEADLESS"] = "1"; env["MEL_COMPANION_NO_TRAY"] = "1";
        using (var self = Process.GetCurrentProcess())
            env["MEL_COMPANION_PARENT_PID"] = self.Id.ToString(System.Globalization.CultureInfo.InvariantCulture);
        return env;
    }

    // Windows argv escaping: double backslashes preceding a quote or the
    // closing quote. No use of shell execution or command-search PATH.
    static string QuoteArg(string value)
    {
        if (value == null || value.IndexOf('\0') >= 0) throw new ArgumentException("MAX3_LAB_CHILD_ARG_INVALID");
        var result = new StringBuilder("\"");
        int slashes = 0;
        foreach (char c in value) {
            if (c == '\\') { slashes++; continue; }
            if (c == '"') result.Append('\\', slashes * 2 + 1);
            else result.Append('\\', slashes);
            slashes = 0;
            result.Append(c);
        }
        result.Append('\\', slashes * 2).Append('"');
        return result.ToString();
    }

    // Dedicated engine entry, separate from the generic fixture entry.
    // The expected hashes must be obtained from independent provenance.
    // Keep the exact script and its ancestors pinned for the entire job,
    // not just until powershell.exe has been resumed. No policy override.
    internal Child StartPowerShellEngine(string expectedPowerShellSha256, string expectedEngineSha256,
        string expectedAuthModuleSha256, string expectedHttpModuleSha256, string expectedBootstrapSha256, bool validateOnly = false)
    {
        lock (gate) {
            if (job.IsClosed || job.IsInvalid) throw new ObjectDisposedException("CompanionLabChildJob");
            if (engineLease != null) throw new InvalidOperationException("MAX3_LAB_ENGINE_ALREADY_STARTED");
            AssertLaunchIdentity(labSid, productionSid);
            var lease = new CompanionExecutionContext.LabImageLease(context.EnginePath, expectedEngineSha256, true);
            CompanionExecutionContext.LabImageLease auth = null, http = null, bootstrap = null;
            try {
                // Both independently pinned transport inputs must be immutable
                // for the entire job, before any PowerShell starts. Never
                // search PATH, load a module from the production profile or
                // use an independently unapproved digest.
                auth = new CompanionExecutionContext.LabImageLease(
                    Path.Combine(context.DataDirectory, "max3-lab-command-auth.ps1"), expectedAuthModuleSha256, true);
                http = new CompanionExecutionContext.LabImageLease(
                    Path.Combine(context.DataDirectory, "max3-lab-command-http.ps1"), expectedHttpModuleSha256, true);
                // Separate immutable bootstrap, not the mutable local owner consent
                // configuration. The digest is public; no secret in argv/env.
                bootstrap = new CompanionExecutionContext.LabImageLease(
                    Path.Combine(context.DataDirectory, "lab-command-bootstrap-v1.json"), expectedBootstrapSha256, true);
                string powershell = Path.Combine(Environment.SystemDirectory, @"WindowsPowerShell\v1.0\powershell.exe");
                var arguments = validateOnly
                    ? new[] { "-NoLogo", "-NoProfile", "-NonInteractive", "-File", context.EnginePath, "-Max3Lab",
                        "-LabValidateOnly", "-LabBootstrapSha256", expectedBootstrapSha256,
                        "-LabAuthModuleSha256", expectedAuthModuleSha256, "-LabHttpModuleSha256", expectedHttpModuleSha256,
                        "-LabProductionSid", productionSid }
                    : new[] { "-NoLogo", "-NoProfile", "-NonInteractive", "-File", context.EnginePath,
                        "-Max3Lab", "-Run", "-LabRunOnce", "-LabBootstrapSha256", expectedBootstrapSha256,
                        "-LabAuthModuleSha256", expectedAuthModuleSha256, "-LabHttpModuleSha256", expectedHttpModuleSha256,
                        "-LabProductionSid", productionSid };
                var child = StartCore(powershell, arguments, expectedPowerShellSha256, true);
                engineValidationOnly = validateOnly;
                engineLease = lease;
                authModuleLease = auth;
                httpModuleLease = http;
                bootstrapLease = bootstrap;
                engineChild = child;
                return child;
            } catch {
                try { if (bootstrap != null) bootstrap.Dispose(); }
                finally {
                    try { if (http != null) http.Dispose(); }
                    finally {
                        try { if (auth != null) auth.Dispose(); }
                        finally { lease.Dispose(); }
                    }
                }
                throw;
            }
        }
    }

    internal Child Start(string executable, string[] arguments, string expectedImageSha256)
    {
        // The generic fixture launch cannot use the system PowerShell.
        return StartCore(executable, arguments, expectedImageSha256, false);
    }

    private Child StartCore(string executable, string[] arguments, string expectedImageSha256, bool dedicatedPowerShell)
    {
        lock (gate) {
            if (job.IsClosed || job.IsInvalid) throw new ObjectDisposedException("CompanionLabChildJob");
            // Storage inspection remains point-in-time. A separate image
            // lease pins and hashes the executable during suspended creation.
            // Real launch still requires independently approved provenance.
            AssertLaunchIdentity(labSid, productionSid);
            using (var workingLease = new CompanionExecutionContext.LabWorkingDirectoryLease(context)) {
            context.InspectIsolatedStorage(labSid, productionSid);
            string image = Path.GetFullPath(executable);
            string root = context.DataDirectory.TrimEnd(Path.DirectorySeparatorChar) + Path.DirectorySeparatorChar;
            string powershell = Path.Combine(Environment.SystemDirectory, @"WindowsPowerShell\v1.0\powershell.exe");
            bool isSystemPowerShell = String.Equals(image, powershell, StringComparison.OrdinalIgnoreCase);
            if (isSystemPowerShell && !dedicatedPowerShell)
                throw new IOException("MAX3_LAB_POWERSHELL_DEDICATED_ENTRY_REQUIRED");
            if (!String.Equals(executable, image, StringComparison.OrdinalIgnoreCase) ||
                (dedicatedPowerShell ? !isSystemPowerShell : !image.StartsWith(root, StringComparison.OrdinalIgnoreCase)) ||
                !File.Exists(image) || !String.Equals(Path.GetExtension(image), ".exe", StringComparison.OrdinalIgnoreCase))
                throw new IOException("MAX3_LAB_CHILD_IMAGE_OUT_OF_SCOPE");
            using (var imageLease = new CompanionExecutionContext.LabImageLease(
                image, expectedImageSha256, image.StartsWith(root, StringComparison.OrdinalIgnoreCase))) {
            var command = new StringBuilder(QuoteArg(image));
            foreach (string value in arguments ?? new string[0]) command.Append(' ').Append(QuoteArg(value));
            if (command.Length >= 32767) throw new ArgumentException("MAX3_LAB_CHILD_COMMAND_TOO_LONG");
            var env = BuildEnvironment(context);
            string block = String.Join("\0", env.Select(pair => pair.Key + "=" + pair.Value).ToArray()) + "\0\0";
            IntPtr buffer = Marshal.StringToHGlobalUni(block);
            ProcessInfo launched;
            try {
                var startup = new StartupInfo();
                startup.cb = (uint)Marshal.SizeOf(typeof(StartupInfo));
                // Only resume after job membership is confirmed; no child
                // code can run in the assignment race or with inherited handles.
                AssertLaunchIdentity(labSid, productionSid);
                if (!CreateProcess(image, command, IntPtr.Zero, IntPtr.Zero, false,
                    CREATE_SUSPENDED | CREATE_UNICODE_ENVIRONMENT | CREATE_NO_WINDOW,
                    buffer, context.DataDirectory, ref startup, out launched))
                    throw NativeFailure("MAX3_LAB_CHILD_CREATE_FAILED");
            } finally { Marshal.FreeHGlobal(buffer); }
            var process = new Microsoft.Win32.SafeHandles.SafeFileHandle(launched.Process, true);
            using (var thread = new Microsoft.Win32.SafeHandles.SafeFileHandle(launched.Thread, true)) {
                bool started = false;
                try {
                    int childId = checked((int)launched.ProcessId);
                    // Verify the actual new process primary token before any
                    // user code or descendants can run. The existing failure
                    // path terminates the suspended process on refusal.
                    AssertSuspendedChildIdentity(process, labSid);
                    bool belongs;
                    if (!AssignProcessToJobObject(job, process) ||
                        !IsProcessInJob(process.DangerousGetHandle(), job, out belongs) || !belongs)
                        throw NativeFailure("MAX3_LAB_CHILD_ASSIGN_FAILED");
                    if (ResumeThread(thread) != 1) throw NativeFailure("MAX3_LAB_CHILD_RESUME_FAILED");
                    started = true;
                    return new Child(process, childId);
                } finally {
                    if (!started) {
                        // A failed assignment has not resumed. Terminate before
                        // releasing the only process handle; do not retry outside the job.
                        TerminateProcess(process, 2);
                        if (WaitForSingleObject(process, 5000) != WAIT_OBJECT_0) {
                            process.Dispose();
                            job.Dispose();
                            throw NativeFailure("MAX3_LAB_CHILD_TERMINATION_UNCONFIRMED");
                        }
                        process.Dispose();
                    }
                }
            }
            } // keep image and ancestor handles through assignment and resume
            } // keep environment directory handles through assignment and resume
        }
    }

    // The transport admission must use the exact retained engine handle,
    // never a PID, environment variable or an arbitrary member of the job.
    // This is a necessary native liveness check, not owner authorization.
    // No new child, listener, or mission is started by this method.
    internal string AssertAdmissionPeer(string workerSid)
    {
        AssertLaunchIdentity(labSid, productionSid);
        var worker = new System.Security.Principal.SecurityIdentifier(workerSid);
        if (!worker.IsAccountSid() || worker.Equals(new System.Security.Principal.SecurityIdentifier(labSid)) ||
            worker.Equals(new System.Security.Principal.SecurityIdentifier(productionSid)))
            throw new InvalidOperationException("MAX3_NATIVE_ADMISSION_PEER_NOT_DISTINCT");
        return labSid;
    }

    internal bool IsExactEngineAdmissionLive()
    {
        lock (gate) {
            if (job.IsClosed || job.IsInvalid || stopConfirmed || engineValidationOnly ||
                engineLease == null || authModuleLease == null || httpModuleLease == null || bootstrapLease == null || engineChild == null) return false;
            try {
                AssertLaunchIdentity(labSid, productionSid);
                return engineChild.IsLiveMember(job, labSid);
            } catch { return false; }
        }
    }

    internal bool Contains(Process process)
    {
        lock (gate) {
            if (job.IsClosed || job.IsInvalid || process == null) return false;
            bool belongs;
            return IsProcessInJob(process.Handle, job, out belongs) && belongs;
        }
    }
    // Explicit, bounded stop receipt for this native job only. Closing the
    // handle is still the fail-safe, but is not itself proof of termination.
    // The gate excludes new starts until the handle is irrevocably closed.
    internal void StopAndConfirm()
    {
        lock (gate) {
            if (stopConfirmed) return;
            if (job.IsClosed || job.IsInvalid)
                throw new InvalidOperationException("MAX3_LAB_CHILD_STOP_UNCONFIRMED");
            try {
                if (!TerminateJobObject(job, 2))
                    throw NativeFailure("MAX3_LAB_CHILD_STOP_UNCONFIRMED");
                var clock = Stopwatch.StartNew();
                uint size = (uint)Marshal.SizeOf(typeof(BasicAccounting));
                while (clock.ElapsedMilliseconds < 10000) {
                    BasicAccounting accounting;
                    uint returned;
                    if (!QueryInformationJobObject(job, 1, out accounting, size, out returned) || returned != size)
                        throw NativeFailure("MAX3_LAB_CHILD_STOP_UNCONFIRMED");
                    if (accounting.ActiveProcesses == 0) {
                        stopConfirmed = true;
                        return;
                    }
                    Thread.Sleep(25);
                }
                throw new InvalidOperationException("MAX3_LAB_CHILD_STOP_UNCONFIRMED");
            } finally { job.Dispose(); }
        }
    }

    public void Dispose()
    {
        lock (gate) {
            // Close the job before releasing exclusivity. An unconfirmed
            // stop is still not evidence of termination or permission to restart.
            try { job.Dispose(); }
            finally {
                try {
                    try { if (bootstrapLease != null) { bootstrapLease.Dispose(); bootstrapLease = null; } }
                    finally {
                        try { if (httpModuleLease != null) { httpModuleLease.Dispose(); httpModuleLease = null; } }
                        finally {
                            try { if (authModuleLease != null) { authModuleLease.Dispose(); authModuleLease = null; } }
                            finally { if (engineLease != null) { engineLease.Dispose(); engineLease = null; } }
                        }
                    }
                } finally {
                    try { directoryLease.Dispose(); }
                    finally { supervisorLease.Dispose(); }
                }
            }
        }
    }

    internal sealed class Child : IDisposable
    {
        readonly Microsoft.Win32.SafeHandles.SafeFileHandle process;
        internal readonly int Id;
        internal Child(Microsoft.Win32.SafeHandles.SafeFileHandle process, int id) { this.process = process; Id = id; }
        internal bool WaitForExit(uint timeout) {
            uint result = WaitForSingleObject(process, timeout);
            if (result == WAIT_OBJECT_0) return true;
            if (result == WAIT_TIMEOUT) return false;
            throw NativeFailure("MAX3_LAB_CHILD_WAIT_FAILED");
        }
        internal bool IsLiveMember(Microsoft.Win32.SafeHandles.SafeFileHandle job, string expectedSid) {
            // Keep the original process object alive during the membership
            // and token checks. Disposal or an exited process fails closed.
            bool retained = false;
            try {
                process.DangerousAddRef(ref retained);
                if (process.IsClosed || process.IsInvalid || job.IsClosed || job.IsInvalid ||
                    WaitForSingleObject(process, 0) != WAIT_TIMEOUT) return false;
                bool belongs;
                if (!IsProcessInJob(process.DangerousGetHandle(), job, out belongs) || !belongs) return false;
                AssertSuspendedChildIdentity(process, expectedSid);
                return !process.IsClosed && WaitForSingleObject(process, 0) == WAIT_TIMEOUT;
            } catch { return false; }
            finally { if (retained) process.DangerousRelease(); }
        }
        internal uint ExitCode() {
            if (!WaitForExit(0)) throw new InvalidOperationException("MAX3_LAB_CHILD_STILL_RUNNING");
            uint result;
            if (!GetExitCodeProcess(process, out result)) throw NativeFailure("MAX3_LAB_CHILD_EXIT_CODE_FAILED");
            return result;
        }
        public void Dispose() { process.Dispose(); }
    }
}

// One admitted engine, one protected pipe, one bounded lifetime. The caller
// retains the job and image leases until this supervisor is disposed. This
// component cannot issue a grant, load an engine or select a production path.
internal sealed class CompanionLabNativeSupervisor : IDisposable
{
    readonly CompanionLabChildJob job;
    readonly CompanionLabNativeAdmissionPipe pipe;
    readonly object gate = new object();
    readonly int lifetimeMs;
    Thread monitor;
    bool started, stopped, confirmed;
    volatile string stopFailure;
    internal bool StopConfirmed { get { lock (gate) return confirmed; } }
    internal bool DiagnosticStopped { get { lock (gate) return stopped || pipe.DiagnosticStopped; } }
    internal string DiagnosticFailure { get { return stopFailure ?? pipe.DiagnosticFailure; } }

    internal CompanionLabNativeSupervisor(CompanionLabChildJob admitted, string scope, string workerSid, int maximumLifetimeMs)
    {
        if (admitted == null) throw new ArgumentNullException("admitted");
        job = admitted;
        try {
            if (maximumLifetimeMs <= 0 || maximumLifetimeMs > 180000 || !job.IsExactEngineAdmissionLive())
                throw new InvalidOperationException("MAX3_LAB_SUPERVISOR_ADMISSION_REQUIRED");
            lifetimeMs = maximumLifetimeMs;
            pipe = new CompanionLabNativeAdmissionPipe(job, scope, workerSid);
        } catch { job.StopAndConfirm(); throw; }
    }

    internal void Start()
    {
        lock (gate) {
            if (started || stopped) throw new InvalidOperationException("MAX3_LAB_SUPERVISOR_ONE_SHOT");
            started = true;
            try {
                var elapsed = Stopwatch.StartNew();
                pipe.Start();
                var thread = new Thread(delegate() {
                    try {
                        while (elapsed.ElapsedMilliseconds < lifetimeMs && !DiagnosticStopped &&
                               job.IsExactEngineAdmissionLive()) Thread.Sleep(50);
                    } finally {
                        // Never let an unconfirmed background stop count as a
                        // receipt. The owner observes failure via StopAndConfirm.
                        try { StopAndConfirm(); } catch (Exception error) { stopFailure = error.GetType().Name; }
                    }
                }) { IsBackground = true, Name = "MAX3 lab engine lifetime" };
                thread.Start();
                monitor = thread;
            } catch { StopAndConfirm(); throw; }
        }
    }

    internal void StopAndConfirm()
    {
        lock (gate) {
            if (confirmed) return;
            if (stopped) throw new IOException("MAX3_LAB_SUPERVISOR_STOP_UNCONFIRMED");
            stopped = true;
            // Revoke job liveness first. Pipe shutdown must not delay the
            // termination of a running engine or any of its descendants.
            try { job.StopAndConfirm(); }
            finally { pipe.Dispose(); }
            confirmed = true;
        }
    }

    public void Dispose()
    {
        try { StopAndConfirm(); }
        finally {
            Thread running;
            lock (gate) running = monitor;
            if (running != null && !running.Join(5000))
                throw new IOException("MAX3_LAB_SUPERVISOR_MONITOR_UNCONFIRMED");
        }
    }
}

// Read-only challenge service for the separate worker. The key must already
// exist under the isolated supervisor account; this class never provisions
// credentials or starts a process, server or mission without explicit Start.
internal sealed class CompanionLabNativeAdmissionPipe : IDisposable
{
    readonly CompanionLabChildJob job;
    readonly byte[] scope;
    readonly string name, supervisorSid, workerSid;
    readonly CngKey key;
    readonly RSACng signer;
    readonly object gate = new object();
    System.IO.Pipes.NamedPipeServerStream pipe;
    Thread thread;
    volatile bool stopped;
    volatile string lastFailure = "NONE";
    internal string DiagnosticFailure { get { return lastFailure; } }
    internal bool DiagnosticStopped { get { return stopped; } }
    bool started, disposed;
    static readonly byte[] Domain = Encoding.ASCII.GetBytes("MEL-MAX3-NATIVE-ADMISSION-V1\0");
    static readonly byte[] ConfirmDomain = Encoding.ASCII.GetBytes("MEL-MAX3-NATIVE-ADMISSION-CONFIRM-V1\0");
    static readonly byte[] TelemetryDomain = Encoding.ASCII.GetBytes("MEL-MAX3-NATIVE-TELEMETRY-V1\0");
    [StructLayout(LayoutKind.Sequential)]
    struct NativeMemory { internal uint length,load; internal ulong totalPhys,availablePhys,totalPage,availablePage,totalVirtual,availableVirtual,availableExtended; }
    [StructLayout(LayoutKind.Sequential)]
    struct NativePower { internal byte acLine,batteryFlag,batteryLifePercent,systemStatus; internal uint batteryLifeTime,batteryFullLifeTime; }
    [DllImport("kernel32.dll",SetLastError=true)] static extern bool GlobalMemoryStatusEx(ref NativeMemory status);
    [DllImport("kernel32.dll",SetLastError=true)] static extern bool GetSystemTimes(out long idle,out long kernel,out long user);
    [DllImport("kernel32.dll",SetLastError=true)] static extern bool GetSystemPowerStatus(out NativePower status);
    // Exact 24-byte little-endian sample, independently measured by the
    // supervisor, not supplied by the worker or the engine's HMAC request.
    byte[] ReadTelemetry()
    {
        long i1,k1,u1,i2,k2,u2;
        if(!GetSystemTimes(out i1,out k1,out u1))throw new IOException("MAX3_NATIVE_TELEMETRY_UNAVAILABLE");
        Thread.Sleep(150);
        if(!GetSystemTimes(out i2,out k2,out u2))throw new IOException("MAX3_NATIVE_TELEMETRY_UNAVAILABLE");
        long total=(k2-k1)+(u2-u1), idle=i2-i1;
        if(total<=0||idle<0||idle>total||!job.IsExactEngineAdmissionLive())throw new IOException("MAX3_NATIVE_TELEMETRY_UNAVAILABLE");
        var memory=new NativeMemory{length=(uint)Marshal.SizeOf(typeof(NativeMemory))};
        NativePower power;
        if(!GlobalMemoryStatusEx(ref memory)||!GetSystemPowerStatus(out power)||power.acLine>1)
            throw new IOException("MAX3_NATIVE_TELEMETRY_UNAVAILABLE");
        var sample=new byte[24];
        Buffer.BlockCopy(BitConverter.GetBytes(DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()),0,sample,0,8);
        Buffer.BlockCopy(BitConverter.GetBytes((uint)Math.Ceiling(1000d*(total-idle)/total)),0,sample,8,4);
        Buffer.BlockCopy(BitConverter.GetBytes(memory.availablePhys/(1024UL*1024UL)),0,sample,12,8);
        sample[20]=power.acLine;
        // Last 3 bytes reserved, always zero. GPU and active jobs are
        // never attested through this frame.
        return sample;
    }


    [StructLayout(LayoutKind.Sequential)]
    struct SecurityAttributes { internal int length; internal IntPtr descriptor; internal int inherit; }
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
    static extern Microsoft.Win32.SafeHandles.SafePipeHandle CreateNamedPipe(string path,uint access,uint mode,uint max,
        uint outSize,uint inSize,uint timeout,ref SecurityAttributes security);

    internal CompanionLabNativeAdmissionPipe(CompanionLabChildJob admittedJob, string scopeSha256, string approvedWorkerSid)
    {
        if(admittedJob==null || scopeSha256==null || scopeSha256.Length!=64 ||
            !scopeSha256.All(c=>(c>='0'&&c<='9')||(c>='a'&&c<='f')) || scopeSha256.All(c=>c=='0'))
            throw new InvalidOperationException("MAX3_NATIVE_ADMISSION_SCOPE_INVALID");
        job=admittedJob;
        supervisorSid=job.AssertAdmissionPeer(approvedWorkerSid);
        workerSid=new System.Security.Principal.SecurityIdentifier(approvedWorkerSid).Value;
        scope=new byte[32];
        for(int i=0;i<scope.Length;i++)scope[i]=Convert.ToByte(scopeSha256.Substring(i*2,2),16);
        name="MEL-Max3-Admission-v1-"+scopeSha256;
        // A dedicated CNG key name, distinct from every Authenticode or
        // transport credential. A missing key refuses, never creates one.
        key=CngKey.Open("MEL-MAX3-LAB-ADMISSION-"+scopeSha256,CngProvider.MicrosoftSoftwareKeyStorageProvider);
        try {
            if(key.IsMachineKey || key.ExportPolicy!=CngExportPolicies.None || key.KeySize!=3072 ||
                key.AlgorithmGroup!=CngAlgorithmGroup.Rsa || key.KeyUsage!=CngKeyUsages.Signing)
                throw new InvalidOperationException("MAX3_NATIVE_ADMISSION_KEY_INVALID");
            signer=new RSACng(key);
            var pub=signer.ExportParameters(false);
            if(pub.Exponent==null||!pub.Exponent.SequenceEqual(new byte[]{1,0,1})) {
                signer.Dispose();throw new InvalidOperationException("MAX3_NATIVE_ADMISSION_KEY_INVALID");
            }
        } catch {key.Dispose();throw;}
    }

    System.IO.Pipes.NamedPipeServerStream OpenPipe()
    {
        // Protected DACL, local supervisor and the exact separate worker
        // only; kernel rejects remote clients. First instance + one instance.
        var d=new System.Security.AccessControl.RawSecurityDescriptor("D:P(A;;GA;;;"+supervisorSid+")(A;;GRGW;;;"+workerSid+")");
        var bytes=new byte[d.BinaryLength];d.GetBinaryForm(bytes,0);
        IntPtr ptr=Marshal.AllocHGlobal(bytes.Length);
        try{
            Marshal.Copy(bytes,0,ptr,bytes.Length);
            var sa=new SecurityAttributes{length=Marshal.SizeOf(typeof(SecurityAttributes)),descriptor=ptr,inherit=0};
            var handle=CreateNamedPipe(@"\\.\pipe\"+name,0x40080003U,0x8U,1,4096,4096,0,ref sa);
            if(handle.IsInvalid){handle.Dispose();throw new IOException("MAX3_NATIVE_ADMISSION_PIPE_CREATE_FAILED");}
            try{return new System.IO.Pipes.NamedPipeServerStream(System.IO.Pipes.PipeDirection.InOut,true,false,handle);}
            catch{handle.Dispose();throw;}
        }finally{Marshal.FreeHGlobal(ptr);}
    }

    internal void Start()
    {
        lock(gate){
            if(started||disposed||stopped||!job.IsExactEngineAdmissionLive())
                throw new InvalidOperationException("MAX3_NATIVE_ADMISSION_NOT_LIVE");
            started=true;
            pipe=OpenPipe();
            thread=new Thread(Loop){IsBackground=true,Name="MAX3 native admission (lab only)"};
            try{thread.Start();}catch{pipe.Dispose();stopped=true;throw;}
        }
    }

    bool WaitBound(IAsyncResult ar, Stopwatch clock)
    {
        int left=2000-(int)Math.Min(2000,clock.ElapsedMilliseconds);
        if(stopped||left<=0)return false;
        // EndRead/EndWrite owns the APM wait handle; disposing it here
        // closes it before End* can complete on .NET Framework 4.8.
        return ar.AsyncWaitHandle.WaitOne(left)&&!stopped;
    }
    bool ReadExact(byte[] bytes, Stopwatch clock)
    {
        int offset=0;
        while(offset<bytes.Length){
            var ar=pipe.BeginRead(bytes,offset,bytes.Length-offset,null,null);
            if(!WaitBound(ar,clock))return false;
            int n=pipe.EndRead(ar);if(n==0)return false;offset+=n;
        }
        return true;
    }
    void Serve()
    {
        var clock=Stopwatch.StartNew();
        var request=new byte[64];
        if(!ReadExact(request,clock)||!request.Take(32).SequenceEqual(scope)||!job.IsExactEngineAdmissionLive())return;
        var transcript=new byte[Domain.Length+request.Length];
        Buffer.BlockCopy(Domain,0,transcript,0,Domain.Length);
        Buffer.BlockCopy(request,0,transcript,Domain.Length,request.Length);
        byte[] sig=signer.SignData(transcript,HashAlgorithmName.SHA256,RSASignaturePadding.Pkcs1);
        // No success response after the native job/engine has stopped.
        if(sig.Length!=384||stopped||!job.IsExactEngineAdmissionLive())return;
        var write=pipe.BeginWrite(sig,0,sig.Length,null,null);
        if(!WaitBound(write,clock))throw new TimeoutException("MAX3_NATIVE_ADMISSION_WRITE_TIMEOUT");
        pipe.EndWrite(write);
        // A receipt alone is not an admission. Keep the pipe open until
        // the client receives an explicit server confirmation, and recheck
        // the exact engine before emitting it. Never rely on EPIPE as proof.
        var ack=new byte[1];
        if(!ReadExact(ack,clock)||(ack[0]!=6&&ack[0]!=7))throw new IOException("MAX3_NATIVE_ADMISSION_RECEIPT_INVALID");
        if(stopped||!job.IsExactEngineAdmissionLive())return;
        byte[] sample=ack[0]==7?ReadTelemetry():new byte[0];
        byte[] finalDomain=ack[0]==7?TelemetryDomain:ConfirmDomain;
        var finalTranscript=new byte[finalDomain.Length+request.Length+sample.Length];
        Buffer.BlockCopy(finalDomain,0,finalTranscript,0,finalDomain.Length);
        Buffer.BlockCopy(request,0,finalTranscript,finalDomain.Length,request.Length);
        Buffer.BlockCopy(sample,0,finalTranscript,finalDomain.Length+request.Length,sample.Length);
        byte[] confirmation=signer.SignData(finalTranscript,HashAlgorithmName.SHA256,RSASignaturePadding.Pkcs1);
        if(confirmation.Length!=384||stopped||!job.IsExactEngineAdmissionLive())return;
        byte[] frame=new byte[sample.Length+confirmation.Length];
        Buffer.BlockCopy(sample,0,frame,0,sample.Length);
        Buffer.BlockCopy(confirmation,0,frame,sample.Length,confirmation.Length);
        var confirmed=pipe.BeginWrite(frame,0,frame.Length,null,null);
        if(!WaitBound(confirmed,clock))throw new TimeoutException("MAX3_NATIVE_ADMISSION_CONFIRM_TIMEOUT");
        pipe.EndWrite(confirmed);
        // Wait for the peer to consume the final frame and close. A normal
        // Windows broken-pipe indication is allowed ONLY for this drain,
        // never as admission in the client. Extra bytes and stalls fail closed.
        var extra=new byte[1];
        try{
            var closing=pipe.BeginRead(extra,0,1,null,null);
            if(!WaitBound(closing,clock))throw new TimeoutException("MAX3_NATIVE_ADMISSION_CLOSE_TIMEOUT");
            if(pipe.EndRead(closing)!=0)throw new InvalidDataException("MAX3_NATIVE_ADMISSION_EXTRA_DATA");
        }catch(IOException error){
            int code=error.HResult&0xffff;
            if(code!=109&&code!=232&&code!=233)throw;
        }
    }
    void Loop()
    {
        try{
            while(!stopped&&job.IsExactEngineAdmissionLive()){
                var ar=pipe.BeginWaitForConnection(null,null);
                while(!ar.AsyncWaitHandle.WaitOne(100))if(stopped||!job.IsExactEngineAdmissionLive())return;
                pipe.EndWaitForConnection(ar);
                Serve();
                // Use a fresh first-instance protected pipe after the peer
                // closes; do not Disconnect an in-flight libuv read/write.
                lock(gate){
                    pipe.Dispose();
                    if(stopped||!job.IsExactEngineAdmissionLive())return;
                    pipe=OpenPipe();
                }
            }
        }catch(Exception error){lastFailure=error.GetType().Name;}finally{stopped=true;try{pipe.Dispose();}catch{}}
    }
    public void Dispose()
    {
        Thread running;
        lock(gate){
            if(disposed)return;disposed=true;stopped=true;
            if(pipe!=null)pipe.Dispose();running=thread;
        }
        if(running!=null&&!running.Join(5000))
            throw new IOException("MAX3_NATIVE_ADMISSION_STOP_UNCONFIRMED");
        signer.Dispose();key.Dispose();
    }
}

static class MelApp
{
    public const string DefaultServer = "https://meliturgos.adrien-lopezcarreras.workers.dev";
    // Increment the patch version for every owner-facing Windows delivery.
    public const string Version = "2.3.25";
    internal static readonly CompanionExecutionContext ExecutionContext = CompanionExecutionContext.FromArguments(
        Environment.GetCommandLineArgs(), Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData));
    public static readonly string MelDir = ExecutionContext.DataDirectory;
    public static readonly string ConfigPath = ExecutionContext.ConfigPath;
    public static readonly string InstalledExe = Path.Combine(MelDir, "MEL-Companion.exe");
    public static readonly string CompanionPath = ExecutionContext.EnginePath;
    public static readonly string AdbWifiPath = Path.Combine(MelDir, "MEL-ADB-WiFi.ps1");
    public static readonly string AndroidWifiPairingPath = Path.Combine(MelDir, "MEL-Android-WiFi-Pairing.ps1");
    public static readonly string LocalAiBenchmarkPath = Path.Combine(MelDir, "MEL-Local-AI-Benchmark.ps1");
    public static readonly string MiniFirstInstallPath = Path.Combine(MelDir, "MEL-Waveshare-Flash.ps1");
    public static readonly string MiniUsbPreflightPath = Path.Combine(MelDir, "MEL-MINI-USB-Preflight.ps1");
    public static readonly string MiniUsbBackupPath = Path.Combine(MelDir, "MEL-MINI-USB-Backup.ps1");
    public static readonly string[] MiniUsbPreflightFiles = new string[] {
        "MEL-MINI-USB-Preflight.ps1", "MEL-MINI-USB-Backup.ps1", "local_readonly_preflight.py",
        "inspect_partitions.py", "inspect_ota_state.py", "inspect_image.py"
    };
    // Owner-run maintenance: never started by MEL or on startup, only by the button.
    public static readonly string[] CleanupFiles = new string[] {
        "MEL-Grand-Nettoyage.ps1", "MEL-Nettoyage-GitHub.ps1", "MEL-Restaurer-Branches.ps1",
        "MEL-Sauvegarde-Locale-D1.ps1"
    };
    public static readonly string CleanupPath = Path.Combine(MelDir, "MEL-Grand-Nettoyage.ps1");
    public static bool MiniUsbPreflightInstalled()
    {
        foreach (var file in MiniUsbPreflightFiles)
            if (!File.Exists(Path.Combine(MelDir, file))) return false;
        return true;
    }
    public static readonly string LocalAiBenchmarkReportPath = Path.Combine(MelDir, "diagnostics", "ollama-benchmark.json");
    public static readonly string StartupCmd = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Startup), "MEL-Companion.cmd");
    public static readonly string LegacyStartupCmd = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Startup), "MEL-Computer-Companion.cmd");
    public static readonly string SelfTestPath = Path.Combine(MelDir, "self-test.json");
    public static readonly JavaScriptSerializer Json = new JavaScriptSerializer();
    public static Dictionary<string, object> Config;
    public static string Token;
    public static string Server;
    public static string ComputerId;
    public static Process CompanionProcess;
    static string observationEnginePipe;
    public static Process AdbWifiProcess;
    public static System.Threading.Timer SupervisorTimer;
    static int SupervisorBusy;
    static int EngineRefreshBusy;
    static bool EngineRefreshRestartPending;
    static int ConsecutiveEngineOfflineHeartbeats;
    static int CompanionRecoveryBusy;
    static int EngineRestartFailures;
    static DateTime NextEngineRestartUtc = DateTime.MinValue;
    static DateTime NextCompanionRecoveryUtc = DateTime.MinValue;
    static DateTime CompanionStartedUtc = DateTime.MinValue;
    static bool? LastEngineOnlineReported;
    const int EngineOfflineReportsBeforeRecovery = 6;
    const int EngineStartupGraceSeconds = 90;
    const int EngineRecoveryCooldownSeconds = 120;
    public static DateTime LastEngineRefreshUtc = DateTime.MinValue;
    public static string LastEngineRefreshStatus = "NOT_RUN";
    public static string LastEngineRefreshError = "";
    public static string LastEngineStartError = "";
    public static bool LastHeartbeatServerOk;
    public static string LastHeartbeatError;
    public static long LastHeartbeatHttpMs;
    public static int LastHeartbeatFailures;
    public static DateTime NextHeartbeatAttemptUtc = DateTime.MinValue;
    public static NotifyIcon Tray;
    public static HotKeyWindow HotKey;
    public const string HotKeyLabel = "Ctrl+Alt+M";
    public static MainForm Main;
    public static bool Exiting;
    // Local read-only observation authority is in-memory and independent of
    // remote grants. Never restore it from an incoming ticket or a disk file.
    internal static readonly ViaObservationSession LocalObservationSession = new ViaObservationSession();

    const string CompanionB64 = "__COMPANION_B64__";
    const string AdbWifiB64 = "__ADB_WIFI_B64__";

    [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr value);
    [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
    // Small Win32 probes; no subprocess, model download, or expensive GPU scan.
    [StructLayout(LayoutKind.Sequential)]
    struct MemoryStatus
    {
        public uint length, load;
        public ulong totalPhys, availPhys, totalPage, availPage, totalVirtual, availVirtual, availExtended;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct LastInputInfo { public uint size, tick; }
    [DllImport("kernel32.dll", SetLastError=true)] static extern bool GlobalMemoryStatusEx(ref MemoryStatus status);
    [DllImport("kernel32.dll", SetLastError=true)] static extern bool GetSystemTimes(out long idle, out long kernel, out long user);
    [DllImport("user32.dll")] static extern bool GetLastInputInfo(ref LastInputInfo info);
    static long LastIdleTicks, LastKernelTicks, LastUserTicks;
    static bool HasCpuSample;

    public static Dictionary<string,object> GetLocalComputeTelemetry()
    {
        try
        {
            long idle, kernel, user;
            if (!GetSystemTimes(out idle, out kernel, out user)) return null;
            long previousTotal = LastKernelTicks + LastUserTicks;
            long total = (kernel + user) - previousTotal;
            long busyTicks = total - (idle - LastIdleTicks);
            bool sampled = HasCpuSample && total > 0 && busyTicks >= 0 && busyTicks <= total;
            LastIdleTicks = idle; LastKernelTicks = kernel; LastUserTicks = user; HasCpuSample = true;
            if (!sampled) return null; // First heartbeat cannot claim the PC is idle.
            var memory = new MemoryStatus();
            memory.length = (uint)Marshal.SizeOf(typeof(MemoryStatus));
            if (!GlobalMemoryStatusEx(ref memory)) return null;
            var activity = new LastInputInfo();
            activity.size = (uint)Marshal.SizeOf(typeof(LastInputInfo));
            // If activity/power status is unknown, prefer the PC owner's safety.
            bool busy = !GetLastInputInfo(ref activity) ||
                unchecked((uint)Environment.TickCount - activity.tick) < 60000U;
            var line = SystemInformation.PowerStatus.PowerLineStatus;
            bool onBattery = line != PowerLineStatus.Online;
            return new Dictionary<string,object> {
                {"cpu_percent",Math.Round(100.0 * busyTicks / total,1)},
                {"free_ram_mb",(double)(memory.availPhys / (1024UL * 1024UL))},
                {"on_battery",onBattery},
                {"user_busy",busy},
                {"gpu_available",false}, // Until a local GPU backend is verified.
                {"active_jobs",0} // No optional compute jobs are dispatched yet.
            };
        }
        catch { return null; }
    }



    // Display scaling factor of the screen (1.0 at 100 %, 1.5 at 150 %).
    public static float DpiScale()
    {
        try { using (var g = Graphics.FromHwnd(IntPtr.Zero)) return Math.Max(1f, g.DpiX / 96f); }
        catch { return 1f; }
    }

    public static void EnableDpiAwareness()
    {
        try
        {
            if (!SetProcessDpiAwarenessContext(new IntPtr(-4))) SetProcessDPIAware();
        }
        catch
        {
            try { SetProcessDPIAware(); } catch { }
        }
    }

    public static Color Bg = Color.FromArgb(5, 10, 22);
    public static Color Panel = Color.FromArgb(13, 24, 45);
    public static Color Glass = Color.FromArgb(18, 33, 58);
    public static Color Cyan = Color.FromArgb(34, 211, 238);
    public static Color Blue = Color.FromArgb(74, 144, 255);
    public static Color Violet = Color.FromArgb(157, 110, 255);
    public static Color Text = Color.FromArgb(241, 247, 255);
    public static Color Muted = Color.FromArgb(145, 166, 197);
    public static Color Green = Color.FromArgb(52, 211, 153);
    public static Color Red = Color.FromArgb(251, 113, 133);
    public static Color Line = Color.FromArgb(48, 78, 112);

    public static Image LoadPortrait(int size)
    {
        try
        {
            var path = Path.Combine(Path.GetDirectoryName(Application.ExecutablePath) ?? "", "MEL-portrait.png");
            if (File.Exists(path))
            {
                using (var raw = Image.FromFile(path))
                    return new Bitmap(raw);
            }
        }
        catch { }
        return null;
    }

    public static PictureBox MelFace(int x, int y, int size)
    {
        var box = new PictureBox();
        box.SetBounds(x, y, size, size);
        box.BackColor = Color.Transparent;
        box.SizeMode = PictureBoxSizeMode.Zoom;
        box.Image = LoadPortrait(size);
        box.TabStop = false;
        return box;
    }

    public static string Http(string url, string method, string body, Dictionary<string,string> headers)
    {
        ServicePointManager.SecurityProtocol = SecurityProtocolType.Tls12;
        var req = (HttpWebRequest)WebRequest.Create(url);
        req.Method = method;
        req.Timeout = 15000;
        req.ReadWriteTimeout = 15000;
        req.Accept = "application/json";
        if (headers != null) foreach (var kv in headers) req.Headers[kv.Key] = kv.Value;
        if (body != null)
        {
            var bytes = Encoding.UTF8.GetBytes(body);
            req.ContentType = "application/json";
            req.ContentLength = bytes.Length;
            using (var s = req.GetRequestStream()) s.Write(bytes, 0, bytes.Length);
        }
        try
        {
            using (var resp = (HttpWebResponse)req.GetResponse())
            using (var sr = new StreamReader(resp.GetResponseStream()))
                return sr.ReadToEnd();
        }
        catch (WebException ex)
        {
            var resp = ex.Response as HttpWebResponse;
            if (resp != null)
            {
                using (resp)
                using (var sr = new StreamReader(resp.GetResponseStream()))
                    throw new Exception("HTTP " + (int)resp.StatusCode + " — " + sr.ReadToEnd());
            }
            throw;
        }
    }

    static string Sha256Hex(byte[] bytes)
    {
        using (var sha = SHA256.Create())
        {
            var hash = sha.ComputeHash(bytes);
            return BitConverter.ToString(hash).Replace("-", "").ToLowerInvariant();
        }
    }

    // Authenticode covers bytes, not a decoded/re-encoded PowerShell string.
    // Keep the exact response and only decode a separate copy for inspection.
    const int MaxEnginePayloadBytes = 4 * 1024 * 1024;
    static byte[] ReadEnginePayload(Stream stream, long declaredLength)
    {
        if (stream == null || declaredLength < -1 || declaredLength > MaxEnginePayloadBytes)
            throw new InvalidDataException("ENGINE_PAYLOAD_SIZE_INVALID");
        using (var buffer = new MemoryStream())
        {
            var chunk = new byte[16384];
            var timer = Stopwatch.StartNew();
            int count;
            while ((count = stream.Read(chunk, 0, chunk.Length)) > 0)
            {
                if (timer.ElapsedMilliseconds > 30000 || buffer.Length + count > MaxEnginePayloadBytes)
                    throw new InvalidDataException("ENGINE_PAYLOAD_LIMIT");
                buffer.Write(chunk, 0, count);
            }
            if (timer.ElapsedMilliseconds > 30000 ||
                (declaredLength >= 0 && buffer.Length != declaredLength))
                throw new InvalidDataException("ENGINE_PAYLOAD_INCOMPLETE");
            return buffer.ToArray();
        }
    }

    static string DecodeEnginePayload(byte[] bytes)
    {
        // The release contract requires UTF-8 BOM for Windows PowerShell 5.1.
        // Never manufacture a BOM or replace malformed characters after signing.
        if (bytes == null || bytes.Length < 3 || bytes.Length > MaxEnginePayloadBytes ||
            bytes[0] != 0xEF || bytes[1] != 0xBB || bytes[2] != 0xBF)
            throw new InvalidDataException("ENGINE_PAYLOAD_ENCODING_INVALID");
        return new UTF8Encoding(false, true).GetString(bytes, 3, bytes.Length - 3);
    }

    static byte[] DownloadEnginePayload(string url, Dictionary<string,string> headers)
    {
        ServicePointManager.SecurityProtocol = SecurityProtocolType.Tls12;
        var req = (HttpWebRequest)WebRequest.Create(url);
        req.Method = "GET";
        req.Timeout = 15000;
        req.ReadWriteTimeout = 15000;
        req.AllowAutoRedirect = false;
        req.Accept = "application/octet-stream, text/plain";
        if (headers != null) foreach (var kv in headers) req.Headers[kv.Key] = kv.Value;
        using (var response = (HttpWebResponse)req.GetResponse())
        {
            if (response.StatusCode != HttpStatusCode.OK)
                throw new InvalidDataException("ENGINE_PAYLOAD_HTTP_REJECTED");
            using (var stream = response.GetResponseStream())
                return ReadEnginePayload(stream, response.ContentLength);
        }
    }

    static bool ValidatePowerShellFile(string path)
    {
        try
        {
            var safe = path.Replace("'", "''");
            var psi = new ProcessStartInfo("powershell.exe");
            psi.Arguments = "-NoProfile -NonInteractive -ExecutionPolicy Bypass -Command \"$tokens=$null;$errors=$null;[void][System.Management.Automation.Language.Parser]::ParseFile('" + safe + "',[ref]$tokens,[ref]$errors);if($errors.Count -gt 0){exit 41}\"";
            psi.UseShellExecute = false;
            psi.CreateNoWindow = true;
            psi.WindowStyle = ProcessWindowStyle.Hidden;
            using (var process = Process.Start(psi))
            {
                if (process == null) return false;
                if (!process.WaitForExit(10000))
                {
                    try { process.Kill(); } catch { }
                    return false;
                }
                return process.ExitCode == 0;
            }
        }
        catch { return false; }
    }

    // A signed owner-facing release must never be replaced by an unsigned
    // API response. Compare the candidate Authenticode publisher with the
    // running native executable; unsigned development binaries fail closed.
    static bool ValidateEnginePublisher(string path)
    {
        try
        {
            string publisher;
            using (var signer = new System.Security.Cryptography.X509Certificates.X509Certificate2(
                System.Security.Cryptography.X509Certificates.X509Certificate.CreateFromSignedFile(Application.ExecutablePath)))
            {
                publisher = signer.Thumbprint;
            }
            if (String.IsNullOrEmpty(publisher) ||
                !System.Text.RegularExpressions.Regex.IsMatch(publisher, "^[0-9A-Fa-f]{40}$")) return false;
            var safe = path.Replace("'", "''");
            var powershell = Path.Combine(Environment.SystemDirectory, @"WindowsPowerShell\v1.0\powershell.exe");
            var psi = new ProcessStartInfo(powershell);
            psi.Arguments = "-NoProfile -NonInteractive -Command \"$s=Get-AuthenticodeSignature -LiteralPath '" + safe +
                "';if($s.Status -ne 'Valid' -or $null -eq $s.SignerCertificate -or $s.SignerCertificate.Thumbprint -ne '" +
                publisher + "'){exit 42}else{exit 0}\"";
            psi.UseShellExecute = false;
            psi.CreateNoWindow = true;
            psi.WindowStyle = ProcessWindowStyle.Hidden;
            using (var process = Process.Start(psi))
            {
                if (process == null) return false;
                if (!process.WaitForExit(10000))
                {
                    try { process.Kill(); } catch { }
                    return false;
                }
                return process.ExitCode == 0;
            }
        }
        catch { return false; }
    }

    public static bool MaybeRefreshCompanionEngine(bool force)
    {
        if (ExecutionContext.IsLaboratory) throw new InvalidOperationException("MAX3_LAB_ENGINE_UPDATE_DISABLED");
        if (Interlocked.Exchange(ref EngineRefreshBusy, 1) != 0) return false;
        try
        {
            var now = DateTime.UtcNow;
            if ((!force || EngineRefreshRestartPending || LastEngineRefreshStatus == "SIGNATURE_REJECTED") && LastEngineRefreshUtc != DateTime.MinValue &&
                now.Subtract(LastEngineRefreshUtc).TotalSeconds < 30) return false;
            if (Server == null || Server.Length == 0 || Token == null || Token.Length < 20 || ComputerId == null || ComputerId.Length == 0)
            {
                LastEngineRefreshStatus = "NOT_CONFIGURED";
                return false;
            }
            LastEngineRefreshUtc = now;
            LastEngineRefreshStatus = "CHECKING";
            LastEngineRefreshError = "";

            byte[] latestBytes;
            string latest;
            try
            {
                latestBytes = DownloadEnginePayload(Server + "/api/computer/v1/companion", DeviceHeaders());
                latest = DecodeEnginePayload(latestBytes);
            }
            catch (InvalidDataException)
            {
                LastEngineRefreshStatus = "INVALID_REMOTE_PAYLOAD";
                return false;
            }
            catch (DecoderFallbackException)
            {
                LastEngineRefreshStatus = "INVALID_REMOTE_PAYLOAD";
                return false;
            }
            if (string.IsNullOrWhiteSpace(latest) || latest.Length < 10000)
            {
                LastEngineRefreshStatus = "INVALID_REMOTE_PAYLOAD";
                return false;
            }
            if (!latest.Contains("function Send-Heartbeat") || !latest.Contains("function Perform-Step"))
            {
                LastEngineRefreshStatus = "INVALID_REMOTE_CONTRACT";
                return false;
            }

            var latestVersion = ReadEngineVersion(latest);
            var installedVersion = File.Exists(CompanionPath) ? ReadEngineVersion(File.ReadAllText(CompanionPath)) : null;
            if (latestVersion == null || (installedVersion != null && latestVersion.CompareTo(installedVersion) < 0))
            {
                LastEngineRefreshStatus = "ENGINE_VERSION_REJECTED";
                return false;
            }

            var latestHash = Sha256Hex(latestBytes);
            var currentHash = File.Exists(CompanionPath) ? Sha256Hex(File.ReadAllBytes(CompanionPath)) : "";
            if (string.Equals(latestHash, currentHash, StringComparison.OrdinalIgnoreCase))
            {
                // Equality alone does not establish trust. The currently
                // installed file must still have the approved publisher.
                if (!ValidateEnginePublisher(CompanionPath))
                {
                    LastEngineRefreshStatus = "SIGNATURE_REJECTED";
                    return false;
                }
                if (EngineRefreshRestartPending) return FinishEngineRefresh();
                LastEngineRefreshStatus = "CURRENT";
                return false;
            }

            Directory.CreateDirectory(MelDir);
            var temp = CompanionPath + ".update-" + Guid.NewGuid().ToString("N") + ".ps1";
            var backup = CompanionPath + ".previous";
            File.WriteAllBytes(temp, latestBytes);
            if (!ValidateEnginePublisher(temp))
            {
                try { File.Delete(temp); } catch { }
                LastEngineRefreshStatus = "SIGNATURE_REJECTED";
                return false;
            }
            if (!ValidatePowerShellFile(temp))
            {
                try { File.Delete(temp); } catch { }
                LastEngineRefreshStatus = "SYNTAX_REJECTED";
                return false;
            }

            if (File.Exists(CompanionPath))
            {
                try { if (File.Exists(backup)) File.Delete(backup); } catch { }
                File.Replace(temp, CompanionPath, backup, true);
                try { if (File.Exists(backup)) File.Delete(backup); } catch { }
            }
            else
            {
                File.Move(temp, CompanionPath);
            }

            EngineRefreshRestartPending = true;
            return FinishEngineRefresh();
        }
        catch (Exception ex)
        {
            LastEngineRefreshStatus = "FAILED";
            LastEngineRefreshError = ex.GetType().Name + ": " + (ex.Message ?? "");
            if (LastEngineRefreshError.Length > 180) LastEngineRefreshError = LastEngineRefreshError.Substring(0,180);
            return false;
        }
        finally { Interlocked.Exchange(ref EngineRefreshBusy, 0); }
    }

    static bool FinishEngineRefresh()
    {
        // A matching file hash is not proof the old process has stopped.
        if (!TryRestartCompanion())
        {
            LastEngineRefreshStatus = "RESTART_FAILED";
            LastEngineRefreshError = String.IsNullOrEmpty(LastEngineStartError) ? "ENGINE_RESTART_UNCONFIRMED" : LastEngineStartError;
            return false;
        }
        EngineRefreshRestartPending = false;
        LastEngineRefreshStatus = "UPDATED";
        // Only the engine\u0027s own subsequent heartbeat proves readiness.
        return true;
    }

    static Dictionary<string, object> Obj(string json) { return Json.Deserialize<Dictionary<string, object>>(json); }
    static string S(Dictionary<string, object> d, string k) { object v; return d != null && d.TryGetValue(k, out v) && v != null ? Convert.ToString(v) : ""; }

    public static bool LoadConfig()
    {
        try
        {
            if (!File.Exists(ConfigPath)) return false;
            Config = Obj(File.ReadAllText(ConfigPath, Encoding.UTF8));
            var configuredServer = S(Config, "server_url");
            Server = configuredServer.TrimEnd('/');
            ComputerId = S(Config, "computer_id");
            if (!ExecutionContext.IsConfigurationAllowed(configuredServer, ComputerId))
            {
                Config = null; Server = null; ComputerId = null; Token = null;
                return false;
            }
            var cipher = Convert.FromBase64String(S(Config, "token_protected"));
            Token = Encoding.UTF8.GetString(ProtectedData.Unprotect(cipher, null, DataProtectionScope.CurrentUser));
            return Server.Length > 0 && ComputerId.Length > 0 && Token.Length > 0;
        }
        catch { return false; }
    }

    static string Protect(string token)
    {
        return Convert.ToBase64String(ProtectedData.Protect(Encoding.UTF8.GetBytes(token), null, DataProtectionScope.CurrentUser));
    }

    // Keep local authorization readable at every instant. The PowerShell engine
    // rereads computer.json before *each* remote action; an in-place rewrite
    // could expose truncated JSON and cause a false local denial.
    public static void WriteConfigAtomically(Dictionary<string, object> snapshot)
    {
        WriteJsonAtomically(ConfigPath, snapshot);
    }

    static void WriteJsonAtomically(string path, Dictionary<string, object> snapshot)
    {
        Directory.CreateDirectory(MelDir);
        var temp = path + "." + Guid.NewGuid().ToString("N") + ".tmp";
        try
        {
            File.WriteAllText(temp, Json.Serialize(snapshot), new UTF8Encoding(false));
            if (File.Exists(path))
                File.Replace(temp, path, null, true);
            else
                File.Move(temp, path);
        }
        finally
        {
            try { if (File.Exists(temp)) File.Delete(temp); } catch { }
        }
    }

    public static void SaveConfig(string server, string computerId, string token)
    {
        LocalObservationSession.Revoke();
        Directory.CreateDirectory(MelDir);
        var d = new Dictionary<string, object>();
        d["server_url"] = server.TrimEnd('/');
        d["computer_id"] = computerId;
        d["token_protected"] = Protect(token);
        d["allowed_apps"] = new string[] { "notepad", "calculator", "explorer", "msedge", "firefox", "chrome" };
        d["allowed_paths"] = new string[] {
            Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory),
            Environment.GetFolderPath(Environment.SpecialFolder.MyDocuments),
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), "Downloads")
        };
        d["remote_access_enabled"] = false;
        d["local_compute_enabled"] = false;
        d["local_compute_profile"] = "light";
        d["local_compute_gpu_enabled"] = false;
        d["installed_at"] = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        WriteConfigAtomically(d);
    }

    public static List<string> ConfigList(string key)
    {
        var result = new List<string>();
        object value;
        if (Config == null || !Config.TryGetValue(key, out value) || value == null) return result;
        var arr = value as object[];
        if (arr != null)
        {
            foreach (var item in arr) if (item != null) result.Add(Convert.ToString(item));
            return result;
        }
        var list = value as System.Collections.ArrayList;
        if (list != null)
        {
            foreach (var item in list) if (item != null) result.Add(Convert.ToString(item));
        }
        return result;
    }

    public static bool ConfigBool(string key)
    {
        object value;
        if (Config == null || !Config.TryGetValue(key, out value) || value == null) return false;
        try { return Convert.ToBoolean(value); } catch { return false; }
    }

    public static string ConfigString(string key)
    {
        object value;
        return Config != null && Config.TryGetValue(key, out value) && value != null
            ? Convert.ToString(value) : "";
    }

    // [Codex] The EXE controls the existing PowerShell supervisor by a local,
    // bounded action file. It never launches or supervises a second Node process.
    public static bool ValidDevExecutorRepo(string repo)
    {
        try {
            var full = Path.GetFullPath(repo);
            return !full.Split(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar)
                .Any(part => String.Equals(part, ".mel-dev-candidates", StringComparison.OrdinalIgnoreCase))
                && (Directory.Exists(Path.Combine(full, ".git")) || File.Exists(Path.Combine(full, ".git")))
                && File.Exists(Path.Combine(full, "scripts", "mel-dev-bridge.mjs"));
        } catch { return false; }
    }

    public static Dictionary<string, object> ReadDevExecutorView()
    {
        try {
            if (!CompanionRunning()) return null;
            var view = Json.Deserialize<Dictionary<string, object>>(File.ReadAllText(Path.Combine(MelDir, "dev-executor-view.json")));
            long age = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() - Convert.ToInt64(view["observed_at"]);
            if (Convert.ToInt32(view["engine_pid"]) != CompanionProcess.Id || age < 0 || age > 45000) return null;
            return view;
        } catch { return null; }
    }

    public static void RequestDevExecutor(string action, string repo)
    {
        if (action != "Start" && action != "Stop" && action != "Restart") throw new InvalidOperationException("LOCAL_CONTROL_INVALID");
        if (action != "Stop" && !ValidDevExecutorRepo(repo)) throw new InvalidOperationException("REPO_MISSING");
        StartCompanion();
        if (!CompanionRunning()) throw new InvalidOperationException("ENGINE_UNAVAILABLE");
        var request = new Dictionary<string, object> {
            {"action", action}, {"repo", repo ?? ""}, {"request_id", Guid.NewGuid().ToString("N")},
            {"issued_at", DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()}, {"engine_pid", CompanionProcess.Id}
        };
        string target = Path.Combine(MelDir, "dev-executor-request.json");
        string temp = target + "." + Guid.NewGuid().ToString("N");
        try {
            File.WriteAllText(temp, Json.Serialize(request), new UTF8Encoding(false));
            File.Move(temp, target); // Never replace a pending local action.
        } finally { if (File.Exists(temp)) File.Delete(temp); }
    }

    public static bool ContainsIgnoreCase(List<string> values, string candidate)
    {
        foreach (var value in values)
            if (string.Equals(value, candidate, StringComparison.OrdinalIgnoreCase)) return true;
        return false;
    }

    public static readonly string[] PermissionApps = new string[] { "notepad", "calculator", "explorer", "msedge", "firefox", "chrome", "powershell" };
    public static readonly string[] PermissionAppLabels = new string[] { "Bloc-notes", "Calculatrice", "Explorateur", "Microsoft Edge", "Firefox", "Google Chrome", "PowerShell (autorisation explicite)" };

    public static string[] PermissionPaths()
    {
        return new string[] {
            Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory),
            Environment.GetFolderPath(Environment.SpecialFolder.MyDocuments),
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), "Downloads")
        };
    }

    static readonly string SignedControlGrantPath = Path.Combine(MelDir, "signed-control-grant.json");

    static bool IsSignedControlGrant(Dictionary<string, object> grant, bool extended)
    {
        if (grant == null) return false;
        var id = S(grant, "id");
        Guid parsedId;
        return S(grant, "device") == ComputerId && S(grant, "server") == Server &&
            Guid.TryParseExact(id, "N", out parsedId) && id == parsedId.ToString("N") &&
            (!extended || S(grant, "scope") == "desktop_v2");
    }

    public static bool HasSignedControlGrant(bool extended = false)
    {
        try
        {
            return IsSignedControlGrant(Obj(File.ReadAllText(SignedControlGrantPath, Encoding.UTF8)), extended);
        }
        catch { return false; }
    }

    public static bool HasCatalogControlGrant()
    {
        try
        {
            // Validate identity, scope and catalog flag against the SAME snapshot.
            var grant = Obj(File.ReadAllText(SignedControlGrantPath, Encoding.UTF8));
            object value;
            return IsSignedControlGrant(grant, true) &&
                grant.TryGetValue("catalog_apps", out value) && value is bool && (bool)value;
        }
        catch { return false; }
    }

    public static void SavePermissions(List<string> apps, List<string> paths, bool remoteAccessEnabled, bool localComputeEnabled, string localComputeProfile, bool localGpuEnabled, bool signedControlEnabled, bool installedAppsEnabled, bool allLocalPaths)
    {
        LocalObservationSession.Revoke();
        if (!LoadConfig()) throw new InvalidOperationException("Configuration MEL indisponible.");
        // Publish the new complete snapshot only after its atomic file replace succeeds.
        var next = new Dictionary<string, object>(Config);
        next["allowed_apps"] = apps.ToArray();
        next["allowed_paths"] = paths.ToArray();
        next["allow_installed_apps"] = installedAppsEnabled && remoteAccessEnabled;
        next["allow_all_local_paths"] = allLocalPaths && remoteAccessEnabled;
        next["remote_access_enabled"] = remoteAccessEnabled;
        // This opt-in is independent of remote PC access. Unknown profiles fail closed.
        if (localComputeProfile != "light" && localComputeProfile != "balanced" && localComputeProfile != "performance") localComputeProfile = "off";
        next["local_compute_enabled"] = localComputeEnabled && localComputeProfile != "off";
        next["local_compute_gpu_enabled"] = localComputeEnabled && localComputeProfile != "off" && localGpuEnabled;
        next["local_compute_profile"] = localComputeProfile;
        signedControlEnabled = signedControlEnabled && remoteAccessEnabled;
        if (!signedControlEnabled) File.Delete(SignedControlGrantPath);
        WriteConfigAtomically(next);
        Config = next;
        bool catalogRequested = signedControlEnabled && installedAppsEnabled;
        if (signedControlEnabled && (!HasSignedControlGrant(true) || HasCatalogControlGrant() != catalogRequested))
        {
            WriteJsonAtomically(SignedControlGrantPath, new Dictionary<string, object> {
                {"device", ComputerId}, {"server", Server}, {"scope", "desktop_v2"},
                {"id", Guid.NewGuid().ToString("N")}, {"catalog_apps", catalogRequested}
            });
        }
        if (signedControlEnabled && (!HasSignedControlGrant(true) || HasCatalogControlGrant() != catalogRequested))
            throw new InvalidOperationException("L’autorisation locale n’a pas été enregistrée.");
        RestartCompanion();
    }

    public static void RestartCompanion()
    {
        TryRestartCompanion();
    }

    static bool TryRestartCompanion()
    {
        if (!StopCompanionTree()) return false;
        CompanionProcess = null;
        StartCompanion();
        return CompanionRunning();
    }

    // [Codex] A supervised Node/test child must not survive a deliberate
    // engine restart/exit. Target only the engine process owned by this EXE.
    public static bool StopCompanionTree()
    {
        LocalObservationSession.Revoke();
        try {
            if (CompanionProcess == null) return true;
            if (CompanionProcess.HasExited) { LocalObservationSession.ConfirmEngineExit(CompanionProcess);return true; }
            var stop = new ProcessStartInfo(Path.Combine(Environment.SystemDirectory,"taskkill.exe"));
            stop.Arguments = "/PID " + CompanionProcess.Id + " /T /F";
            stop.UseShellExecute=false; stop.CreateNoWindow=true;
            using (var killer=Process.Start(stop)) {
                if(killer==null || !killer.WaitForExit(5000)) { LastEngineStartError="ENGINE_STOP_UNCONFIRMED"; return false; }
            }
            if(!CompanionProcess.WaitForExit(3000)) { LastEngineStartError="ENGINE_STOP_UNCONFIRMED"; return false; }
            LocalObservationSession.ConfirmEngineExit(CompanionProcess);
            CompanionProcess.Dispose(); CompanionProcess=null;observationEnginePipe=null;
            return true;
        } catch { LastEngineStartError="ENGINE_STOP_UNCONFIRMED"; return false; }
    }

    static System.Version ReadEngineVersion(string script)
    {
        var match = System.Text.RegularExpressions.Regex.Match(script,
            @"(?m)^\s*\$Version\s*=\s*""([0-9]+\.[0-9]+\.[0-9]+)""[ \t]*\r?$");
        System.Version version;
        return match.Success && System.Version.TryParse(match.Groups[1].Value, out version) ? version : null;
    }

    // An external signer can append a signature to the packaged PS1 after
    // compilation. Require exact embedded source bytes plus signature only.
    static bool MatchesEmbeddedEngineBody(byte[] embedded, byte[] sidecar)
    {
        if (embedded == null || sidecar == null || embedded.Length == 0 ||
            sidecar.Length > MaxEnginePayloadBytes || sidecar.Length < embedded.Length) return false;
        for (int i = 0; i < embedded.Length; i++)
            if (embedded[i] != sidecar[i]) return false;
        if (embedded.Length == sidecar.Length) return true;
        try
        {
            string body = DecodeEnginePayload(embedded);
            if (body.IndexOf("# SIG # Begin signature block", StringComparison.Ordinal) >= 0 ||
                body.IndexOf("# SIG # End signature block", StringComparison.Ordinal) >= 0) return false;
            string tail = new UTF8Encoding(false, true).GetString(sidecar, embedded.Length, sidecar.Length - embedded.Length);
            var match = System.Text.RegularExpressions.Regex.Match(tail,
                @"\A((?:\r\n|\n){0,2})# SIG # Begin signature block(?:\r\n|\n)((?:# [A-Za-z0-9+/=]+(?:\r\n|\n))+)# SIG # End signature block(?:\r\n|\n)?\z");
            if (!match.Success || (match.Groups[1].Length == 0 && !body.EndsWith("\n", StringComparison.Ordinal))) return false;
            var payload = String.Concat(match.Groups[2].Value.Split(new[] { "\r\n", "\n" },
                StringSplitOptions.RemoveEmptyEntries).Select(line => line.Substring(2)));
            byte[] decoded = Convert.FromBase64String(payload);
            return decoded.Length > 0 && Convert.ToBase64String(decoded) == payload;
        }
        catch { return false; }
    }

    // Only an intentionally unsigned development build can use an unsigned
    // embedded fixture. Invalid executable signatures fail closed.
    static int ReadExecutableSignatureState()
    {
        try
        {
            string safe = Application.ExecutablePath.Replace("'", "''");
            var psi = new ProcessStartInfo(Path.Combine(Environment.SystemDirectory, @"WindowsPowerShell\v1.0\powershell.exe"));
            psi.Arguments = "-NoProfile -NonInteractive -Command \"$s=Get-AuthenticodeSignature -LiteralPath '" + safe +
                "';if($s.Status -eq 'Valid' -and $null -ne $s.SignerCertificate){exit 0}elseif($s.Status -eq 'NotSigned'){exit 41}else{exit 42}\"";
            psi.UseShellExecute = false;
            psi.CreateNoWindow = true;
            psi.WindowStyle = ProcessWindowStyle.Hidden;
            using (var process = Process.Start(psi))
            {
                if (process == null) return 42;
                if (!process.WaitForExit(10000))
                {
                    try { process.Kill(); } catch { }
                    return 42;
                }
                return process.ExitCode == 0 || process.ExitCode == 41 ? process.ExitCode : 42;
            }
        }
        catch { return 42; }
    }

    static void InstallEmbeddedEngine()
    {
        var embedded = Convert.FromBase64String(CompanionB64);
        var embeddedVersion = ReadEngineVersion(DecodeEnginePayload(embedded));
        if (embeddedVersion == null) throw new InvalidDataException("MEL_EMBEDDED_ENGINE_VERSION_INVALID");
        if (File.Exists(CompanionPath))
        {
            var installedVersion = ReadEngineVersion(File.ReadAllText(CompanionPath));
            if (installedVersion == null || installedVersion.CompareTo(embeddedVersion) >= 0) return;
        }
        int signatureState = ReadExecutableSignatureState();
        if (signatureState != 0 && signatureState != 41)
            throw new InvalidDataException("MEL_EMBEDDED_EXECUTABLE_SIGNATURE_INVALID");
        bool signedRelease = signatureState == 0;
        var temp = CompanionPath + ".install-" + Guid.NewGuid().ToString("N") + ".ps1";
        try
        {
            byte[] candidate = embedded;
            if (signedRelease)
            {
                string sidecar = Path.Combine(Path.GetDirectoryName(Application.ExecutablePath), "MEL-Computer-Companion.ps1");
                if (!String.Equals(Path.GetFullPath(sidecar), Path.GetFullPath(CompanionPath), StringComparison.OrdinalIgnoreCase) &&
                    File.Exists(sidecar))
                {
                    var info = new FileInfo(sidecar);
                    if ((info.Attributes & FileAttributes.ReparsePoint) != 0)
                        throw new InvalidDataException("MEL_EMBEDDED_ENGINE_SIDECAR_INVALID");
                    using (var stream = File.Open(sidecar, FileMode.Open, FileAccess.Read, FileShare.Read))
                        candidate = ReadEnginePayload(stream, stream.Length);
                    if (!MatchesEmbeddedEngineBody(embedded, candidate))
                        throw new InvalidDataException("MEL_EMBEDDED_ENGINE_SIDECAR_MISMATCH");
                }
            }
            File.WriteAllBytes(temp, candidate);
            if (signedRelease && !ValidateEnginePublisher(temp))
                throw new InvalidDataException("MEL_EMBEDDED_ENGINE_SIGNATURE_INVALID");
            if (!ValidatePowerShellFile(temp) || !File.ReadAllBytes(temp).SequenceEqual(candidate))
                throw new InvalidDataException("MEL_EMBEDDED_ENGINE_STAGING_INVALID");
            if (!File.Exists(CompanionPath)) File.Move(temp, CompanionPath);
            else
            {
                var installedVersion = ReadEngineVersion(File.ReadAllText(CompanionPath));
                if (installedVersion != null && installedVersion.CompareTo(embeddedVersion) < 0)
                    File.Replace(temp, CompanionPath, null);
            }
        }
        finally { File.Delete(temp); }
    }

    public static void InstallFiles(bool startup)
    {
        if (ExecutionContext.IsLaboratory) throw new InvalidOperationException("MAX3_LAB_INSTALL_NOT_READY");
        Directory.CreateDirectory(MelDir);
        InstallEmbeddedEngine();
        // Install the PowerShell diagnostic engine only as a complete bundle.
        // It is never executed during installation or startup.
        var packagedEngineDirectory = Path.GetDirectoryName(Application.ExecutablePath);
        var powerShellEngineFiles = new string[] { "MEL-PowerShell-Engine.psm1", "MEL-PowerShell-Worker.ps1", "Test-MEL-PowerShell-Engine.ps1" };
        bool powerShellEngineBundleComplete = true;
        foreach (var name in powerShellEngineFiles)
            if (!File.Exists(Path.Combine(packagedEngineDirectory, name))) powerShellEngineBundleComplete = false;
        if (powerShellEngineBundleComplete)
            foreach (var name in powerShellEngineFiles)
            {
                var from = Path.Combine(packagedEngineDirectory, name);
                var to = Path.Combine(MelDir, name);
                if (!string.Equals(Path.GetFullPath(from), Path.GetFullPath(to), StringComparison.OrdinalIgnoreCase))
                    File.Copy(from, to, true);
            }
        File.WriteAllBytes(AdbWifiPath, Convert.FromBase64String(AdbWifiB64));
        var packagedAndroidPairing = Path.Combine(Path.GetDirectoryName(Application.ExecutablePath), "MEL-Android-WiFi-Pairing.ps1");
        if (File.Exists(packagedAndroidPairing) && !string.Equals(Path.GetFullPath(packagedAndroidPairing), Path.GetFullPath(AndroidWifiPairingPath), StringComparison.OrdinalIgnoreCase)) File.Copy(packagedAndroidPairing, AndroidWifiPairingPath, true);
        // Optional user-initiated benchmark shipped alongside the signed ZIP.
        // Installation COPIES this script; it never executes it automatically.
        var packagedBenchmark = Path.Combine(Path.GetDirectoryName(Application.ExecutablePath), "MEL-Local-AI-Benchmark.ps1");
        if (File.Exists(packagedBenchmark) &&
            !string.Equals(Path.GetFullPath(packagedBenchmark), Path.GetFullPath(LocalAiBenchmarkPath), StringComparison.OrdinalIgnoreCase))
            File.Copy(packagedBenchmark, LocalAiBenchmarkPath, true);
        // The local USB helper is optional and never run on startup or by MEL's
        // remote command relay. Only install a COMPLETE set from the release ZIP.
        var packageDirectory = Path.GetDirectoryName(Application.ExecutablePath);
        // The first-install script ships in the same release ZIP but is not
        // part of the read-only USB inspector bundle. Copy it; never run it.
        var packagedMiniInstaller = Path.Combine(packageDirectory, "MEL-Waveshare-Flash.ps1");
        if (File.Exists(packagedMiniInstaller) &&
            !string.Equals(Path.GetFullPath(packagedMiniInstaller), Path.GetFullPath(MiniFirstInstallPath), StringComparison.OrdinalIgnoreCase))
            File.Copy(packagedMiniInstaller, MiniFirstInstallPath, true);
        bool miniUsbBundleComplete = true;
        foreach (var name in MiniUsbPreflightFiles)
            if (!File.Exists(Path.Combine(packageDirectory, name))) miniUsbBundleComplete = false;
        if (miniUsbBundleComplete)
            foreach (var name in MiniUsbPreflightFiles)
            {
                var from = Path.Combine(packageDirectory, name);
                var to = Path.Combine(MelDir, name);
                if (!string.Equals(Path.GetFullPath(from), Path.GetFullPath(to),
                    StringComparison.OrdinalIgnoreCase)) File.Copy(from, to, true);
            }
        // Never replace a newer cleanup script with the copy bundled in an older
        // package: each restart reinstalled a stale script (25/10).
        foreach (var name in CleanupFiles)
        {
            var from = Path.Combine(packageDirectory, name);
            var to = Path.Combine(MelDir, name);
            if (File.Exists(from) && !string.Equals(Path.GetFullPath(from), Path.GetFullPath(to),
                StringComparison.OrdinalIgnoreCase) &&
                (!File.Exists(to) || File.GetLastWriteTimeUtc(from) > File.GetLastWriteTimeUtc(to)))
                File.Copy(from, to, true);
        }
        var current = Application.ExecutablePath;
        if (!string.Equals(Path.GetFullPath(current), Path.GetFullPath(InstalledExe), StringComparison.OrdinalIgnoreCase))
            File.Copy(current, InstalledExe, true);
        ConfigureStartup(startup);
    }

    public static void ConfigureStartup(bool enabled)
    {
        if (ExecutionContext.IsLaboratory) return;
        if (enabled)
        {
            File.WriteAllText(StartupCmd, "@echo off\r\nstart \"\" \"" + InstalledExe + "\" --background\r\n", Encoding.ASCII);
            if (File.Exists(LegacyStartupCmd)) File.Delete(LegacyStartupCmd);
        }
        else
        {
            if (File.Exists(StartupCmd)) File.Delete(StartupCmd);
            if (File.Exists(LegacyStartupCmd)) File.Delete(LegacyStartupCmd);
        }
    }

    public static bool StartupEnabled() { return !ExecutionContext.IsLaboratory && (File.Exists(StartupCmd) || File.Exists(LegacyStartupCmd)); }

    public static void StartCompanion()
    {
        if (ExecutionContext.IsLaboratory) throw new InvalidOperationException("MAX3_LAB_ENGINE_NOT_READY");
        try
        {
            if (CompanionProcess != null)
            {
                bool running = false;
                try { running = !CompanionProcess.HasExited; } catch (Exception ex) { LogEngineStart(ex); }
                if (running) return;
                LocalObservationSession.Revoke();
                LocalObservationSession.ConfirmEngineExit(CompanionProcess);
                try { CompanionProcess.Dispose(); } catch (Exception ex) { LogEngineStart(ex); }
                CompanionProcess = null;
            }
            if (!File.Exists(CompanionPath))
            {
                LogEngineStart(new FileNotFoundException("MEL_ENGINE_SCRIPT_MISSING", CompanionPath));
                return;
            }
            var psi = new ProcessStartInfo("powershell.exe");
            // The engine must stay in the owner desktop for native confirmations and Clipboard.
            // STA is required by WinForms; NO_TRAY prevents a second icon beside this native app.
            psi.Arguments = "-NoProfile -STA -ExecutionPolicy Bypass -WindowStyle Hidden -File \"" + CompanionPath + "\" -Run";
            psi.UseShellExecute = false;
            psi.CreateNoWindow = true;
            psi.WindowStyle = ProcessWindowStyle.Hidden;
            psi.EnvironmentVariables["MEL_COMPANION_HEADLESS"] = "0";
            psi.EnvironmentVariables["MEL_COMPANION_NO_TRAY"] = "1";
            psi.EnvironmentVariables["MEL_COMPANION_PARENT_PID"] = Process.GetCurrentProcess().Id.ToString();
            // Unique per engine launch, never a public command endpoint.
            // The child checks the OS server PID and parent creation time.
            observationEnginePipe=null;
            foreach(var name in new[]{"MEL_VIA_OBSERVATION_ENGINE_PIPE","MEL_VIA_OBSERVATION_PARENT_CREATED","MEL_VIA_OBSERVATION_PARENT_HASH"})psi.EnvironmentVariables.Remove(name);
            try {
                using(var desktop=Process.GetCurrentProcess()) {
                    string hash=ViaLocalStatusIpc.BinaryHash(desktop.MainModule.FileName);
                    string created=desktop.StartTime.ToUniversalTime().ToFileTimeUtc().ToString(System.Globalization.CultureInfo.InvariantCulture);
                    observationEnginePipe="VIA.Companion.EnginePreview."+Guid.NewGuid().ToString("N");
                    psi.EnvironmentVariables["MEL_VIA_OBSERVATION_ENGINE_PIPE"]=observationEnginePipe;
                    psi.EnvironmentVariables["MEL_VIA_OBSERVATION_PARENT_CREATED"]=created;
                    psi.EnvironmentVariables["MEL_VIA_OBSERVATION_PARENT_HASH"]=hash;
                }
            } catch {
                // Optional read-only bridge must never prevent the current
                // engine from starting. No fallback or automatic permission.
                observationEnginePipe=null;
                foreach(var name in new[]{"MEL_VIA_OBSERVATION_ENGINE_PIPE","MEL_VIA_OBSERVATION_PARENT_CREATED","MEL_VIA_OBSERVATION_PARENT_HASH"})psi.EnvironmentVariables.Remove(name);
            }
            CompanionProcess = Process.Start(psi);
            if (CompanionProcess == null)
            {
                LogEngineStart(new InvalidOperationException("MEL_ENGINE_PROCESS_MISSING"));
                return;
            }
            CompanionStartedUtc = DateTime.UtcNow;
            ConsecutiveEngineOfflineHeartbeats = 0;
            LastEngineOnlineReported = null;
            LastEngineStartError = "";
        }
        catch (Exception ex) { LogEngineStart(ex); }
    }

    static void LogEngineStart(Exception ex)
    {
        LastEngineStartError = ex == null ? "MOTEUR_NON_DEMARRE" : ex.GetType().Name;
        try
        {
            Directory.CreateDirectory(MelDir);
            File.AppendAllText(Path.Combine(MelDir, "companion-startup.log"),
                DateTime.UtcNow.ToString("o") + " [engine] " + (ex == null ? "MEL_ENGINE_PROCESS_MISSING" : ex.ToString()) + Environment.NewLine);
        }
        catch (Exception logError) { System.Diagnostics.Debug.WriteLine("MEL_ENGINE_START_LOG_FAILED: " + logError.GetType().Name); }
    }

    // The IPC never authorizes an action. An old or unqualified local snapshot fails closed.
    internal static string[] ReadLocalStatusIpc()
    {
        string version="0.0.0";
        try {
            if(File.Exists(CompanionPath)) {
                var parsed=ReadEngineVersion(File.ReadAllText(CompanionPath));
                if(parsed!=null)version=parsed.ToString(3);
            }
            if(Exiting||!CompanionRunning()||!HasSignedControlGrant(true))return new[]{version,"STOPPED"};
            var view=new JavaScriptSerializer().Deserialize<Dictionary<string,object>>(File.ReadAllText(Path.Combine(MelDir,"dev-executor-view.json")));
            if(view==null||Convert.ToInt32(view["engine_pid"])!=CompanionProcess.Id||S(view,"local_status_contract")!="v1"||S(view,"local_status_engine_version")!=version)return new[]{version,"UNAVAILABLE"};
            long age=DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()-Convert.ToInt64(view["observed_at"]);
            if(age<0||age>=8000||Convert.ToInt64(view["local_status_engine_start_ms"])!=new DateTimeOffset(CompanionProcess.StartTime.ToUniversalTime()).ToUnixTimeMilliseconds())return new[]{version,"UNAVAILABLE"};
            string state=S(view,"local_status_state");
            return new[]{version,state=="READY"||state=="STOPPED"?state:"UNAVAILABLE"};
        } catch {return new[]{version,"UNAVAILABLE"};}
    }

    public static bool CompanionRunning()
    {
        try { return CompanionProcess != null && !CompanionProcess.HasExited; }
        catch { return false; }
    }

    internal static bool ShouldRecoverStalledCompanion(DateTime nowUtc, DateTime startedUtc,
        int offlineReports, DateTime cooldownUntilUtc, bool processRunning, bool exiting, bool refreshing)
    {
        if (!processRunning || exiting || refreshing) return false;
        if (offlineReports < EngineOfflineReportsBeforeRecovery) return false;
        if (startedUtc == DateTime.MinValue || nowUtc < startedUtc || nowUtc < cooldownUntilUtc) return false;
        return (nowUtc - startedUtc).TotalSeconds >= EngineStartupGraceSeconds;
    }

    static void LogEngineRecovery(string code, int pid)
    {
        try
        {
            Directory.CreateDirectory(MelDir);
            string path = Path.Combine(MelDir, "companion-engine-supervisor.log");
            if (File.Exists(path) && new FileInfo(path).Length >= 256 * 1024)
            {
                string backup = path + ".1";
                if (File.Exists(backup)) File.Delete(backup);
                File.Move(path, backup);
            }
            File.AppendAllText(path, DateTime.UtcNow.ToString("o") + " " + code + " pid=" +
                pid.ToString() + " offline_reports=" + ConsecutiveEngineOfflineHeartbeats.ToString() +
                Environment.NewLine, Encoding.UTF8);
        }
        catch { }
    }

    static void RecoverStalledCompanionIfNeeded()
    {
        if (Interlocked.Exchange(ref CompanionRecoveryBusy, 1) != 0) return;
        try
        {
            bool running = CompanionRunning();
            bool refreshing = Volatile.Read(ref EngineRefreshBusy) != 0 || EngineRefreshRestartPending;
            DateTime now = DateTime.UtcNow;
            if (LastEngineOnlineReported != false ||
                !ShouldRecoverStalledCompanion(now, CompanionStartedUtc, ConsecutiveEngineOfflineHeartbeats,
                    NextCompanionRecoveryUtc, running, Exiting, refreshing)) return;

            int pid = 0;
            try { pid = CompanionProcess.Id; } catch { }
            NextCompanionRecoveryUtc = now.AddSeconds(EngineRecoveryCooldownSeconds);
            LogEngineRecovery("ENGINE_HEARTBEAT_STALE_RESTART_REQUESTED", pid);
            if (!StopCompanionTree())
            {
                LogEngineRecovery("ENGINE_HEARTBEAT_STALE_STOP_UNCONFIRMED", pid);
                return;
            }
            ConsecutiveEngineOfflineHeartbeats = 0;
            LastEngineOnlineReported = null;
            StartCompanion();
            LogEngineRecovery(CompanionRunning() ? "ENGINE_HEARTBEAT_STALE_RESTART_STARTED" :
                "ENGINE_HEARTBEAT_STALE_RESTART_FAILED", pid);
        }
        finally { Interlocked.Exchange(ref CompanionRecoveryBusy, 0); }
    }

    static void ScheduleEngineRestartBackoff()
    {
        EngineRestartFailures = Math.Min(EngineRestartFailures + 1, 7);
        int delaySeconds = Math.Min(300, 5 * (1 << (EngineRestartFailures - 1)));
        NextEngineRestartUtc = DateTime.UtcNow.AddSeconds(delaySeconds);
        // Keep the original startup failure visible; record the retry schedule separately.
        try
        {
            Directory.CreateDirectory(MelDir);
            File.AppendAllText(Path.Combine(MelDir, "companion-startup.log"),
                DateTime.UtcNow.ToString("o") + " [engine-supervisor] restart_backoff_seconds=" + delaySeconds + Environment.NewLine);
        }
        catch (Exception logError) { System.Diagnostics.Debug.WriteLine("MEL_ENGINE_BACKOFF_LOG_FAILED: " + logError.GetType().Name); }
    }

    public static void EnsureCompanion()
    {
        if (CompanionRunning())
        {
            EngineRestartFailures = 0;
            NextEngineRestartUtc = DateTime.MinValue;
            RecoverStalledCompanionIfNeeded();
            return;
        }
        if (DateTime.UtcNow < NextEngineRestartUtc) return;
        StartCompanion();
        if (CompanionRunning())
        {
            EngineRestartFailures = 0;
            NextEngineRestartUtc = DateTime.MinValue;
            return;
        }
        if (CompanionProcess != null)
        {
            try { CompanionProcess.Dispose(); } catch { }
            CompanionProcess = null;
        }
        ScheduleEngineRestartBackoff();
    }

    static DateTime NextAdbMonitorStartUtc = DateTime.MinValue;
    static int AdbMonitorStartFailures;

    public static void StartAdbWifiMonitor()
    {
        if (ExecutionContext.IsLaboratory) throw new InvalidOperationException("MAX3_LAB_ADB_DISABLED");
        // Avoid rapid PowerShell respawns when the helper is missing or Windows refuses creation.
        if (DateTime.UtcNow < NextAdbMonitorStartUtc) return;
        string failure = null;
        try
        {
            if (AdbWifiProcess != null)
            {
                bool running = false;
                try { running = !AdbWifiProcess.HasExited; } catch { }
                if (running)
                {
                    // A live PowerShell process can still be wedged. Restart only after
                    // a generous grace window and an actually stale/missing report.
                    bool staleReport = true;
                    try
                    {
                        var report = Path.Combine(MelDir, "android-adb-wifi.json");
                        if (File.Exists(report))
                        {
                            var reportAge = DateTime.UtcNow - File.GetLastWriteTimeUtc(report);
                            staleReport = reportAge.TotalSeconds >= 120;
                        }
                    }
                    catch { staleReport = true; }
                    bool monitorOldEnough = false;
                    try { monitorOldEnough = (DateTime.UtcNow - AdbWifiProcess.StartTime.ToUniversalTime()).TotalSeconds >= 120; }
                    catch { }
                    if (!staleReport || !monitorOldEnough) return;
                    try { AdbWifiProcess.Kill(); } catch { }
                    try { AdbWifiProcess.WaitForExit(2000); } catch { }
                }
                try { AdbWifiProcess.Dispose(); } catch { }
                AdbWifiProcess = null;
            }
            if (!File.Exists(AdbWifiPath))
            {
                failure = "ADB_MONITOR_SCRIPT_MISSING";
                throw new FileNotFoundException("ADB Wi-Fi monitor script is missing", AdbWifiPath);
            }
            var psi = new ProcessStartInfo("powershell.exe");
            psi.Arguments = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File \"" + AdbWifiPath + "\"";
            psi.UseShellExecute = false;
            psi.CreateNoWindow = true;
            psi.WindowStyle = ProcessWindowStyle.Hidden;
            AdbWifiProcess = Process.Start(psi);
            if (AdbWifiProcess == null) failure = "ADB_MONITOR_PROCESS_START_FAILED";
            else
            {
                AdbMonitorStartFailures = 0;
                NextAdbMonitorStartUtc = DateTime.MinValue;
            }
        }
        catch (Exception ex)
        {
            if (String.IsNullOrEmpty(failure)) failure = "ADB_MONITOR_START_FAILED: " + ex.GetType().Name;
            try
            {
                var dir = Path.GetDirectoryName(AdbWifiPath);
                if (!Directory.Exists(dir)) Directory.CreateDirectory(dir);
                var supervisorLog = Path.Combine(dir, "android-adb-monitor-supervisor.log");
                try
                {
                    var info = new FileInfo(supervisorLog);
                    if (info.Exists && info.Length >= 256 * 1024)
                    {
                        var backup = supervisorLog + ".1";
                        if (File.Exists(backup)) File.Delete(backup);
                        File.Move(supervisorLog, backup);
                    }
                }
                catch { }
                File.AppendAllText(supervisorLog,
                    DateTime.UtcNow.ToString("o") + " " + failure + Environment.NewLine, Encoding.UTF8);
            }
            catch { }
        }
        if (!String.IsNullOrEmpty(failure))
        {
            AdbMonitorStartFailures = Math.Min(AdbMonitorStartFailures + 1, 8);
            var delaySeconds = Math.Min(300, 5 * (1 << (AdbMonitorStartFailures - 1)));
            NextAdbMonitorStartUtc = DateTime.UtcNow.AddSeconds(delaySeconds);
            try
            {
                var report = Path.Combine(MelDir, "android-adb-wifi.json");
                var status = new Dictionary<string, object> {
                    {"schema","mel.adb-wifi-status.v1"},
                    {"observed_at_utc",DateTime.UtcNow.ToString("o")},
                    {"adb_available",false},{"connected",false},{"serial",null},
                    {"android_model",null},{"android_version",null},
                    {"mel_package","fr.veriteinterdite.mel"},{"mel_installed",false},
                    {"mel_version",null},{"mel_version_code",null},{"error",failure}
                };
                var json = Json.Serialize(status);
                var temp = report + "." + Guid.NewGuid().ToString("N") + ".tmp";
                File.WriteAllText(temp,json,new UTF8Encoding(false));
                if (File.Exists(report)) File.Replace(temp,report,null);
                else File.Move(temp,report);
            }
            catch { }
        }
    }

    public static void StopAdbWifiMonitor()
    {
        var process = AdbWifiProcess;
        AdbWifiProcess = null;
        if (process == null) return;
        try
        {
            if (!process.HasExited)
            {
                process.Kill();
                // Bound shutdown while allowing the child to release file/mutex handles.
                process.WaitForExit(2000);
            }
        }
        catch { }
        finally
        {
            try { process.Dispose(); } catch { }
        }
    }

    public static void StartBackgroundSupervisor()
    {
        if (ExecutionContext.IsLaboratory) throw new InvalidOperationException("MAX3_LAB_SUPERVISOR_NOT_READY");
        if (SupervisorTimer != null) return;
        SupervisorTimer = new System.Threading.Timer(delegate
        {
            if (Interlocked.Exchange(ref SupervisorBusy, 1) != 0) return;
            try
            {
                Heartbeat();
                EnsureCompanion();
                StartAdbWifiMonitor();
            }
            catch (Exception ex)
            {
                LastHeartbeatError = ex.GetType().Name;
                LastHeartbeatServerOk = false;
            }
            finally
            {
                Interlocked.Exchange(ref SupervisorBusy, 0);
            }
        }, null, 1000, 10000);
    }

    public static void StopBackgroundSupervisor()
    {
        try
        {
            var timer = SupervisorTimer;
            SupervisorTimer = null;
            if (timer != null) timer.Dispose();
        }
        catch { }
        StopAdbWifiMonitor();
    }

    static Dictionary<string,string> DeviceHeaders()
    {
        var h = new Dictionary<string,string>();
        h["Authorization"] = "Bearer " + Token;
        h["X-MEL-Computer-ID"] = ComputerId;
        return h;
    }

    static void ScheduleHeartbeatRetry(string errorCode)
    {
        LastHeartbeatError = string.IsNullOrWhiteSpace(errorCode) ? "HEARTBEAT_FAILED" : errorCode;
        LastHeartbeatFailures = Math.Min(LastHeartbeatFailures + 1, 1000);
        var retryLevel = Math.Min(LastHeartbeatFailures, 7);
        var delaySeconds = Math.Min(300, 5 * (1 << (retryLevel - 1)));
        NextHeartbeatAttemptUtc = DateTime.UtcNow.AddSeconds(delaySeconds);
        LastHeartbeatServerOk = false;
    }

    public static bool Heartbeat()
    {
        if (DateTime.UtcNow < NextHeartbeatAttemptUtc) return false;
        try
        {
            var bounds = SystemInformation.VirtualScreen;
            var screen = new Dictionary<string, object> {
                {"x",bounds.X},{"y",bounds.Y},{"width",bounds.Width},{"height",bounds.Height}
            };
            var heartbeat = new Dictionary<string, object> {
                {"version",Version},{"hostname",Environment.MachineName},{"user",Environment.UserName},{"screen",screen},
                {"engine_refresh_status",LastEngineRefreshStatus},
                {"engine_refresh_at",LastEngineRefreshUtc == DateTime.MinValue ? 0L : new DateTimeOffset(LastEngineRefreshUtc).ToUnixTimeMilliseconds()},
                {"engine_refresh_error",LastEngineRefreshError},
                {"remote_access_enabled",ConfigBool("remote_access_enabled")},
                {"local_compute_enabled",ConfigBool("local_compute_enabled")},
                {"local_compute_gpu_enabled",ConfigBool("local_compute_enabled")&&ConfigBool("local_compute_gpu_enabled")},
                {"local_compute_profile",ConfigString("local_compute_profile")},
                {"heartbeat_diag", new Dictionary<string, object> {
                    {"last_error_code", LastHeartbeatError ?? ""},
                    {"http_ms", LastHeartbeatHttpMs},
                    {"engine_process_running", CompanionRunning()},
                    {"consecutive_failures", LastHeartbeatFailures}
                }}
            };
            // Optional telemetry is sampled only when explicitly enabled.
            // No valid sample means fail closed, never an invented 0% CPU.
            if (ConfigBool("local_compute_enabled"))
            {
                var measurement = GetLocalComputeTelemetry();
                if (measurement != null) heartbeat["local_compute_telemetry"] = measurement;
            }
            // The native shell must not stamp the engine clock. Only the
            // PowerShell process's own HTTP heartbeat proves ENGINE_ONLINE.
            var started = DateTime.UtcNow;
            var body = Json.Serialize(heartbeat);
            var o = Obj(Http(Server + "/api/computer/v1/heartbeat", "POST", body, DeviceHeaders()));
            LastHeartbeatHttpMs = (long)(DateTime.UtcNow - started).TotalMilliseconds;
            object ok;
            var serverOk = o.TryGetValue("ok", out ok) && Convert.ToBoolean(ok);
            LastHeartbeatServerOk = serverOk;
            if (serverOk) { LastHeartbeatError = null; LastHeartbeatFailures = 0; NextHeartbeatAttemptUtc = DateTime.MinValue; }
            else ScheduleHeartbeatRetry("HEARTBEAT_REJECTED");
            object updateRequired;
            if (serverOk && o.TryGetValue("engine_update_required", out updateRequired) &&
                updateRequired is bool && (bool)updateRequired)
                MaybeRefreshCompanionEngine(true);
            object engineOnline;
            if (o.TryGetValue("engine_online", out engineOnline) && engineOnline != null)
            {
                bool reportedOnline = Convert.ToBoolean(engineOnline);
                if (serverOk)
                {
                    LastEngineOnlineReported = reportedOnline;
                    ConsecutiveEngineOfflineHeartbeats = reportedOnline ? 0 :
                        Math.Min(ConsecutiveEngineOfflineHeartbeats + 1, 1000);
                }
                return serverOk && reportedOnline;
            }
            if (serverOk)
            {
                LastEngineOnlineReported = null;
                ConsecutiveEngineOfflineHeartbeats = 0;
            }
            return serverOk && CompanionRunning();
        }
        catch (Exception ex) { ScheduleHeartbeatRetry(ex.GetType().Name); return false; }
    }

    // Authenticated, passive cross-device activity view. This is NOT an
    // authorization to act on Windows and contains no conversation content.
    public static string AndroidTriadActivityLabel()
    {
        const string unavailable = "Android : activité non vérifiée";
        try
        {
            if (string.IsNullOrWhiteSpace(Server) || string.IsNullOrWhiteSpace(Token) ||
                string.IsNullOrWhiteSpace(ComputerId)) return unavailable;
            var o = Obj(Http(Server + "/api/computer/v1/triad-activity", "GET", null, DeviceHeaders()));
            object schema, state, phase, expiry, verified;
            if (!o.TryGetValue("schema", out schema) ||
                Convert.ToString(schema) != "mel.triad.android-presence.v1" ||
                !o.TryGetValue("state", out state) || Convert.ToString(state) != "FRESH" ||
                !o.TryGetValue("phase", out phase) ||
                !o.TryGetValue("expires_at_ms", out expiry) ||
                !o.TryGetValue("owner_control_verified", out verified) ||
                Convert.ToBoolean(verified)) return unavailable;
            long end = Convert.ToInt64(expiry);
            long now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
            if (end <= now || end > now + 35000L) return unavailable;
            switch (Convert.ToString(phase))
            {
                case "IDLE": return "Android : prêt (observation récente)";
                case "CAPTURING": return "Android : écoute (observation récente)";
                case "TRANSCRIBING": return "Android : transcription (observation récente)";
                case "THINKING": return "Android : traitement (observation récente)";
                case "RESPONDING": return "Android : réponse vocale (observation récente)";
                case "OTHER_BUSY": return "Android : autre opération (observation récente)";
                case "ERROR": return "Android : erreur (observation récente)";
                default: return unavailable;
            }
        }
        catch { return unavailable; }
    }

    public static List<Dictionary<string, object>> Devices()
    {
        var list = new List<Dictionary<string, object>>();
        try
        {
            var o = Obj(Http(Server + "/api/computer/v1/companions", "GET", null, DeviceHeaders()));
            object devices;
            if (o.TryGetValue("devices", out devices))
            {
                var arr = devices as object[];
                if (arr != null) foreach (var item in arr)
                {
                    var d = item as Dictionary<string, object>; if (d != null) list.Add(d);
                }
                var al = devices as System.Collections.ArrayList;
                if (al != null) foreach (var item in al)
                {
                    var d = item as Dictionary<string, object>; if (d != null) list.Add(d);
                }
            }
        }
        catch { }
        return list;
    }

    public static void RunSelfTest()
    {
        Directory.CreateDirectory(MelDir);
        var report = new Dictionary<string, object>();
        report["schema"] = "mel.windows-companion-self-test.v1";
        report["version"] = Version;
        report["timestamp_utc"] = DateTime.UtcNow.ToString("o");
        report["config_loaded"] = LoadConfig();
        report["startup_enabled"] = StartupEnabled();
        report["installed_exe"] = File.Exists(InstalledExe);
        report["installed_engine"] = File.Exists(CompanionPath);
        report["global_hotkey"] = HotKeyLabel;
        report["allowed_app_count"] = ConfigList("allowed_apps").Count;
        report["allowed_path_count"] = ConfigList("allowed_paths").Count;
        report["remote_access_enabled"] = ConfigBool("remote_access_enabled");

        if ((bool)report["config_loaded"])
        {
            report["heartbeat_ok"] = Heartbeat();
            var cleanDevices = new List<Dictionary<string, object>>();
            foreach (var d in Devices())
            {
                var clean = new Dictionary<string, object>();
                foreach (var key in new [] {"device_id","name","kind","model","online","last_seen_at","phase","firmware","battery","wifi_rssi","camera","microphone","speaker","network","charging","live_stream"})
                {
                    object value;
                    if (d.TryGetValue(key, out value)) clean[key] = value;
                }
                cleanDevices.Add(clean);
            }
            report["devices"] = cleanDevices;
            report["device_count"] = cleanDevices.Count;
        }
        else
        {
            report["heartbeat_ok"] = false;
            report["devices"] = new List<Dictionary<string, object>>();
            report["device_count"] = 0;
        }

        File.WriteAllText(SelfTestPath, Json.Serialize(report), new UTF8Encoding(false));
    }

    public static void OpenMel() { try { Process.Start(Server); } catch { } }

    public static void OpenPermissionCenter()
    {
        Uri serverUri;
        if (!Uri.TryCreate(Server, UriKind.Absolute, out serverUri) || serverUri.Scheme != Uri.UriSchemeHttps || !String.IsNullOrEmpty(serverUri.UserInfo))
        {
            MessageBox.Show("Adresse HTTPS du serveur requise.", "Permission Center");
            return;
        }
        try {
            var url = new Uri(serverUri, "/permission-center");
            Process.Start(new ProcessStartInfo(url.AbsoluteUri) { UseShellExecute = true });
        } catch (Exception ex) {
            MessageBox.Show("Impossible d'ouvrir le Permission Center : " + ex.Message, "Permission Center");
        }
    }


    public static Icon MakeIcon()
    {
        using (var bmp = new Bitmap(32, 32))
        using (var g = Graphics.FromImage(bmp))
        using (var portrait = LoadPortrait(32))
        {
            g.SmoothingMode = System.Drawing.Drawing2D.SmoothingMode.AntiAlias;
            g.Clear(Color.Transparent);
            using (var clip = new System.Drawing.Drawing2D.GraphicsPath())
            {
                clip.AddEllipse(1, 1, 30, 30);
                g.SetClip(clip);
                if (portrait != null) g.DrawImage(portrait, 1, 1, 30, 30);
                else g.Clear(Color.FromArgb(37, 91, 164));
            }
            return Icon.FromHandle(bmp.GetHicon());
        }
    }

    public static Button TechButton(string text, int x, int y, int w, int h, bool primary)
    {
        var b = new MelRoundedButton();
        b.Text = text; b.SetBounds(x,y,w,h);
        b.Primary = primary;
        b.BackColor = primary ? Cyan : Color.FromArgb(18,33,58);
        b.ForeColor = primary ? Color.FromArgb(3,18,27) : Text;
        b.Font = new Font("Segoe UI Semibold", 8.5f, FontStyle.Bold);
        b.Cursor = Cursors.Hand;
        return b;
    }

    public static Label Label(string text, int x, int y, int w, int h, float size, Color color, FontStyle style)
    {
        var l = new Label(); l.Text = text; l.SetBounds(x,y,w,h); l.ForeColor = color; l.BackColor = Color.Transparent;
        l.Font = new Font("Segoe UI", size, style); l.AutoEllipsis = true; l.UseCompatibleTextRendering = false; return l;
    }

    public static MelCard Card(int x, int y, int w, int h, Color accent)
    {
        var p = new MelCard();
        p.SetBounds(x,y,w,h);
        p.Accent = accent;
        return p;
    }

    public static Label Pill(string text, int x, int y, int w, int h, Color color)
    {
        var p = new MelPill();
        p.Text = text; p.SetBounds(x,y,w,h); p.PillColor = color;
        p.ForeColor = Text; p.Font = new Font("Segoe UI Semibold", 8f, FontStyle.Bold);
        p.TextAlign = ContentAlignment.MiddleCenter;
        return p;
    }

    public static void StyleTextBox(TextBox box)
    {
        box.BackColor = Color.FromArgb(8,18,34);
        box.ForeColor = Text;
        box.BorderStyle = BorderStyle.FixedSingle;
        box.Font = new Font("Segoe UI", 10f, FontStyle.Regular);
    }

    public static void PaintBackdrop(Graphics g, int width, int height)
    {
        using (var brush = new System.Drawing.Drawing2D.LinearGradientBrush(
            new Rectangle(0,0,width,height),
            Color.FromArgb(4,9,20),
            Color.FromArgb(8,22,39),
            90f))
        {
            g.FillRectangle(brush,0,0,width,height);
        }

        using (var grid = new Pen(Color.FromArgb(16,34,211,238),1f))
        {
            for (int x=0; x<width; x+=36) g.DrawLine(grid,x,0,x,height);
            for (int y=0; y<height; y+=36) g.DrawLine(grid,0,y,width,y);
        }

        using (var glow = new SolidBrush(Color.FromArgb(26,34,211,238)))
        {
            g.FillEllipse(glow, -90, -110, 360, 280);
        }
        using (var glow2 = new SolidBrush(Color.FromArgb(20,157,110,255)))
        {
            g.FillEllipse(glow2, width-260, height-220, 360, 320);
        }
    }

    public static bool Pair(string server, string user, string pass, out string error)
    {
        error = "";
        try
        {
            server = server.Trim().TrimEnd('/');
            var auth = Convert.ToBase64String(Encoding.UTF8.GetBytes(user + ":" + pass));
            var h = new Dictionary<string,string>(); h["Authorization"] = "Basic " + auth;
            var code = S(Obj(Http(server + "/api/computer/v1/pair-code", "POST", "{}", h)), "code");
            if (code.Length == 0) throw new Exception("Code d'appairage non reçu.");
            pass = null; auth = null;

            var computerId = Environment.MachineName + "-" + Guid.NewGuid().ToString("N").Substring(0,8);
            var body = new Dictionary<string, object>();
            body["pair_code"] = code; body["computer_id"] = computerId; body["name"] = "PC " + Environment.MachineName;
            body["platform"] = "windows"; body["version"] = Version;
            body["allowed_apps"] = new string[] { "notepad","calculator","explorer","msedge","firefox","chrome" };
            body["allowed_paths"] = new string[] {
                Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory),
                Environment.GetFolderPath(Environment.SpecialFolder.MyDocuments),
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile),"Downloads")
            };
            var token = S(Obj(Http(server + "/api/computer/v1/pair", "POST", Json.Serialize(body), null)), "token");
            if (token.Length < 20) throw new Exception("Jeton d'appairage invalide.");
            SaveConfig(server, computerId, token);
            return LoadConfig();
        }
        catch (Exception ex) { error = ex.Message; return false; }
    }

    // Explicit, local, read-only setup. Never called by IPC or remote
    // command handling. Refuse setup while remote access is enabled, so
    // a remote grant is not treated as consent for this local session.
    // Internal engine bridge. Only the dedicated local client handler
    // may call this private method
    // with its live OS Process and independently retained window.
    // The existing status/action pipes never dispatch it.
    static ViaObservationExchangeResult ReadLocalObservationPreview(Process litePeer,IDictionary<string,string> ticket,IDictionary<string,string> expectedWindow,long revision,ViaObservationClientRequest request)
    {
        try {
            if(litePeer==null||ticket==null||expectedWindow==null||!CanConfigureObservation()||
                String.IsNullOrEmpty(observationEnginePipe))return ViaObservationExchangeResult.Unbound();
            Process engine=CompanionProcess;
            using(var desktop=Process.GetCurrentProcess())using(var owner=System.Security.Principal.WindowsIdentity.GetCurrent()) {
                string sid=owner.User.Value;
                int session=desktop.SessionId;
                if(engine==null||engine.HasExited||litePeer.HasExited||engine.SessionId!=session||litePeer.SessionId!=session||
                    ViaLocalStatusIpc.ProcessSid(engine)!=sid||ViaLocalStatusIpc.ProcessSid(litePeer)!=sid)return ViaObservationExchangeResult.Unbound();
                long created=engine.StartTime.ToUniversalTime().ToFileTimeUtc();
                if(request==null||request.ScopeRevision!=revision||LocalObservationSession.Revision!=revision||!request.MatchesGeneration(desktop.Id,desktop.StartTime.ToUniversalTime().ToFileTimeUtc(),engine.Id,created))return ViaObservationExchangeResult.Unbound();
                long peerCreated=litePeer.StartTime.ToUniversalTime().ToFileTimeUtc();
                string native=ViaLocalStatusIpc.BinaryHash(desktop.MainModule.FileName),engineHash=ViaLocalStatusIpc.BinaryHash(CompanionPath),
                    client=ViaLocalStatusIpc.BinaryHash(litePeer.MainModule.FileName);
                var names=new[]{"ticket_id","mission","url","issued_unix_ms","expires_unix_ms"};
                if(ticket.Count!=names.Length||names.Any(n=>!ticket.ContainsKey(n)))return ViaObservationExchangeResult.Unbound();
                var windows=new[]{"hwnd","pid","thread","session","creation_filetime"};
                if(expectedWindow.Count!=windows.Length||windows.Any(n=>!expectedWindow.ContainsKey(n)))return ViaObservationExchangeResult.Unbound();
                // Copy the retained identities before use; they must never be
                // mutable aliases of an incoming client request.
                ticket=new Dictionary<string,string>(ticket,StringComparer.Ordinal);
                expectedWindow=new Dictionary<string,string>(expectedWindow,StringComparer.Ordinal);
                if(!ViaObservationWindow.MatchesForeground(expectedWindow,session)||!ViaObservationWindow.ValidTicketInterval(ticket))return ViaObservationExchangeResult.Unbound();
                var lease=LocalObservationSession.TryBeginRead(ticket["ticket_id"],ticket["mission"],ticket["url"],client,native,engineHash,sid,session,engine.Id,created,revision);
                if(lease==null)return ViaObservationExchangeResult.Unbound();
                bool dispatched=false,drained=false;
                var clock=Stopwatch.StartNew();
                // Only a positively released exact lease can prove drainage to a future client.
                // Never infer drainage from a pre-admission refusal: a duplicate may still be pending.
                byte[] delivered=null;
                bool released=false;
                Func<byte[]> read=delegate {
                    using(var pipe=ViaLocalStatusIpc.OpenProtectedPipe(observationEnginePipe,sid)) {
                        var wait=pipe.BeginWaitForConnection(null,null);
                        ViaLocalStatusIpc.WaitPreviewIo(wait,clock);pipe.EndWaitForConnection(wait);
                        // The client must be the exact child that this EXE started.
                        if(!ViaLocalStatusIpc.IsEnginePreviewPeer(pipe,engine,created,sid,session))return null;
                        byte[] hello=ViaLocalStatusIpc.ReadPreviewFrame(pipe,clock,128);
                        if(Encoding.ASCII.GetString(hello)!="VIA_ENGINE_PREVIEW_READY_V1"||!ViaLocalStatusIpc.EnginePreviewTokenMatches(pipe,sid))return null;
                        if(!ViaLocalStatusIpc.IsEnginePreviewPeer(pipe,engine,created,sid,session)||
                            !CanConfigureObservation()||!ViaObservationWindow.MatchesForeground(expectedWindow,session)||
                            !ViaObservationWindow.ValidTicketInterval(ticket)||!LocalObservationSession.CanDeliver(lease,client,native,engineHash,sid,session,engine.Id,created))return null;
                        var json=new JavaScriptSerializer{MaxJsonLength=400000,RecursionLimit=20};
                        var engineRequest=new Dictionary<string,object>{{"protocol","via.companion.engine-preview.v1"},{"ticket",ticket},{"window",expectedWindow}};
                        byte[] requestBytes=new UTF8Encoding(false,true).GetBytes(json.Serialize(engineRequest));
                        if(requestBytes.Length>4096)return null;
                        // Even a partial write can lead to work. Hold the fence
                        // until a matching completion or confirmed engine exit.
                        byte[] engineFrame=ViaLocalStatusIpc.MakePreviewFrame(requestBytes,4096);
                        IAsyncResult engineWrite=null;
                        if(!LocalObservationSession.TryStartEngineDispatch(lease,
                            ()=>ViaObservationWindow.ValidTicketInterval(ticket)&&clock.ElapsedMilliseconds<5000,
                            delegate {dispatched=true;engineWrite=pipe.BeginWrite(engineFrame,0,engineFrame.Length,null,null);}))return null;
                        ViaLocalStatusIpc.WaitPreviewIo(engineWrite,clock);pipe.EndWrite(engineWrite);
                        byte[] replyBytes=ViaLocalStatusIpc.ReadPreviewFrame(pipe,clock,400000);
                        var reply=json.Deserialize<Dictionary<string,object>>(new UTF8Encoding(false,true).GetString(replyBytes));
                        if(reply==null||reply.Count!=4||!reply.ContainsKey("preview_b64")||!reply.ContainsKey("sha256")||S(reply,"protocol")!="via.companion.engine-preview-result.v1"||S(reply,"ticket_id")!=lease.TicketId||
                            !ViaLocalStatusIpc.IsEnginePreviewPeer(pipe,engine,created,sid,session))return null;
                        string result=S(reply,"preview_b64"),digest=S(reply,"sha256");
                        // Exact engine completion is observed before releasing.
                        drained=true;
                        if(String.IsNullOrEmpty(result)||String.IsNullOrEmpty(digest))return null;
                        byte[] preview=Convert.FromBase64String(result);
                        if(preview.Length==0||preview.Length>262144||preview[preview.Length-1]!=10)return null;
                        using(var sha=SHA256.Create())if(BitConverter.ToString(sha.ComputeHash(preview)).Replace("-","").ToLowerInvariant()!=digest)return null;
                        var view=json.Deserialize<Dictionary<string,object>>(new UTF8Encoding(false,true).GetString(preview));
                        if(view==null||S(view,"protocol")!="via.companion.local-observation-preview.v1"||S(view,"ticket_id")!=lease.TicketId||
                            S(view,"mission")!=lease.Mission||S(view,"url")!=lease.Url||S(view,"coverage")!="PARTIAL_UNVERIFIED"||
                            S(view,"generation_state")!="UNKNOWN"||S(view,"restriction_state")!="UNKNOWN"||
                            !view.ContainsKey("complete")||!(view["complete"] is bool)||(bool)view["complete"])return null;
                        if(!CanConfigureObservation()||!ViaObservationWindow.MatchesForeground(expectedWindow,session)||
                            !ViaObservationWindow.ValidTicketInterval(ticket)||litePeer.HasExited||litePeer.StartTime.ToUniversalTime().ToFileTimeUtc()!=peerCreated||
                            litePeer.SessionId!=session||ViaLocalStatusIpc.ProcessSid(litePeer)!=sid||
                            ViaLocalStatusIpc.BinaryHash(litePeer.MainModule.FileName)!=client||
                            ViaLocalStatusIpc.BinaryHash(desktop.MainModule.FileName)!=native||ViaLocalStatusIpc.BinaryHash(CompanionPath)!=engineHash||
                            !LocalObservationSession.CanDeliver(lease,client,native,engineHash,sid,session,engine.Id,created))return null;
                        return preview;
                    }
                };
                try { delivered=read(); }
                catch { /* No content on a failed exchange. */ }
                finally {
                    if(!dispatched||drained)released=LocalObservationSession.FinishDrained(lease);
                    else { LocalObservationSession.Revoke();LocalObservationSession.ConfirmEngineExit(engine); }
                }
                return ViaObservationExchangeResult.FromCompletion(lease,released,delivered);
            }
        } catch { return ViaObservationExchangeResult.Unbound(); }
    }

    // Server side of the dedicated observation-client exchange. The attended
    // listener passes a connected, locally protected pipe after receiving
    // a bounded frame. Never call this from status/receipt or remote routes.
    // The client must independently verify the native server process and
    // its approved hash before sending anything.
    internal static ViaObservationExchangeResult ReadLocalObservationFromClient(System.IO.Pipes.NamedPipeServerStream pipe,
        IDictionary<string,string> proposedTicket,IDictionary<string,string> clientWindow,ViaObservationClientRequest request=null)
    {
        try {
            if(pipe==null||!pipe.IsConnected||!CanConfigureObservation()||proposedTicket==null||clientWindow==null||request==null)return ViaObservationExchangeResult.Unbound();
            long revision=request.ScopeRevision;
            if(LocalObservationSession.Revision!=revision)return ViaObservationExchangeResult.Unbound();
            using(var desktop=Process.GetCurrentProcess())using(var owner=System.Security.Principal.WindowsIdentity.GetCurrent()) {
                string sid=owner.User.Value;
                int session=desktop.SessionId;
                using(var peer=ViaLocalStatusIpc.OpenObservationClientPeer(pipe,sid,session)) {
                    if(peer==null||peer.Id==desktop.Id)return ViaObservationExchangeResult.Unbound();
                    long peerCreated=peer.StartTime.ToUniversalTime().ToFileTimeUtc();
                    string clientHash=ViaLocalStatusIpc.BinaryHash(peer.MainModule.FileName);
                    Process engine=CompanionProcess;
                    if(engine==null||engine.HasExited||engine.Id==peer.Id||engine.SessionId!=session||ViaLocalStatusIpc.ProcessSid(engine)!=sid)return ViaObservationExchangeResult.Unbound();
                    long engineCreated=engine.StartTime.ToUniversalTime().ToFileTimeUtc();
                    if(!request.MatchesGeneration(desktop.Id,desktop.StartTime.ToUniversalTime().ToFileTimeUtc(),engine.Id,engineCreated))return ViaObservationExchangeResult.Unbound();
                    string nativeHash=ViaLocalStatusIpc.BinaryHash(desktop.MainModule.FileName),engineHash=ViaLocalStatusIpc.BinaryHash(CompanionPath);
                    var ticket=new Dictionary<string,string>(proposedTicket,StringComparer.Ordinal);
                    var claimed=new Dictionary<string,string>(clientWindow,StringComparer.Ordinal);
                    if(ticket.Count!=5||new[]{"ticket_id","mission","url","issued_unix_ms","expires_unix_ms"}.Any(n=>!ticket.ContainsKey(n))||
                        !ViaObservationWindow.ValidTicketInterval(ticket)||
                        !LocalObservationSession.Matches(ticket["mission"],ticket["url"],clientHash,nativeHash,engineHash,sid,session,engine.Id,engineCreated,revision))return ViaObservationExchangeResult.Unbound();
                    // The actual target is captured from Win32 here, not
                    // copied out of the incoming message. Both retained
                    // snapshots must match before the existing lane admits it.
                    var retained=ViaObservationWindow.CaptureForeground(session);
                    if(!ViaObservationWindow.MatchesIdentity(claimed,retained)||
                        !ViaLocalStatusIpc.ObservationClientStillMatches(pipe,peer,peerCreated,sid,session,clientHash))return ViaObservationExchangeResult.Unbound();
                    var result=ReadLocalObservationPreview(peer,ticket,retained,revision,request);
                    if(!ViaObservationExchangeResult.MatchesExchange(result,ticket,revision,desktop.Id,desktop.StartTime.ToUniversalTime().ToFileTimeUtc(),engine.Id,engineCreated)||
                        !ViaLocalStatusIpc.ObservationClientStillMatches(pipe,peer,peerCreated,sid,session,clientHash))return ViaObservationExchangeResult.Unbound();
                    if(result.Outcome==ViaObservationExchangeResult.PartialPreviewDrained&&
                        (!CanConfigureObservation()||!ViaObservationWindow.ValidTicketInterval(ticket)||!ViaObservationWindow.MatchesForeground(retained,session)||
                        !LocalObservationSession.Matches(ticket["mission"],ticket["url"],clientHash,
                            ViaLocalStatusIpc.BinaryHash(desktop.MainModule.FileName),ViaLocalStatusIpc.BinaryHash(CompanionPath),sid,session,engine.Id,engineCreated,revision)))
                        return ViaObservationExchangeResult.FromCompletion(result.Lease,true,null);
                    return result;
                }
            }
        } catch { return ViaObservationExchangeResult.Unbound(); }
    }

    // Called only after the dedicated handler has returned; never authorizes
    // a second read. Revocation/expiry suppresses bytes, not a proven drain.
    internal static bool MayPublishObservationPreview(ViaObservationClientRequest request,ViaObservationExchangeResult result,Process peer)
    {
        try {
            if(request==null||!request.MatchesResult(result)||peer==null||peer.HasExited||
                !CanConfigureObservation()||!ViaObservationWindow.ValidTicketInterval(request.Ticket))return false;
            using(var desktop=Process.GetCurrentProcess())using(var owner=System.Security.Principal.WindowsIdentity.GetCurrent()) {
                Process engine=CompanionProcess;
                if(engine==null||engine.HasExited||!request.MatchesGeneration(desktop.Id,desktop.StartTime.ToUniversalTime().ToFileTimeUtc(),
                    engine.Id,engine.StartTime.ToUniversalTime().ToFileTimeUtc()))return false;
                string sid=owner.User.Value;
                int session=desktop.SessionId;
                return peer.SessionId==session&&engine.SessionId==session&&ViaLocalStatusIpc.ProcessSid(peer)==sid&&
                    ViaLocalStatusIpc.ProcessSid(engine)==sid&&ViaObservationWindow.MatchesForeground(request.Window,session)&&
                    LocalObservationSession.Matches(result.Lease.Mission,result.Lease.Url,ViaLocalStatusIpc.BinaryHash(peer.MainModule.FileName),
                        ViaLocalStatusIpc.BinaryHash(desktop.MainModule.FileName),ViaLocalStatusIpc.BinaryHash(CompanionPath),sid,
                        session,engine.Id,request.EngineCreated,result.Lease.ScopeRevision);
            }
        }catch{return false;}
    }

    static bool CanConfigureObservation()
    {
        try {
            if(Exiting||!Environment.UserInteractive)return false;
            // Do not reload or mutate the live remote configuration/token
            // from a read-only peer handler.
            var config=new JavaScriptSerializer().Deserialize<Dictionary<string,object>>(File.ReadAllText(ConfigPath,Encoding.UTF8));
            if(config==null||!config.ContainsKey("remote_access_enabled")||!(config["remote_access_enabled"] is bool)||(bool)config["remote_access_enabled"])return false;
            try {File.GetAttributes(SignedControlGrantPath);return false;}catch(FileNotFoundException){}
            using(var current=Process.GetCurrentProcess())return current.SessionId>0&&CompanionRunning()&&CompanionProcess.SessionId==current.SessionId;
        }catch{return false;}
    }
    static void ConfigureLocalObservationSession()
    {
        if(!CanConfigureObservation())throw new InvalidOperationException("VIA_OBSERVATION_LOCAL_SETUP_UNAVAILABLE");
        if(!LocalObservationSession.EnsureRevocationEvents())throw new InvalidOperationException("VIA_OBSERVATION_REVOCATION_EVENTS_UNAVAILABLE");
        long setupRevision=LocalObservationSession.Revision;
        using(var picker=new OpenFileDialog{Title="Sélectionner le binaire LITE approuvé",Filter="Exécutable Windows (*.exe)|*.exe",CheckFileExists=true,Multiselect=false}) {
            if(picker.ShowDialog()!=DialogResult.OK)return;
            string client=ViaLocalStatusIpc.BinaryHash(picker.FileName);
            using(var form=new Form{Text="VIA LITE — lecture locale uniquement",StartPosition=FormStartPosition.CenterScreen,Width=740,Height=310,FormBorderStyle=FormBorderStyle.FixedDialog,MaximizeBox=false,MinimizeBox=false}) {
                var layout=new TableLayoutPanel{Dock=DockStyle.Fill,ColumnCount=1,RowCount=8,Padding=new Padding(12)};
                form.Controls.Add(layout);
                var missions=new[]{"COMPANION","MEL_MAX","VIA_ONE"};
                var editors=new Dictionary<string,TextBox>(StringComparer.Ordinal);
                foreach(var mission in missions) {
                    layout.Controls.Add(new Label{Text=mission+" — URL ChatGPT exacte",AutoSize=true});
                    var field=new TextBox{Dock=DockStyle.Top};editors.Add(mission,field);layout.Controls.Add(field);
                }
                layout.Controls.Add(new Label{Text="Session de lecture seulement (60 min maximum). Aucun envoi, clic, relance ni droit distant.",AutoSize=true});
                var buttons=new FlowLayoutPanel{Dock=DockStyle.Fill,FlowDirection=FlowDirection.RightToLeft};
                var cancel=new Button{Text="Annuler",DialogResult=DialogResult.Cancel,AutoSize=true};
                var approve=new Button{Text="Autoriser la lecture locale",DialogResult=DialogResult.OK,AutoSize=true};
                buttons.Controls.Add(cancel);buttons.Controls.Add(approve);layout.Controls.Add(buttons);form.CancelButton=cancel;
                if(form.ShowDialog()!=DialogResult.OK)return;
                var urls=new Dictionary<string,string>(StringComparer.Ordinal);
                foreach(var item in editors)if(!String.IsNullOrEmpty(item.Value.Text))urls.Add(item.Key,item.Value.Text);
                if(!CanConfigureObservation()||ViaLocalStatusIpc.BinaryHash(picker.FileName)!=client)throw new InvalidOperationException("VIA_OBSERVATION_SETUP_CHANGED");
                using(var current=Process.GetCurrentProcess())using(var owner=System.Security.Principal.WindowsIdentity.GetCurrent()) {
                    Process engine=CompanionProcess;
                    if(engine==null||engine.HasExited)throw new InvalidOperationException("VIA_OBSERVATION_ENGINE_CHANGED");
                    int enginePid=engine.Id;long engineCreated=engine.StartTime.ToUniversalTime().ToFileTimeUtc();
                    long desktopCreated=current.StartTime.ToUniversalTime().ToFileTimeUtc();
                    string desktopPath=current.MainModule.FileName;
                    string enginePath=CompanionPath;
                    string desktopHash=ViaLocalStatusIpc.BinaryHash(desktopPath);
                    string engineHash=ViaLocalStatusIpc.BinaryHash(enginePath);
                    long approvedRevision=LocalObservationSession.OpenReadOnly(urls,client,desktopHash,
                        engineHash,owner.User.Value,current.SessionId,enginePid,engineCreated,setupRevision);
                    try {
                        if(!CanConfigureObservation()||engine.HasExited||CompanionProcess!=engine)throw new InvalidOperationException("VIA_OBSERVATION_ENGINE_CHANGED");
                        ViaObservationClientListener.Start(LocalObservationSession,approvedRevision,owner.User.Value);
                        ShowLocalObservationReferences(urls,approvedRevision,current.Id,desktopCreated,enginePid,engineCreated,
                            desktopPath,desktopHash,enginePath,engineHash,client);
                    }catch {
                        LocalObservationSession.TryRevokeRevision(approvedRevision);
                        throw;
                    }
                }
            }
        }
    }

    // Attended handoff only. The block contains observed references, not an
    // approval, a ticket or an action. LITE still requires independent release
    // pins, exact live peer verification, and the owner's explicit OUI.
    static void ShowLocalObservationReferences(Dictionary<string,string> urls,long revision,int desktopPid,long desktopCreated,
        int enginePid,long engineCreated,string desktopPath,string desktopHash,string enginePath,string engineHash,string clientHash)
    {
        var inv=System.Globalization.CultureInfo.InvariantCulture;
        var missions=new[]{"COMPANION","MEL_MAX","VIA_ONE"};
        var blocks=new Dictionary<string,string>(StringComparer.Ordinal);
        for(int i=0;i<missions.Length;i++) {
            string url;
            if(!urls.TryGetValue(missions[i],out url))continue;
            var fields=new[]{(i+1).ToString(inv),url,revision.ToString(inv),desktopPid.ToString(inv),
                desktopCreated.ToString(inv),enginePid.ToString(inv),engineCreated.ToString(inv),
                desktopPath,desktopHash,enginePath,engineHash,clientHash};
            if(fields.Any(x=>String.IsNullOrEmpty(x)||x.IndexOfAny(new[]{'\r','\n','\0'})>=0))
                throw new InvalidOperationException("VIA_OBSERVATION_HANDOFF_INVALID");
            blocks.Add(missions[i],String.Join("\r\n",fields)+"\r\n");
        }
        if(blocks.Count!=urls.Count||blocks.Count==0)throw new InvalidOperationException("VIA_OBSERVATION_HANDOFF_INVALID");
        using(var form=new Form{Text="VIA LITE — références de lecture",StartPosition=FormStartPosition.CenterScreen,
            Width=820,Height=530,MinimizeBox=false,MaximizeBox=false,FormBorderStyle=FormBorderStyle.FixedDialog})
        using(var referenceTimer=new System.Windows.Forms.Timer{Interval=1000}) {
            var layout=new TableLayoutPanel{Dock=DockStyle.Fill,ColumnCount=1,RowCount=5,Padding=new Padding(12)};
            layout.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            layout.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            layout.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            layout.RowStyles.Add(new RowStyle(SizeType.Percent,100));
            layout.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            form.Controls.Add(layout);
            layout.Controls.Add(new Label{AutoSize=true,MaximumSize=new Size(770,0),
                Text="Lecture locale uniquement, 60 min maximum. Comparer les empreintes avec les versions signées approuvées indépendamment. Sélectionner la mission, copier les 12 lignes dans LITE et confirmer séparément. Ces références ne donnent aucun droit d'action."});
            var status=new Label{AutoSize=true};
            layout.Controls.Add(status);
            var select=new ComboBox{Dock=DockStyle.Top,DropDownStyle=ComboBoxStyle.DropDownList};
            layout.Controls.Add(select);
            var reference=new TextBox{Dock=DockStyle.Fill,Multiline=true,ReadOnly=true,ScrollBars=ScrollBars.Both,WordWrap=false};
            layout.Controls.Add(reference);
            // Presentation follows the exact approved generation. It cannot
            // renew a lease, revoke a newer lease, or authorize a read.
            Func<bool> refreshReferences=delegate {
                int remaining=LocalObservationSession.RemainingListenerMilliseconds(revision);
                if(remaining<=0) {
                    referenceTimer.Stop();
                    select.Enabled=false;
                    reference.Clear();
                    reference.Enabled=false;
                    status.Text="Session expirée ou révoquée — fermer ce dialogue.";
                    return false;
                }
                int seconds=(remaining+999)/1000;
                status.Text=String.Format(inv,"Références disponibles : {0:00}:{1:00} restantes (lecture locale uniquement).",seconds/60,seconds%60);
                return true;
            };
            select.SelectedIndexChanged+=delegate {
                if(!refreshReferences())return;
                string key=select.SelectedItem as string;
                reference.Text=key!=null&&blocks.ContainsKey(key)?blocks[key]:String.Empty;
            };
            referenceTimer.Tick+=delegate {refreshReferences();};
            foreach(var mission in missions)if(blocks.ContainsKey(mission))select.Items.Add(mission);
            if(select.Items.Count>0)select.SelectedIndex=0;
            var close=new Button{Text="Fermer",DialogResult=DialogResult.OK,AutoSize=true};
            layout.Controls.Add(close);form.AcceptButton=close;form.CancelButton=close;
            form.Shown+=delegate {if(refreshReferences())referenceTimer.Start();};
            form.FormClosed+=delegate {referenceTimer.Stop();};
            form.ShowDialog();
        }
    }

    public static void BuildTray()
    {
        Tray = new NotifyIcon(); Tray.Icon = MakeIcon(); Tray.Text = "MEL Companion"; Tray.Visible = true;
        var menu = new ContextMenuStrip(); menu.BackColor = Panel; menu.ForeColor = Text; menu.Font = new Font("Segoe UI", 10);
        var open = menu.Items.Add("Ouvrir MEL"); var show = menu.Items.Add("Afficher le compagnon");
        var permissions = menu.Items.Add("Autorisations");
        var localObservation = menu.Items.Add("LITE — configurer une session de lecture locale");
        var revokeObservation = menu.Items.Add("LITE — révoquer la session de lecture locale");
        var centralPermissions = menu.Items.Add("Permission Center — droits centraux");
        var webPermissions = menu.Items.Add("Permission Center — interface web");
        menu.Items.Add("-"); var quit = menu.Items.Add("Quitter MEL Companion");
        open.Click += delegate { OpenMel(); }; show.Click += delegate { ShowMain(); };
        permissions.Click += delegate { using (var form = new PermissionsForm()) form.ShowDialog(); };
        localObservation.Click += delegate {
            try { ConfigureLocalObservationSession(); }
            catch(Exception ex) {
                string reason=ex.Message=="VIA_OBSERVATION_LOCAL_SETUP_UNAVAILABLE"?"La lecture LITE exige une session Windows interactive, un moteur local actif et aucune autorisation de contrôle distant active. Le contrôle distant existant n’a pas été modifié.":
                    ex.Message=="VIA_OBSERVATION_REVOCATION_EVENTS_UNAVAILABLE"?"Les événements Windows nécessaires à la révocation de la session sont indisponibles.":ex.GetType().Name;
                MessageBox.Show("Session de lecture refusée : "+reason,"VIA LITE",MessageBoxButtons.OK,MessageBoxIcon.Warning);
            }
        };
        revokeObservation.Click += delegate { LocalObservationSession.Revoke(); };

        centralPermissions.Click += delegate { using(var form=new BrokerPermissionsForm()) form.ShowDialog(); };
        webPermissions.Click += delegate { OpenPermissionCenter(); };
        quit.Click += delegate { Exit(); };
        Tray.ContextMenuStrip = menu;
        Tray.MouseClick += delegate(object s, MouseEventArgs e) { if (e.Button == MouseButtons.Left) ShowMain(); };
        Tray.DoubleClick += delegate { OpenMel(); };
    }

    public static void ShowMain()
    {
        if (Main == null || Main.IsDisposed) Main = new MainForm();
        if (!Main.Visible) Main.Show();
        if (Main.WindowState == FormWindowState.Minimized) Main.WindowState = FormWindowState.Normal;
        Main.BringToFront(); Main.Activate();
    }

    public static void Exit()
    {
        Exiting = true;
        if (Tray != null) { Tray.Visible = false; Tray.Dispose(); }
        try { if (HotKey != null) { HotKey.Dispose(); HotKey = null; } } catch { }
        StopCompanionTree();
        Application.Exit();
    }

    public static void Uninstall()
    {
        if (MessageBox.Show("Retirer MEL Companion de cet ordinateur ?", "MEL Companion", MessageBoxButtons.YesNo, MessageBoxIcon.Warning) != DialogResult.Yes) return;
        ConfigureStartup(false); Exiting = true; if (Tray != null) Tray.Visible = false;
        StopCompanionTree();
        var cmd = Path.Combine(Path.GetTempPath(), "mel-remove-" + Guid.NewGuid().ToString("N") + ".cmd");
        File.WriteAllText(cmd, "@echo off\r\ntimeout /t 2 /nobreak >nul\r\nrmdir /s /q \"" + MelDir + "\"\r\ndel \"%~f0\"\r\n", Encoding.ASCII);
        Process.Start(new ProcessStartInfo(cmd){UseShellExecute=true,WindowStyle=ProcessWindowStyle.Hidden}); Application.Exit();
    }
}

// MEL Techno face is generated entirely with GDI+ above: no external logo asset is required.
class MelCard : Panel
{
    public Color Accent = MelApp.Cyan;
    public int Radius = 22;
    public MelCard()
    {
        DoubleBuffered = true;
        BackColor = Color.Transparent;
        Resize += delegate { ApplyRegion(); };
    }
    void ApplyRegion()
    {
        if (Width <= 0 || Height <= 0) return;
        using (var path = Rounded(new Rectangle(0,0,Width,Height), Radius))
            Region = new Region(path);
    }
    static System.Drawing.Drawing2D.GraphicsPath Rounded(Rectangle r, int radius)
    {
        var path = new System.Drawing.Drawing2D.GraphicsPath();
        int d = Math.Max(2, radius * 2);
        path.AddArc(r.Left, r.Top, d, d, 180, 90);
        path.AddArc(r.Right-d, r.Top, d, d, 270, 90);
        path.AddArc(r.Right-d, r.Bottom-d, d, d, 0, 90);
        path.AddArc(r.Left, r.Bottom-d, d, d, 90, 90);
        path.CloseFigure();
        return path;
    }
    protected override void OnPaintBackground(PaintEventArgs e)
    {
        e.Graphics.SmoothingMode = System.Drawing.Drawing2D.SmoothingMode.AntiAlias;
        using (var path = Rounded(new Rectangle(0,0,Width-1,Height-1), Radius))
        using (var fill = new SolidBrush(Color.FromArgb(232,13,24,45)))
        using (var border = new Pen(Color.FromArgb(90,Accent),1f))
        {
            e.Graphics.FillPath(fill,path);
            e.Graphics.DrawPath(border,path);
        }
        using (var top = new Pen(Color.FromArgb(155,Accent),2f))
            e.Graphics.DrawLine(top, Radius, 1, Math.Max(Radius,Width-Radius), 1);
    }
}

class MelRoundedButton : Button
{
    public bool Primary;
    bool hover;
    public MelRoundedButton()
    {
        FlatStyle = FlatStyle.Flat;
        FlatAppearance.BorderSize = 0;
        UseCompatibleTextRendering = false;
        DoubleBuffered = true;
        MouseEnter += delegate { hover=true; Invalidate(); };
        MouseLeave += delegate { hover=false; Invalidate(); };
    }
    protected override void OnPaint(PaintEventArgs e)
    {
        e.Graphics.SmoothingMode = System.Drawing.Drawing2D.SmoothingMode.AntiAlias;
        var r = new Rectangle(0,0,Width-1,Height-1);
        using (var path = new System.Drawing.Drawing2D.GraphicsPath())
        {
            int radius = Math.Min(15, Height/2);
            int d = radius*2;
            path.AddArc(r.Left,r.Top,d,d,180,90);
            path.AddArc(r.Right-d,r.Top,d,d,270,90);
            path.AddArc(r.Right-d,r.Bottom-d,d,d,0,90);
            path.AddArc(r.Left,r.Bottom-d,d,d,90,90);
            path.CloseFigure();
            Color bg = Primary
                ? (hover ? Color.FromArgb(94,238,255) : MelApp.Cyan)
                : (hover ? Color.FromArgb(31,51,79) : Color.FromArgb(18,33,58));
            using (var fill = new SolidBrush(bg)) e.Graphics.FillPath(fill,path);
            using (var pen = new Pen(Primary ? Color.FromArgb(130,255,255,255) : MelApp.Line,1f))
                e.Graphics.DrawPath(pen,path);
        }
        TextRenderer.DrawText(e.Graphics, Text, Font, ClientRectangle, ForeColor,
            TextFormatFlags.HorizontalCenter | TextFormatFlags.VerticalCenter | TextFormatFlags.EndEllipsis);
    }
}

class MelPill : Label
{
    public Color PillColor = MelApp.Cyan;
    public MelPill()
    {
        BackColor = Color.Transparent;
        AutoEllipsis = true;
    }
    protected override void OnPaint(PaintEventArgs e)
    {
        e.Graphics.SmoothingMode = System.Drawing.Drawing2D.SmoothingMode.AntiAlias;
        var r = new Rectangle(0,0,Width-1,Height-1);
        using (var path = new System.Drawing.Drawing2D.GraphicsPath())
        {
            int radius = Math.Min(12, Height/2);
            int d=radius*2;
            path.AddArc(r.Left,r.Top,d,d,180,90);
            path.AddArc(r.Right-d,r.Top,d,d,270,90);
            path.AddArc(r.Right-d,r.Bottom-d,d,d,0,90);
            path.AddArc(r.Left,r.Bottom-d,d,d,90,90);
            path.CloseFigure();
            using (var fill = new SolidBrush(Color.FromArgb(36,PillColor))) e.Graphics.FillPath(fill,path);
            using (var pen = new Pen(Color.FromArgb(120,PillColor),1f)) e.Graphics.DrawPath(pen,path);
        }
        TextRenderer.DrawText(e.Graphics, Text, Font, ClientRectangle, ForeColor,
            TextFormatFlags.HorizontalCenter | TextFormatFlags.VerticalCenter | TextFormatFlags.EndEllipsis);
    }
}

class HotKeyWindow : NativeWindow, IDisposable
{
    const int WM_HOTKEY = 0x0312;
    const int HOTKEY_ID = 0x4D45;
    const uint MOD_ALT = 0x0001;
    const uint MOD_CONTROL = 0x0002;
    const uint VK_M = 0x4D;

    [DllImport("user32.dll", SetLastError=true)]
    static extern bool RegisterHotKey(IntPtr hWnd, int id, uint fsModifiers, uint vk);

    [DllImport("user32.dll", SetLastError=true)]
    static extern bool UnregisterHotKey(IntPtr hWnd, int id);

    public bool Registered { get; private set; }

    public HotKeyWindow()
    {
        CreateHandle(new CreateParams());
        Registered = RegisterHotKey(Handle, HOTKEY_ID, MOD_CONTROL | MOD_ALT, VK_M);
    }

    protected override void WndProc(ref Message message)
    {
        if (message.Msg == WM_HOTKEY && message.WParam.ToInt32() == HOTKEY_ID)
        {
            MelApp.ShowMain();
            return;
        }
        base.WndProc(ref message);
    }

    public void Dispose()
    {
        if (Registered)
        {
            try { UnregisterHotKey(Handle, HOTKEY_ID); } catch { }
            Registered = false;
        }
        try { DestroyHandle(); } catch { }
    }
}

class SetupForm : Form
{
    TextBox server = new TextBox(), user = new TextBox(), pass = new TextBox();
    CheckBox startup = new CheckBox(); Label status;

    public SetupForm()
    {
        Text = "MEL Techno Companion — installation"; ClientSize = new Size(800, 560);
        StartPosition = FormStartPosition.CenterScreen; FormBorderStyle = FormBorderStyle.FixedDialog;
        MaximizeBox = false; BackColor = MelApp.Bg; ForeColor = MelApp.Text;
        AutoScaleMode = AutoScaleMode.None; Font = new Font("Segoe UI", 9f, FontStyle.Regular);
        DoubleBuffered = true;
        Paint += delegate(object s, PaintEventArgs e){ MelApp.PaintBackdrop(e.Graphics, ClientSize.Width, ClientSize.Height); };

        Controls.Add(MelApp.MelFace(32,24,96));
        Controls.Add(MelApp.Label("MEL TECHNO",148,30,300,36,18,MelApp.Cyan,FontStyle.Bold));
        Controls.Add(MelApp.Label("COMPAGNON // WINDOWS",148,66,320,26,10.5f,MelApp.Text,FontStyle.Bold));
        Controls.Add(MelApp.Label("Connexion locale sécurisée au même écosystème que MEL Mobile et MINI.",148,92,560,22,9,MelApp.Muted,FontStyle.Regular));
        Controls.Add(MelApp.Pill("LIAISON SÉCURISÉE",610,38,150,26,MelApp.Violet));

        var p = MelApp.Card(38,142,724,300,MelApp.Cyan); Controls.Add(p);
        p.Controls.Add(MelApp.Label("APPAIRAGE MEL",26,20,220,26,10,MelApp.Cyan,FontStyle.Bold));
        p.Controls.Add(MelApp.Label("Associe ce PC à ton compte MEL. Les identifiants ne sont jamais conservés.",26,48,650,24,9,MelApp.Muted,FontStyle.Regular));
        p.Controls.Add(MelApp.Label("Adresse MEL",26,88,180,22,9,MelApp.Muted,FontStyle.Regular));
        server.SetBounds(26,112,672,34); server.Text = MelApp.DefaultServer; MelApp.StyleTextBox(server); p.Controls.Add(server);
        p.Controls.Add(MelApp.Label("Utilisateur",26,158,180,22,9,MelApp.Muted,FontStyle.Regular));
        user.SetBounds(26,182,315,34); user.Text = "adrien"; MelApp.StyleTextBox(user); p.Controls.Add(user);
        p.Controls.Add(MelApp.Label("Mot de passe",383,158,180,22,9,MelApp.Muted,FontStyle.Regular));
        pass.SetBounds(383,182,315,34); pass.UseSystemPasswordChar = true; MelApp.StyleTextBox(pass); p.Controls.Add(pass);
        startup.Text = "Lancer MEL Companion avec Windows"; startup.Checked = true;
        startup.ForeColor = MelApp.Text; startup.BackColor = Color.Transparent; startup.AutoSize = true; startup.SetBounds(26,244,350,30); p.Controls.Add(startup);

        status = MelApp.Label("Prêt à appairer ce PC.",42,466,480,30,9.5f,MelApp.Muted,FontStyle.Bold); Controls.Add(status);
        var quit = MelApp.TechButton("ANNULER",548,462,98,40,false); quit.Click += delegate { Close(); }; Controls.Add(quit);
        var go = MelApp.TechButton("CONNECTER",658,462,104,40,true); go.Click += Connect; Controls.Add(go); AcceptButton = go;
        // Layout is in 100 % pixels: grow everything with Windows display scaling.
        float k = MelApp.DpiScale(); if (k > 1f) Scale(new SizeF(k, k));
    }

    void Connect(object sender, EventArgs e)
    {
        if (pass.Text.Length == 0) { status.Text="Mot de passe requis."; status.ForeColor=MelApp.Red; return; }
        status.Text="Appairage sécurisé en cours…"; status.ForeColor=MelApp.Cyan; Refresh();
        string err;
        if (!MelApp.Pair(server.Text, user.Text.Trim().Length>0?user.Text.Trim():"adrien", pass.Text, out err))
        { pass.Text=""; status.Text="Échec : " + err; status.ForeColor=MelApp.Red; return; }
        pass.Text=""; MelApp.InstallFiles(startup.Checked); status.Text="Ordinateur connecté ✓"; status.ForeColor=MelApp.Green; Refresh();
        Thread.Sleep(450); DialogResult=DialogResult.OK; Close();
    }
}

class PermissionsForm : Form
{
    readonly List<CheckBox> appBoxes = new List<CheckBox>();
    readonly List<CheckBox> pathBoxes = new List<CheckBox>();
    CheckBox remoteAccess;
    CheckBox signedControl;
    CheckBox installedApps;
    CheckBox allLocalPaths;
    CheckBox generalAccess;
    bool syncingGeneralAccess;
    CheckBox localCompute;
    CheckBox gpuCompute;
    ComboBox computeProfile;
    readonly string[] paths = MelApp.PermissionPaths();
    readonly Color ink = MelApp.Text;
    readonly Color muted = MelApp.Muted;

    Label Caption(string value, float size, bool strong)
    {
        return new Label { Text=value, Dock=DockStyle.Top, Height=strong?42:34,
            ForeColor=strong?ink:muted, BackColor=Color.Transparent,
            Font=new Font("Segoe UI",size,strong?FontStyle.Bold:FontStyle.Regular),
            AutoEllipsis=false, TextAlign=ContentAlignment.MiddleLeft };
    }
    Panel Section(string title, int height)
    {
        var section=new Panel { Dock=DockStyle.Top, Height=height, BackColor=MelApp.Panel, Padding=new Padding(18,12,18,8) };
        var head=Caption(title,11,true);head.Dock=DockStyle.Top;
        section.Controls.Add(head);
        return section;
    }
    public PermissionsForm()
    {
        Text="MEL Companion — Autorisations";
        ClientSize=new Size(820,700);
        MinimumSize=new Size(690,580);
        StartPosition=FormStartPosition.CenterParent;
        AutoScaleMode=AutoScaleMode.None;
        Font=new Font("Segoe UI",10f);
        BackColor=MelApp.Bg;
        ForeColor=ink;

        var footer=new Panel { Dock=DockStyle.Bottom,Height=112,Padding=new Padding(22,12,22,12),
            BackColor=MelApp.Bg };
        var note=new Label { Text="Appliquer enregistre votre consentement local. STOP permet de le révoquer.",
            Dock=DockStyle.Top,Height=34,ForeColor=muted,Font=new Font("Segoe UI",9f),
            TextAlign=ContentAlignment.MiddleLeft };
        footer.Controls.Add(note);
        var actions=new FlowLayoutPanel { Dock=DockStyle.Bottom, Height=52,
            FlowDirection=FlowDirection.RightToLeft,WrapContents=false };
        var save=new Button {Text="Appliquer",Width=145,Height=42,Font=new Font("Segoe UI",10f),
            FlatStyle=FlatStyle.Flat,BackColor=MelApp.Cyan,ForeColor=Color.FromArgb(3,18,27)};
        save.Click+=Apply; actions.Controls.Add(save);
        var central=new Button {Text="Droits centralisés",Width=165,Height=42,Font=new Font("Segoe UI",10f),
            FlatStyle=FlatStyle.Flat,BackColor=MelApp.Glass,ForeColor=MelApp.Text};
        central.Click+=delegate { using(var dlg=new BrokerPermissionsForm()) dlg.ShowDialog(this); };
        actions.Controls.Add(central);
        var cancel=new Button {Text="Annuler",Width=125,Height=42,Font=new Font("Segoe UI",10f),
            FlatStyle=FlatStyle.Flat,BackColor=MelApp.Glass,ForeColor=MelApp.Text};
        cancel.Click+=delegate{Close();}; actions.Controls.Add(cancel);
        footer.Controls.Add(actions);
        Controls.Add(footer);

        // Avoid AutoSize FlowLayoutPanel + Dock Fill: WinForms can collapse its
        // content to zero height before layout, leaving an empty dialog.
        var scroll=new Panel {Dock=DockStyle.Fill,AutoScroll=true,BackColor=MelApp.Bg};
        Controls.Add(scroll);
        // Explicitly place the scroll area above the footer.
        scroll.BringToFront();
        footer.BringToFront();
        var content=new Panel {Location=new Point(0,0),Width=scroll.ClientSize.Width,Height=630,
            BackColor=MelApp.Bg};
        scroll.Controls.Add(content);
        var header=Caption("Autorisations locales",15,true);
        header.Dock=DockStyle.None;header.SetBounds(22,18,700,50);content.Controls.Add(header);
        generalAccess=new CheckBox {
            Text="Accès général permanent (PowerShell nécessite toujours sa propre autorisation)",
            Font=new Font("Segoe UI",10f,FontStyle.Bold),ForeColor=ink,AutoSize=false,
            Size=new Size(740,52),Location=new Point(24,70)
        };
        content.Controls.Add(generalAccess);

        var currentApps=MelApp.ConfigList("allowed_apps");
        var currentPaths=MelApp.ConfigList("allowed_paths");
        var appsTitle=Caption("APPLICATIONS",11,true);
        appsTitle.Dock=DockStyle.None;appsTitle.SetBounds(22,126,650,38);content.Controls.Add(appsTitle);
        for(int i=0;i<MelApp.PermissionApps.Length;i++)
        {
            int column=i<4?0:1, row=i<4?i:i-4;
            var cb=new CheckBox {Text=MelApp.PermissionAppLabels[i],Tag=MelApp.PermissionApps[i],
                Checked=MelApp.ContainsIgnoreCase(currentApps,MelApp.PermissionApps[i]),
                Font=new Font("Segoe UI",10f),ForeColor=ink,AutoSize=false,
                Size=new Size(320,38),Location=new Point(24+column*350,176+row*48)};
            content.Controls.Add(cb);appBoxes.Add(cb);
        }
        int pathHeadingY=755;
        installedApps=new CheckBox {
            Text="Applications du catalogue Windows (PowerShell reste soumis à sa case dédiée)" +
                (MelApp.ConfigBool("remote_access_enabled") && MelApp.ConfigBool("allow_installed_apps") &&
                    MelApp.HasCatalogControlGrant() ? " — autorisation enregistrée" : " — pilotage général non autorisé"),
            Checked=MelApp.ConfigBool("allow_installed_apps"),
            Font=new Font("Segoe UI",10f),ForeColor=ink,AutoSize=false,
            Size=new Size(740,52),Location=new Point(24,366)
        };
        content.Controls.Add(installedApps);
        remoteAccess=new CheckBox {
            Text="Autoriser MEL à accéder à ce PC en mon absence (écran, commandes, fichiers, processus)",
            Checked=MelApp.ConfigBool("remote_access_enabled"),
            Font=new Font("Segoe UI",10f,FontStyle.Bold),ForeColor=ink,AutoSize=false,
            Size=new Size(740,52),Location=new Point(24,424)
        };
        content.Controls.Add(remoteAccess);
        signedControl=new CheckBox {
            Text="Pilotage sans confirmation des applications autorisées et de la barre des tâches, jusqu’à révocation",
            Checked=remoteAccess.Checked && MelApp.HasSignedControlGrant(true),
            Enabled=remoteAccess.Checked,
            Font=new Font("Segoe UI",10f),ForeColor=ink,AutoSize=false,
            Size=new Size(740,52),Location=new Point(24,478)
        };
        content.Controls.Add(signedControl);
        remoteAccess.CheckedChanged+=delegate {
            signedControl.Enabled=remoteAccess.Checked;
            if (!remoteAccess.Checked) signedControl.Checked=false;
        };
        localCompute=new CheckBox {
            Text="Autoriser MEL a utiliser le calcul local de ce PC (facultatif)",
            Checked=MelApp.ConfigBool("local_compute_enabled"),
            Font=new Font("Segoe UI",10f,FontStyle.Bold),ForeColor=ink,AutoSize=false,
            Size=new Size(740,48),Location=new Point(24,537)
        };
        content.Controls.Add(localCompute);
        var computeLabel=Caption("Profil de charge cible : non encore applique aux ressources Windows",9,false);
        computeLabel.Dock=DockStyle.None;computeLabel.SetBounds(24,587,720,31);
        content.Controls.Add(computeLabel);
        computeProfile=new ComboBox {
            DropDownStyle=ComboBoxStyle.DropDownList,
            Font=new Font("Segoe UI",10f),Location=new Point(24,623),Width=250
        };
        computeProfile.Items.AddRange(new object[]{"Leger (CPU cible 15%)","Equilibre (CPU cible 35%)","Performances (CPU cible 60%)"});
        var savedProfile=MelApp.ConfigString("local_compute_profile");
        computeProfile.SelectedIndex=savedProfile=="balanced"?1:savedProfile=="performance"?2:0;
        content.Controls.Add(computeProfile);
        gpuCompute=new CheckBox {
            Text="Autoriser aussi le GPU (couches limitees, pas un plafond % garanti)",
            Checked=MelApp.ConfigBool("local_compute_gpu_enabled"),
            Font=new Font("Segoe UI",10f,FontStyle.Bold),ForeColor=ink,AutoSize=false,
            Size=new Size(740,48),Location=new Point(24,670),
            Enabled=localCompute.Checked
        };
        content.Controls.Add(gpuCompute);
        localCompute.CheckedChanged+=delegate {gpuCompute.Enabled=localCompute.Checked;};

        var folderTitle=Caption("DOSSIERS",11,true);
        folderTitle.Dock=DockStyle.None;folderTitle.SetBounds(22,pathHeadingY,650,40);
        content.Controls.Add(folderTitle);
        allLocalPaths=new CheckBox {
            Text="Tous les disques locaux et amovibles (fichiers accessibles à mon compte Windows)",
            Checked=MelApp.ConfigBool("allow_all_local_paths"),
            Font=new Font("Segoe UI",10f),ForeColor=ink,AutoSize=false,
            Size=new Size(740,52),Location=new Point(24,pathHeadingY+42)
        };
        content.Controls.Add(allLocalPaths);
        for(int i=0;i<paths.Length;i++)
        {
            var cb=new CheckBox {Text=paths[i],Tag=paths[i],
                Checked=MelApp.ContainsIgnoreCase(currentPaths,paths[i]),
                Font=new Font("Segoe UI",9f),ForeColor=ink,AutoSize=false,
                AutoEllipsis=true,Size=new Size(725,42),
                Location=new Point(24,pathHeadingY+102+i*48)};
            content.Controls.Add(cb);pathBoxes.Add(cb);
        }
        // One explicit local selection grants the three existing permission scopes.
        // Do not infer expanded consent from a legacy remote-access switch alone.
        generalAccess.Checked=remoteAccess.Checked && signedControl.Checked &&
            MelApp.HasCatalogControlGrant() && installedApps.Checked && allLocalPaths.Checked && appBoxes.Where(cb=>!String.Equals(Convert.ToString(cb.Tag),"powershell",StringComparison.OrdinalIgnoreCase)).All(cb=>cb.Checked);
        generalAccess.CheckedChanged+=delegate {
            if(syncingGeneralAccess) return;
            syncingGeneralAccess=true;
            try {
                bool enabled=generalAccess.Checked;
                remoteAccess.Checked=enabled;
                signedControl.Checked=enabled;
                installedApps.Checked=enabled;
                allLocalPaths.Checked=enabled;
                // PowerShell is deliberately excluded from broad grants; its own checkbox is the only opt-in.
                foreach(var cb in appBoxes) if(!String.Equals(Convert.ToString(cb.Tag),"powershell",StringComparison.OrdinalIgnoreCase)) cb.Checked=enabled;
                foreach(var cb in pathBoxes) cb.Checked=enabled;
            } finally {syncingGeneralAccess=false;}
        };
        EventHandler syncGeneral=delegate {
            if(syncingGeneralAccess) return;
            syncingGeneralAccess=true;
            try {
                generalAccess.Checked=remoteAccess.Checked && signedControl.Checked &&
                    installedApps.Checked && allLocalPaths.Checked && appBoxes.Where(cb=>!String.Equals(Convert.ToString(cb.Tag),"powershell",StringComparison.OrdinalIgnoreCase)).All(cb=>cb.Checked);
            } finally {syncingGeneralAccess=false;}
        };
        remoteAccess.CheckedChanged+=syncGeneral;
        signedControl.CheckedChanged+=syncGeneral;
        installedApps.CheckedChanged+=syncGeneral;
        allLocalPaths.CheckedChanged+=syncGeneral;
        foreach(var cb in appBoxes) cb.CheckedChanged+=syncGeneral;
        content.Height=Math.Max(795,pathHeadingY+135+paths.Length*48);
        scroll.Resize+=delegate {
            content.Width=Math.Max(620,scroll.ClientSize.Width-8);
            header.Width=content.Width-44;generalAccess.Width=content.Width-48;
            appsTitle.Width=content.Width-44;folderTitle.Width=content.Width-44;
            foreach(var cb in pathBoxes)cb.Width=content.Width-48;
        };
        // Guarantee a nonzero extent and visible scroll range on first display.
        float k=MelApp.DpiScale(); if(k>1f) Scale(new SizeF(k,k));
        Shown+=delegate {scroll.AutoScrollMinSize=new Size(0,content.Height+12);};
    }
    void Apply(object sender,EventArgs e)
    {
        var apps=new List<string>();
        foreach(var cb in appBoxes)if(cb.Checked)apps.Add(Convert.ToString(cb.Tag));
        var allowedPaths=new List<string>();
        foreach(var cb in pathBoxes)if(cb.Checked)allowedPaths.Add(Convert.ToString(cb.Tag));
        try {
            if (!generalAccess.Checked && remoteAccess.Checked && ((installedApps.Checked && !MelApp.ConfigBool("allow_installed_apps")) || (allLocalPaths.Checked && !MelApp.ConfigBool("allow_all_local_paths")))) {
                if (MessageBox.Show("Cette autorisation élargit les accès de MEL aux applications et fichiers accessibles à votre compte. Vous pouvez la révoquer ici. Continuer ?", "Autorisation étendue MEL", MessageBoxButtons.YesNo, MessageBoxIcon.Warning, MessageBoxDefaultButton.Button2) != DialogResult.Yes) return;
            }
            // A legacy grant is not consent to persistent catalog control.
            if (remoteAccess.Checked && signedControl.Checked && installedApps.Checked && !MelApp.HasCatalogControlGrant())
            {
                if (MessageBox.Show("Autoriser durablement le pilotage des applications de bureau identifiées dans le catalogue Windows, y compris les futures installations ? Les outils sensibles conservent leurs restrictions. Cette autorisation est révocable dans ce panneau.", "Pilotage du catalogue Windows", MessageBoxButtons.YesNo, MessageBoxIcon.Warning, MessageBoxDefaultButton.Button2) != DialogResult.Yes) return;
            }
            // The broad installed-apps switch must not silently authorize PowerShell.
            if(installedApps.Checked) foreach(var app in MelApp.PermissionApps) if(!String.Equals(app,"powershell",StringComparison.OrdinalIgnoreCase) && !apps.Contains(app)) apps.Add(app);
            var profile=computeProfile.SelectedIndex==1?"balanced":computeProfile.SelectedIndex==2?"performance":"light";
            MelApp.SavePermissions(apps,allowedPaths,remoteAccess!=null&&remoteAccess.Checked,
                localCompute!=null&&localCompute.Checked,profile,
                gpuCompute!=null&&gpuCompute.Checked,signedControl.Checked,installedApps.Checked,allLocalPaths.Checked);
            MessageBox.Show("Autorisations appliquées. Le moteur MEL a été rechargé.",
                "MEL Companion",MessageBoxButtons.OK,MessageBoxIcon.Information);
            DialogResult=DialogResult.OK;Close();
        }catch(Exception ex) {
            MessageBox.Show("Impossible d'appliquer les autorisations : "+ex.Message,
                "MEL Companion",MessageBoxButtons.OK,MessageBoxIcon.Error);
        }
    }
}


class BrokerPermissionsForm : Form
{
    readonly ListBox grants=new ListBox(); readonly ListBox audit=new ListBox(); readonly Label status=new Label();
    const long PermanentGrantMarker = 9007199254740991L;
    readonly Button create=new Button{Text="Autoriser jusqu’à révocation",Width=220,Height=36,Enabled=false};
    readonly Button revoke=new Button{Text="Révoquer le droit sélectionné",Width=205,Height=36,Enabled=false};
    readonly ListBox devices=new ListBox();
    readonly Button bindDevice=new Button{Text="Associer ce PC",Width=145,Height=36,Enabled=false};
    readonly Button unbindDevice=new Button{Text="Révoquer association",Width=175,Height=36,Enabled=false};
    readonly List<Dictionary<string,object>> deviceRows=new List<Dictionary<string,object>>();
    string ownerUser; string ownerPassword; string viewedOwner; Uri brokerOrigin;
    readonly List<Dictionary<string,object>> rows=new List<Dictionary<string,object>>();
    Dictionary<string,object> Api(string path,string method,string body,string expectedOwner=null,string requestKey=null){
        Uri endpoint;
        if(!Uri.TryCreate(MelApp.Server,UriKind.Absolute,out endpoint)||endpoint.Scheme!=Uri.UriSchemeHttps||!String.IsNullOrEmpty(endpoint.UserInfo))
            throw new InvalidOperationException("Le Permission Broker exige une URL HTTPS.");
        var origin=new Uri(endpoint.GetLeftPart(UriPartial.Authority));
        if(brokerOrigin==null)brokerOrigin=origin;
        if(!brokerOrigin.Equals(origin))throw new InvalidOperationException("Adresse du Broker modifiée. Reconnectez-vous.");
        var req=(HttpWebRequest)WebRequest.Create(new Uri(brokerOrigin,"/api/permissions/v1"+path));
        req.Method=method;req.Timeout=15000;req.ReadWriteTimeout=15000;req.AllowAutoRedirect=false;
        ServicePointManager.SecurityProtocol=SecurityProtocolType.Tls12;
        req.Accept="application/json";req.Headers["Authorization"]="Basic "+Convert.ToBase64String(Encoding.UTF8.GetBytes(ownerUser+":"+ownerPassword));
        if(expectedOwner!=null)req.Headers["x-mel-expected-permission-owner"]=Uri.EscapeDataString(expectedOwner);
        if(requestKey!=null)req.Headers["idempotency-key"]=requestKey;
        if(body!=null){var bytes=Encoding.UTF8.GetBytes(body);req.ContentType="application/json";req.ContentLength=bytes.Length;using(var stream=req.GetRequestStream())stream.Write(bytes,0,bytes.Length);}
        using(var response=(HttpWebResponse)req.GetResponse()){
            if((int)response.StatusCode<200||(int)response.StatusCode>=300)throw new InvalidOperationException("Réponse Broker non confirmée.");
            using(var reader=new StreamReader(response.GetResponseStream()))return MelApp.Json.Deserialize<Dictionary<string,object>>(reader.ReadToEnd());
        }
    }
    string V(Dictionary<string,object> row,string key){object v;return row!=null&&row.TryGetValue(key,out v)&&v!=null?Convert.ToString(v,System.Globalization.CultureInfo.InvariantCulture):"";}
    Dictionary<string,object> Obj(Dictionary<string,object> row,string key){object v;return row!=null&&row.TryGetValue(key,out v)?v as Dictionary<string,object>:null;}
    bool Ok(Dictionary<string,object> row){object v;return row!=null&&row.TryGetValue("ok",out v)&&v is bool&&(bool)v;}
    bool IsPermanent(Dictionary<string,object> row){object v;long expiry;return row!=null&&row.TryGetValue("until_revoked",out v)&&v is bool&&(bool)v&&Int64.TryParse(V(row,"expires_at"),out expiry)&&expiry==PermanentGrantMarker;}
    string GrantDuration(Dictionary<string,object> row){
        if(IsPermanent(row))return "jusqu’à révocation";
        long expiry;if(!Int64.TryParse(V(row,"expires_at"),out expiry))return "durée inconnue";
        try{return "expire "+new DateTime(1970,1,1,0,0,0,DateTimeKind.Utc).AddMilliseconds(expiry).ToLocalTime().ToString("dd/MM/yyyy HH:mm");}catch{return "durée non vérifiée";}
    }
    List<Dictionary<string,object>> Items(Dictionary<string,object> row,string key){
        object value;if(!Ok(row)||!row.TryGetValue(key,out value)||value==null||value is string||!(value is System.Collections.IEnumerable))throw new InvalidOperationException("Inventaire Broker non confirmé.");
        var result=new List<Dictionary<string,object>>();
        foreach(var item in (System.Collections.IEnumerable)value){var entry=item as Dictionary<string,object>;if(entry==null)throw new InvalidOperationException("Entrée Broker invalide.");result.Add(entry);}
        return result;
    }
    string Identity(){var identity=Api("/health","GET",null);var owner=V(identity,"owner");if(!Ok(identity)||V(identity,"schema")!="mel.permission-broker/v1"||V(identity,"storage")!="D1"||String.IsNullOrEmpty(owner))throw new InvalidOperationException("Identité Broker non vérifiée.");return owner;}
    void RequireOwner(string owner){if(String.IsNullOrEmpty(owner)||Identity()!=owner)throw new InvalidOperationException("Propriétaire modifié. Actualisez le centre.");}
    void ClearView(){viewedOwner=null;rows.Clear();grants.Items.Clear();audit.Items.Clear();create.Enabled=false;revoke.Enabled=false;deviceRows.Clear();devices.Items.Clear();bindDevice.Enabled=false;unbindDevice.Enabled=false;}
    bool LoadGrants(){
        ClearView();
        try{
            var owner=Identity();var inventory=Api("/grants","GET",null,owner);var entries=Items(inventory,"grants");var events=Items(Api("/audit","GET",null,owner),"events");
            if(V(inventory,"schema")!="mel.permission-broker.grants/v1"||entries.Any(g=>V(g,"owner")!=owner))throw new InvalidOperationException("Inventaire du propriétaire non confirmé.");
            var deviceInventory=Api("/devices","GET",null,owner);var associated=Items(deviceInventory,"devices");
            object canEnroll;if(!deviceInventory.TryGetValue("can_enroll",out canEnroll)||!(canEnroll is bool)||associated.Any(d=>String.IsNullOrEmpty(V(d,"device_id"))||!new string[]{"ACTIVE","REVOKED","MISSING","ROTATED","HALTED"}.Contains(V(d,"status"))))throw new InvalidOperationException("Inventaire appareils non confirmé.");
            RequireOwner(owner);
            foreach(var row in associated){deviceRows.Add(row);devices.Items.Add(V(row,"device_id")+" · "+V(row,"status"));}
            foreach(var row in entries){rows.Add(row);grants.Items.Add(V(row,"scope")+" · "+V(row,"resource")+" · "+V(row,"effective_status")+" · "+GrantDuration(row));}
            foreach(var row in events)audit.Items.Add(V(row,"action")+" · "+V(row,"actor")+" · "+V(row,"grant_id")+" · "+V(row,"at"));
            viewedOwner=owner;create.Enabled=true;revoke.Enabled=true;bindDevice.Enabled=(bool)canEnroll&&!String.IsNullOrEmpty(MelApp.ComputerId);unbindDevice.Enabled=deviceRows.Any(d=>V(d,"status")!="REVOKED");status.Text="Propriétaire : "+owner+" · "+rows.Count+" droit(s)";return true;
        }catch(Exception ex){ClearView();status.Text="Broker indisponible : "+ex.Message;return false;}
    }
    string JournalFingerprint(string owner,string device){
        using(var sha=SHA256.Create())return BitConverter.ToString(sha.ComputeHash(Encoding.UTF8.GetBytes(MelApp.Json.Serialize(new string[]{brokerOrigin.AbsoluteUri,owner,device,"companion:powershell","until_revoked:true"})))).Replace("-","").ToLowerInvariant();
    }
    string PendingKey(string path,out bool retry){
        retry=File.Exists(path);
        if(!retry){
            var key="native-"+Guid.NewGuid().ToString("N");var bytes=Encoding.UTF8.GetBytes(key);
            using(var file=new FileStream(path,FileMode.CreateNew,FileAccess.Write,FileShare.None)){file.Write(bytes,0,bytes.Length);file.Flush(true);}
        }
        var pending=File.ReadAllText(path,Encoding.UTF8);
        if(!System.Text.RegularExpressions.Regex.IsMatch(pending,@"^native-[0-9a-f]{32}$"))throw new InvalidOperationException("Journal local des demandes invalide.");
        return pending;
    }
    void VerifyGrant(Dictionary<string,object> grant,string owner,bool revoked){
        var id=V(grant,"id");Guid parsed;if(!Guid.TryParseExact(id,"D",out parsed)||V(grant,"owner")!=owner)throw new InvalidOperationException("Reçu Broker invalide.");
        var query="?grant_id="+Uri.EscapeDataString(id);
        var inventory=Api("/grants"+query,"GET",null,owner);var entries=Items(inventory,"grants");var events=Items(Api("/audit"+query,"GET",null,owner),"events");
        if(V(inventory,"schema")!="mel.permission-broker.grants/v1"||entries.Count!=1||V(entries[0],"owner")!=owner||V(entries[0],"id")!=id)throw new InvalidOperationException("Reçu absent de l'inventaire exact.");
        var found=entries[0];
        foreach(var field in new string[]{"scope","resource","device_id","status","created_at","expires_at","revoked_at"})if(V(found,field)!=V(grant,field))throw new InvalidOperationException("Reçu divergent de l'inventaire.");
        if(IsPermanent(found)!=IsPermanent(grant))throw new InvalidOperationException("Durée permanente non confirmée dans l’inventaire.");
        if(revoked){
            if(V(grant,"status")!="REVOKED"||String.IsNullOrEmpty(V(grant,"revoked_at"))||events.Count(e=>V(e,"grant_id")==id&&V(e,"action")=="GRANT_REVOKED"&&V(e,"at")==V(grant,"revoked_at"))!=1)throw new InvalidOperationException("Révocation non journalisée.");
        }else{
            if(events.Count(e=>V(e,"grant_id")==id&&V(e,"action")=="GRANT_CREATED"&&V(e,"actor")==V(grant,"issued_by")&&V(e,"at")==V(grant,"created_at")&&V(Obj(e,"details"),"scope")==V(grant,"scope")&&V(Obj(e,"details"),"resource")==V(grant,"resource")&&V(Obj(e,"details"),"device_id")==V(grant,"device_id")&&V(Obj(e,"details"),"expires_at")==V(grant,"expires_at")&&(!IsPermanent(grant)||IsPermanent(Obj(e,"details"))))!=1)throw new InvalidOperationException("Attribution non journalisée.");
            if(V(grant,"status")=="REVOKED"&&events.Count(e=>V(e,"grant_id")==id&&V(e,"action")=="GRANT_REVOKED"&&V(e,"at")==V(grant,"revoked_at"))!=1)throw new InvalidOperationException("Ancienne révocation non journalisée.");
        }
        RequireOwner(owner);
    }
    public BrokerPermissionsForm(){
        Text="MEL Companion — Permission Center";StartPosition=FormStartPosition.CenterParent;ClientSize=new Size(720,480);MinimumSize=new Size(600,380);BackColor=MelApp.Bg;ForeColor=MelApp.Text;Font=new Font("Segoe UI",10f);
        Controls.Add(new Label{Text="Droits centralisés du propriétaire",Dock=DockStyle.Top,Height=48,Font=new Font("Segoe UI",13f,FontStyle.Bold),ForeColor=MelApp.Text,Padding=new Padding(12,8,0,0)});
        var split=new SplitContainer{Dock=DockStyle.Fill,Orientation=Orientation.Horizontal,SplitterDistance=190,BackColor=MelApp.Bg};
        var tabs=new TabControl{Dock=DockStyle.Fill};var grantsTab=new TabPage("Droits");var devicesTab=new TabPage("Appareils associés");
        grants.Dock=DockStyle.Fill;grants.BackColor=MelApp.Panel;grants.ForeColor=MelApp.Text;grants.Font=new Font("Segoe UI",9f);grantsTab.Controls.Add(grants);
        devices.Dock=DockStyle.Fill;devices.BackColor=MelApp.Panel;devices.ForeColor=MelApp.Text;
        devicesTab.Controls.Add(devices);tabs.TabPages.Add(grantsTab);tabs.TabPages.Add(devicesTab);split.Panel1.Controls.Add(tabs);
        var auditTitle=new Label{Text="Journal d’audit (200 derniers événements)",Dock=DockStyle.Top,Height=26,ForeColor=MelApp.Text};audit.Dock=DockStyle.Fill;audit.BackColor=MelApp.Panel;audit.ForeColor=MelApp.Text;audit.Font=new Font("Segoe UI",8.5f);split.Panel2.Controls.Add(audit);split.Panel2.Controls.Add(auditTitle);Controls.Add(split);
        var footer=new FlowLayoutPanel{Dock=DockStyle.Bottom,Height=92,Padding=new Padding(10),FlowDirection=FlowDirection.LeftToRight,WrapContents=true,BackColor=MelApp.Bg};
        var refresh=new Button{Text="Actualiser",Width=110,Height=36};refresh.Click+=delegate{LoadGrants();};footer.Controls.Add(refresh);
        create.Click+=delegate{CreateGrant();};footer.Controls.Add(create);
        revoke.Click+=delegate{RevokeSelected();};footer.Controls.Add(revoke);
        bindDevice.Click+=delegate{ChangeBinding(false);};footer.Controls.Add(bindDevice);
        unbindDevice.Click+=delegate{ChangeBinding(true);};footer.Controls.Add(unbindDevice);
        status.Dock=DockStyle.Bottom;status.Height=28;status.ForeColor=MelApp.Muted;Controls.Add(status);Controls.Add(footer);footer.BringToFront();status.BringToFront();Shown+=delegate{if(PromptOwnerCredentials())LoadGrants();else Close();};
        FormClosed+=delegate{ownerPassword=null;ownerUser=null;viewedOwner=null;brokerOrigin=null;};
    }

    bool PromptOwnerCredentials(){
        using(var dialog=new Form()){dialog.Text="Authentification Permission Broker";dialog.StartPosition=FormStartPosition.CenterParent;dialog.ClientSize=new Size(420,190);dialog.FormBorderStyle=FormBorderStyle.FixedDialog;dialog.MaximizeBox=false;dialog.MinimizeBox=false;
            var user=new TextBox{Left=150,Top=22,Width=235};var pass=new TextBox{Left=150,Top=62,Width=235,UseSystemPasswordChar=true};
            dialog.Controls.Add(new Label{Text="Identifiant propriétaire",Left=16,Top=25,Width=130});dialog.Controls.Add(user);
            dialog.Controls.Add(new Label{Text="Mot de passe",Left=16,Top=65,Width=130});dialog.Controls.Add(pass);
            var ok=new Button{Text="Se connecter",Left=270,Top=112,Width=115,DialogResult=DialogResult.OK};var cancel=new Button{Text="Annuler",Left=165,Top=112,Width=95,DialogResult=DialogResult.Cancel};dialog.Controls.Add(ok);dialog.Controls.Add(cancel);dialog.AcceptButton=ok;dialog.CancelButton=cancel;
            if(dialog.ShowDialog(this)!=DialogResult.OK)return false;ownerUser=user.Text;ownerPassword=pass.Text;return !String.IsNullOrWhiteSpace(ownerUser)&&!String.IsNullOrEmpty(ownerPassword);
        }
    }
    void ChangeBinding(bool remove){
        if(viewedOwner==null||(remove?!unbindDevice.Enabled:!bindDevice.Enabled))return;
        var owner=viewedOwner;var device=MelApp.ComputerId;
        if(remove){int i=devices.SelectedIndex;if(i<0||i>=deviceRows.Count||V(deviceRows[i],"status")=="REVOKED")return;device=V(deviceRows[i],"device_id");}
        if(String.IsNullOrEmpty(device))return;
        if(MessageBox.Show((remove?"Révoquer l'association et ses droits MEL : ":"Associer explicitement cet appareil : ")+device+" ?","Permission Broker",MessageBoxButtons.YesNo,MessageBoxIcon.Warning,MessageBoxDefaultButton.Button2)!=DialogResult.Yes)return;
        bindDevice.Enabled=false;unbindDevice.Enabled=false;create.Enabled=false;revoke.Enabled=false;
        try{
            RequireOwner(owner);
            var receipt=remove?Api("/devices/"+Uri.EscapeDataString(device)+"/revoke","POST","{}",owner):Api("/devices","POST",MelApp.Json.Serialize(new Dictionary<string,object>{{"device_id",device},{"confirm",true}}),owner);
            object revoked;
            if(!Ok(receipt)||V(receipt,"device_id")!=device||(remove&&(!receipt.TryGetValue("revoked",out revoked)||!(revoked is bool)||!(bool)revoked)))throw new InvalidOperationException("Reçu d'association non confirmé.");
            var inventory=Items(Api("/devices","GET",null,owner),"devices");
            if(inventory.Count(d=>V(d,"device_id")==device&&V(d,"status")== (remove?"REVOKED":"ACTIVE")&&(remove?!String.IsNullOrEmpty(V(d,"revoked_at")):String.IsNullOrEmpty(V(d,"revoked_at"))))!=1)throw new InvalidOperationException("Association non confirmée dans l'inventaire.");
            RequireOwner(owner);
            if(LoadGrants())status.Text=remove?"Association révoquée.":"Association enregistrée.";
        }catch(Exception ex){ClearView();status.Text="Association non confirmée : "+ex.Message;}
    }
    void CreateGrant(){
        if(viewedOwner==null||String.IsNullOrWhiteSpace(MelApp.ComputerId))return;
        if(MessageBox.Show("Attribuer à cet appareil un droit PowerShell permanent jusqu’à révocation ? Une demande non confirmée sera reprise avec le même identifiant.","Permission Broker",MessageBoxButtons.YesNo,MessageBoxIcon.Warning,MessageBoxDefaultButton.Button2)!=DialogResult.Yes)return;
        var owner=viewedOwner;var device=MelApp.ComputerId;create.Enabled=false;revoke.Enabled=false;
        try{
            RequireOwner(owner);
            var fingerprint=JournalFingerprint(owner,device);var dir=Path.Combine(MelApp.MelDir,"permission-pending");Directory.CreateDirectory(dir);
            var path=Path.Combine(dir,fingerprint+".key");
            using(var gate=new Mutex(false,@"Local\MEL-Permission-"+fingerprint)){
                bool acquired=false;
                try{
                    try{acquired=gate.WaitOne(0);}catch(AbandonedMutexException){acquired=true;}
                    if(!acquired)throw new InvalidOperationException("Demande déjà en cours.");
                    bool retry;var key=PendingKey(path,out retry);RequireOwner(owner);
                    var payload=new Dictionary<string,object>{{"scope","companion:powershell"},{"resource",device},{"device_id",device},{"until_revoked",true}};
                    var receipt=Api("/grants","POST",MelApp.Json.Serialize(payload),owner,key);var grant=Obj(receipt,"grant");object replayed;
                    long created,expires;
                    if(!Ok(receipt)||!receipt.TryGetValue("replayed",out replayed)||!(replayed is bool)||((bool)replayed&&!retry)||V(grant,"scope")!="companion:powershell"||V(grant,"resource")!=device||V(grant,"device_id")!=device||!Int64.TryParse(V(grant,"created_at"),out created)||!Int64.TryParse(V(grant,"expires_at"),out expires)||!IsPermanent(grant)||!(V(grant,"status")=="ACTIVE"||V(grant,"status")=="REVOKED"))throw new InvalidOperationException("Attribution non confirmée.");
                    VerifyGrant(grant,owner,false);
                    File.Delete(path);
                    var active=V(grant,"status")=="ACTIVE"&&expires>(DateTime.UtcNow.Ticks-new DateTime(1970,1,1,0,0,0,DateTimeKind.Utc).Ticks)/TimeSpan.TicksPerMillisecond;
                    if(LoadGrants())status.Text=active?"Droit attribué et journalisé.":"Ancienne demande clôturée : droit expiré ou révoqué.";
                }finally{if(acquired)gate.ReleaseMutex();}
            }
        }catch(Exception ex){ClearView();status.Text="Attribution non confirmée : "+ex.Message;}
    }
    void RevokeSelected(){
        int i=grants.SelectedIndex;if(viewedOwner==null||i<0||i>=rows.Count)return;
        var selected=rows[i];var owner=viewedOwner;var id=V(selected,"id");Guid parsed;
        if(V(selected,"owner")!=owner||!Guid.TryParseExact(id,"D",out parsed)){ClearView();status.Text="Droit non vérifié.";return;}
        if(MessageBox.Show("Révoquer immédiatement ce droit ?","Permission Broker",MessageBoxButtons.YesNo,MessageBoxIcon.Warning,MessageBoxDefaultButton.Button2)!=DialogResult.Yes)return;
        create.Enabled=false;revoke.Enabled=false;
        try{
            RequireOwner(owner);var receipt=Api("/grants/"+Uri.EscapeDataString(id)+"/revoke","POST","{}",owner);var grant=Obj(receipt,"grant");
            if(!Ok(receipt)||V(grant,"id")!=id)throw new InvalidOperationException("Révocation non confirmée.");
            VerifyGrant(grant,owner,true);
            if(LoadGrants())status.Text="Droit révoqué et journalisé.";
        }catch(Exception ex){ClearView();status.Text="Révocation non confirmée : "+ex.Message;}
    }
}

class MainForm : Form
{
    Label devExecutorDetails;
    System.Windows.Forms.Timer devExecutorRender;
    Label connection;
    Label localAccessStatus;
    Label adbWifiStatus;
    Label triadActivityStatus;
    Panel cards;
    CheckBox autostart;
    System.Windows.Forms.Timer poll;
    System.Windows.Forms.Timer triadPoll;
    int triadRefreshing;
    int adbRefreshBusy;
int powerShellTestBusy;
    bool refreshing;
    readonly Color text=MelApp.Text;
    readonly Color gray=MelApp.Muted;
    readonly Color blue=MelApp.Cyan;
    readonly Color background=MelApp.Bg;
    readonly Color stroke=MelApp.Line;
    readonly List<Control> cardRows=new List<Control>();
    // Windows display scaling (125 %, 150 %…): every fixed pixel size below is
    // multiplied by this factor, otherwise text grows but its boxes do not and
    // titles and buttons are cut in half.
    readonly float k=MelApp.DpiScale();
    int S(float v){return (int)Math.Round(v*k);}
    RowStyle Abs(float v){return new RowStyle(SizeType.Absolute,v*k);}
    Label LabelAt(Control parent,string value,int x,int y,int w,int h,float font=11f,bool bold=false,Color? ink=null)
    {
        var label=new Label {Text=value,Location=new Point(S(x),S(y)),Size=new Size(S(w),S(h)),
            Font=new Font("Segoe UI",font,bold?FontStyle.Bold:FontStyle.Regular),
            ForeColor=ink??text,BackColor=Color.Transparent,AutoSize=false,
            TextAlign=ContentAlignment.TopLeft,AutoEllipsis=true};
        parent.Controls.Add(label);return label;
    }
    Button ButtonAt(Control parent,string title,int x,int y,int w,EventHandler action)
    {
        var primary=title=="Ouvrir MEL" || title=="Actualiser" || title=="Contrôle USB MINI";
        var danger=title=="Désinstaller";
        var button=new Button {Text=title,Location=new Point(S(x),S(y)),Size=new Size(S(w),S(42)),
            AutoSize=true,AutoSizeMode=AutoSizeMode.GrowOnly,MinimumSize=new Size(S(w),S(42)),Padding=new Padding(S(8),0,S(8),0),
            FlatStyle=FlatStyle.Flat,Font=new Font("Segoe UI Semibold",9.5f,FontStyle.Regular),
            UseVisualStyleBackColor=false,Cursor=Cursors.Hand,TabStop=true,
            BackColor=primary?blue:MelApp.Glass,
            ForeColor=primary?Color.FromArgb(3,18,27):(danger?MelApp.Red:text)};
        button.FlatAppearance.BorderSize=1;
        button.FlatAppearance.BorderColor=primary?blue:(danger?MelApp.Red:stroke);
        button.FlatAppearance.MouseOverBackColor=primary?Color.FromArgb(94,226,245):MelApp.Panel;
        button.FlatAppearance.MouseDownBackColor=primary?Color.FromArgb(14,160,184):Color.FromArgb(8,18,34);
        button.Click+=action;parent.Controls.Add(button);return button;
    }
    Panel Card(Control parent,int y,int height)
    {
        // Built-in border invalidates reliably on resize; custom painted borders
        // left duplicated edge fragments at Windows display scaling >= 125%.
        var p=new Panel {
            Location=new Point(0,y),
            Size=new Size(Math.Max(350,parent.ClientSize.Width-26),height),
            BackColor=MelApp.Panel,Padding=new Padding(8),
            BorderStyle=BorderStyle.FixedSingle,
            Anchor=AnchorStyles.Left|AnchorStyles.Top
        };
        parent.Controls.Add(p);return p;
    }

    Label CellLabel(Control parent,string value,float size,bool bold=false,Color? color=null)
    {
        var label=new Label {
            Text=value, Dock=DockStyle.Fill, AutoSize=false,
            TextAlign=ContentAlignment.MiddleLeft,AutoEllipsis=false,
            Font=new Font("Segoe UI",size,bold?FontStyle.Bold:FontStyle.Regular),
            ForeColor=color??text, BackColor=Color.Transparent,
            Margin=new Padding(0)
        };
        parent.Controls.Add(label);
        return label;
    }
    TableLayoutPanel Stack(int rows)
    {
        var panel=new TableLayoutPanel {
            Dock=DockStyle.Fill,ColumnCount=1,RowCount=rows,
            BackColor=Color.Transparent,Margin=new Padding(0),
            Padding=new Padding(0)
        };
        panel.ColumnStyles.Add(new ColumnStyle(SizeType.Percent,100f));
        return panel;
    }
    Button ActionButton(string caption,int width,EventHandler click,bool primary=false)
    {
        var b=ButtonAt(new Panel(),caption,0,0,width,click);
        // Re-parent into the actual layout cell; buttons are never overlaid.
        b.Parent.Controls.Remove(b);
        b.Height=S(42);
        b.Margin=new Padding(5,3,5,3);
        if(primary){b.BackColor=blue;b.ForeColor=Color.FromArgb(3,18,27);b.FlatAppearance.BorderSize=0;}
        return b;
    }
    Panel Surface()
    {
        return new Panel {
            Dock=DockStyle.Fill, BackColor=MelApp.Panel,
            BorderStyle=BorderStyle.FixedSingle,
            Padding=new Padding(16),Margin=new Padding(0,4,0,4)
        };
    }
    Panel NewDeviceSurface()
    {
        var tile=new Panel {
            Width=S(440),Height=S(194),BackColor=MelApp.Panel,
            BorderStyle=BorderStyle.FixedSingle,
            Padding=new Padding(16),
            Margin=new Padding(0,0,12,12),
            Anchor=AnchorStyles.Top|AnchorStyles.Left
        };
        cards.Controls.Add(tile);
        return tile;
    }
    public MainForm()
    {
        Text="MEL Companion — Windows";
        Icon=MelApp.MakeIcon();
        var available=Screen.PrimaryScreen.WorkingArea;
        ClientSize=new Size(Math.Min(S(1100),available.Width-40),Math.Min(S(950),available.Height-80));
        MinimumSize=new Size(Math.Min(S(790),ClientSize.Width),Math.Min(S(650),ClientSize.Height));
        StartPosition=FormStartPosition.CenterScreen;
        AutoScaleMode=AutoScaleMode.None; // sizes are scaled explicitly with k
        Font=new Font("Segoe UI",10f);
        BackColor=background;ForeColor=text;DoubleBuffered=true;
        AutoScroll=true;
        AutoScrollMinSize=new Size(0,S(900));

        // Structural layout: proportional center, fixed minimum-height tool areas,
        // no absolute coordinates on the window and no competing edge anchors.
        var shell=new TableLayoutPanel {
            Dock=DockStyle.Fill,ColumnCount=1,RowCount=6,
            Padding=new Padding(22,14,22,14),Margin=new Padding(0),
            BackColor=background
        };
        shell.ColumnStyles.Add(new ColumnStyle(SizeType.Percent,100f));
        shell.RowStyles.Add(Abs(104f));
        shell.RowStyles.Add(Abs(218f));
        shell.RowStyles.Add(Abs(175f));
        shell.RowStyles.Add(Abs(84f));
        shell.RowStyles.Add(new RowStyle(SizeType.Percent,100f));
        shell.RowStyles.Add(Abs(110f));
        Controls.Add(shell);

        var header=new TableLayoutPanel {Dock=DockStyle.Fill,ColumnCount=3,RowCount=1,
            Margin=new Padding(0),BackColor=Color.Transparent};
        header.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute,S(92)));
        header.ColumnStyles.Add(new ColumnStyle(SizeType.Percent,100f));
        header.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute,S(180)));
        shell.Controls.Add(header,0,0);
        var face=MelApp.MelFace(0,0,S(72));
        face.Dock=DockStyle.Fill;
        face.Margin=new Padding(0,S(8),S(12),S(8));
        header.Controls.Add(face,0,0);
        var brand=Stack(3);
        brand.RowStyles.Add(Abs(48f));
        brand.RowStyles.Add(Abs(29f));
        brand.RowStyles.Add(new RowStyle(SizeType.Percent,100f));
        header.Controls.Add(brand,1,0);
        CellLabel(brand,"MEL Companion",21f,true);
        connection=CellLabel(brand,"Vérification de la connexion…",10.5f,true,gray);
        triadActivityStatus=CellLabel(brand,"Android : activité non vérifiée",9.5f,false,gray);
        var open=ActionButton("Ouvrir MEL",156,delegate{MelApp.OpenMel();},true);
        open.Anchor=AnchorStyles.Right;
        header.Controls.Add(open,2,0);

        var pc=Surface();
        shell.Controls.Add(pc,0,1);
        var work=Stack(5);
        work.RowStyles.Add(Abs(31f));
        work.RowStyles.Add(Abs(34f));
        work.RowStyles.Add(Abs(53f));
        work.RowStyles.Add(Abs(29f));
        work.RowStyles.Add(new RowStyle(SizeType.Percent,100f));
        pc.Controls.Add(work);
        CellLabel(work,"POSTE DE TRAVAIL",10f,true,blue);
        CellLabel(work,Environment.MachineName,13f,true);
        var workActions=new FlowLayoutPanel {
            Dock=DockStyle.Fill,FlowDirection=FlowDirection.RightToLeft,
            WrapContents=false,AutoScroll=false,Margin=new Padding(0)
        };
        work.Controls.Add(workActions);
        workActions.Controls.Add(ActionButton("Contrôle USB MINI",203,ChooseMiniUsbAction,true));
        workActions.Controls.Add(ActionButton("Configurer ADB Wi-Fi",203,RunAndroidWifiPairing));
        localAccessStatus=CellLabel(work,"Accès PC : état en attente",9.5f,false,gray);
        adbWifiStatus=CellLabel(work,"ADB Wi-Fi : recherche du téléphone…",9.5f,false,gray);

        var executor = Surface();
        shell.Controls.Add(executor,0,2);
        var executorLayout = Stack(3);
        executorLayout.RowStyles.Add(Abs(26f));
        executorLayout.RowStyles.Add(new RowStyle(SizeType.Percent,100f));
        executorLayout.RowStyles.Add(Abs(40f));
        executor.Controls.Add(executorLayout);
        CellLabel(executorLayout,"Exécuteur de développement",11f,true,blue);
        devExecutorDetails=CellLabel(executorLayout,"État : Démarrage · vérification du moteur…",9f,false,gray);
        var executorActions = new FlowLayoutPanel { Dock=DockStyle.Fill, WrapContents=false, Margin=new Padding(0) };
        executorLayout.Controls.Add(executorActions);
        executorActions.Controls.Add(ActionButton("Démarrer l'exécuteur",195,delegate{ControlDevExecutor("Start");},true));
        executorActions.Controls.Add(ActionButton("Arrêter l'exécuteur",185,delegate{ControlDevExecutor("Stop");}));
        executorActions.Controls.Add(ActionButton("Redémarrer l'exécuteur",215,delegate{ControlDevExecutor("Restart");}));
        executorActions.Controls.Add(ActionButton("Tester PowerShell",140,delegate{TestPowerShellEngine();}));

        var section=new TableLayoutPanel {Dock=DockStyle.Fill,ColumnCount=2,RowCount=1,
            BackColor=Color.Transparent,Margin=new Padding(0)};
        section.ColumnStyles.Add(new ColumnStyle(SizeType.Percent,100f));
        section.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute,345f*k));
        shell.Controls.Add(section,0,3);
        var captions=Stack(2);
        captions.RowStyles.Add(Abs(43f));
        captions.RowStyles.Add(new RowStyle(SizeType.Percent,100f));
        section.Controls.Add(captions,0,0);
        CellLabel(captions,"Appareils connectés",16f,true);
        CellLabel(captions,"État des appareils liés à MEL",9.5f,false,gray);
        var sectionActions=new FlowLayoutPanel {
            Dock=DockStyle.Fill,FlowDirection=FlowDirection.RightToLeft,
            WrapContents=false,Margin=new Padding(0),
            Padding=new Padding(0,19,0,0)
        };
        section.Controls.Add(sectionActions,1,0);
        sectionActions.Controls.Add(ActionButton("Actualiser",143,delegate{RefreshAll();RefreshAdbDiagnostics();},true));
        sectionActions.Controls.Add(ActionButton("Autorisations",171,delegate{
            using(var dlg=new PermissionsForm())dlg.ShowDialog(this);RefreshAll();
        }));

        cards=new FlowLayoutPanel {
            Dock=DockStyle.Fill,FlowDirection=FlowDirection.LeftToRight,
            WrapContents=true,AutoScroll=true,BackColor=background,
            Padding=new Padding(0),Margin=new Padding(0)
        };
        shell.Controls.Add(cards,0,4);
        cards.Resize+=delegate{ResizeCards();};

        var footer=Stack(2);
        footer.RowStyles.Add(Abs(96f));
        footer.RowStyles.Add(new RowStyle(SizeType.Percent,100f));
        shell.Controls.Add(footer,0,5);
        var maintenance=new FlowLayoutPanel {
            Dock=DockStyle.Fill,FlowDirection=FlowDirection.LeftToRight,
            WrapContents=true,AutoScroll=true,BackColor=Color.Transparent,
            Margin=new Padding(0),Padding=new Padding(0,3,0,0)
        };
        footer.Controls.Add(maintenance);
        maintenance.Controls.Add(ActionButton("Réparation signée",150,delegate{
            // The desktop owner can request the existing authenticated refresh
            // independently of the engine queue. No new remote action, no
            // journal deletion, no trust change or unsigned fallback.
            if (MessageBox.Show("Vérifier et appliquer uniquement une mise à jour signée du moteur ? Les journaux sont conservés.",
                "MEL Companion",MessageBoxButtons.YesNo,MessageBoxIcon.Question) != DialogResult.Yes) return;
            try {
                bool applied = MelApp.MaybeRefreshCompanionEngine(true);
                string message = applied
                    ? "Mise à jour signée appliquée. La disponibilité du moteur doit encore être confirmée."
                    : "Aucune mise à jour appliquée par cette demande. Dernier état observé : " + MelApp.LastEngineRefreshStatus;
                MessageBox.Show(message,"MEL Companion");
            }
            catch(Exception ex){MessageBox.Show(ex.GetType().Name,"Erreur de réparation");}
        }));
        maintenance.Controls.Add(ActionButton("Réinstaller localement",158,delegate{
            try {
                MelApp.InstallFiles(autostart.Checked);
                MelApp.StartCompanion();
                MessageBox.Show("Demande de démarrage effectuée. Vérifier la connexion et la file de commandes.","MEL Companion");
            }
            catch(Exception ex){MessageBox.Show(ex.GetType().Name,"Erreur de réinstallation");}
        }));
        maintenance.Controls.Add(ActionButton("Réappairer",132,RePair));
        maintenance.Controls.Add(ActionButton("Désinstaller",148,delegate{MelApp.Uninstall();}));
        maintenance.Controls.Add(ActionButton("Tester IA locale",166,RunLocalAiBenchmark));
        maintenance.Controls.Add(ActionButton("Grand nettoyage",160,RunGrandCleanup));
        autostart=new CheckBox {
            Text="Lancer MEL Companion avec Windows",
            Dock=DockStyle.Fill,AutoSize=false,Checked=MelApp.StartupEnabled(),
            Font=new Font("Segoe UI",9.5f),Margin=new Padding(2,0,0,0)
        };
        autostart.CheckedChanged+=delegate{MelApp.ConfigureStartup(autostart.Checked);};
        footer.Controls.Add(autostart);

        FormClosing+=delegate(object sender,FormClosingEventArgs ev){
            if(!MelApp.Exiting&&ev.CloseReason==CloseReason.UserClosing){ev.Cancel=true;Hide();}
        };
        poll=new System.Windows.Forms.Timer{Interval=30000};
        poll.Tick+=delegate{RefreshAll();};poll.Start();
        triadPoll=new System.Windows.Forms.Timer{Interval=10000};
        triadPoll.Tick+=delegate{RefreshTriadActivity();};triadPoll.Start();
        devExecutorRender=new System.Windows.Forms.Timer{Interval=1000};
        devExecutorRender.Tick+=delegate{RefreshDevExecutor();};devExecutorRender.Start();
        Disposed+=delegate{devExecutorRender.Stop();devExecutorRender.Dispose();};
        Shown+=delegate{BeginInvoke((MethodInvoker)delegate{
            RefreshAll();RefreshTriadActivity();
        });};
    }
    void TestPowerShellEngine()
    {
        if (Interlocked.Exchange(ref powerShellTestBusy, 1) != 0) return;
        ThreadPool.QueueUserWorkItem(delegate(object unused) {
            string message = "Moteur PowerShell indisponible.";
            bool ok = false;
            try
            {
                string melDir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "MEL");
                string script = Path.Combine(melDir, "Test-MEL-PowerShell-Engine.ps1");
                string executable = Path.Combine(Environment.SystemDirectory, "WindowsPowerShell", "v1.0", "powershell.exe");
                if (!File.Exists(script) || !File.Exists(Path.Combine(melDir, "MEL-PowerShell-Engine.psm1")) ||
                    !File.Exists(Path.Combine(melDir, "MEL-PowerShell-Worker.ps1")))
                    message = "Moteur PowerShell absent ou incomplet. Réinstalle le package Companion.";
                else if (!File.Exists(executable))
                    message = "Windows PowerShell 5.1 est introuvable.";
                else
                {
                    var psi = new ProcessStartInfo(executable);
                    psi.Arguments = "-NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File " + (char)34 + script + (char)34;
                    psi.WorkingDirectory = melDir;
                    psi.UseShellExecute = false;
                    psi.CreateNoWindow = true;
                    psi.RedirectStandardOutput = true;
                    psi.RedirectStandardError = true;
                    using (var process = Process.Start(psi))
                    {
                        if (process == null) message = "Impossible de démarrer le diagnostic PowerShell.";
                        else
                        {
                            var stdoutBuffer = new StringBuilder();
                            var stderrBuffer = new StringBuilder();
                            var outputLock = new object();
                            var stdoutTruncated = new bool[] { false };
                            var stderrTruncated = new bool[] { false };
                            Thread stdoutDrain = new Thread(delegate() {
                                char[] buffer = new char[4096];
                                int count;
                                while ((count = process.StandardOutput.Read(buffer, 0, buffer.Length)) > 0)
                                {
                                    lock (outputLock)
                                    {
                                        int remaining = 65536 - stdoutBuffer.Length;
                                        if (remaining > 0) stdoutBuffer.Append(buffer, 0, Math.Min(remaining, count));
                                        if (count > remaining) stdoutTruncated[0] = true;
                                    }
                                }
                            });
                            Thread stderrDrain = new Thread(delegate() {
                                char[] buffer = new char[4096];
                                int count;
                                while ((count = process.StandardError.Read(buffer, 0, buffer.Length)) > 0)
                                {
                                    lock (outputLock)
                                    {
                                        int remaining = 32768 - stderrBuffer.Length;
                                        if (remaining > 0) stderrBuffer.Append(buffer, 0, Math.Min(remaining, count));
                                        if (count > remaining) stderrTruncated[0] = true;
                                    }
                                }
                            });
                            stdoutDrain.IsBackground = true;
                            stderrDrain.IsBackground = true;
                            stdoutDrain.Start();
                            stderrDrain.Start();
                            bool timedOut = !process.WaitForExit(15000);
                            if (timedOut)
                            {
                                try { process.Kill(); } catch { }
                                process.WaitForExit(5000);
                            }
                            bool stdoutDrained = stdoutDrain.Join(5000);
                            bool stderrDrained = stderrDrain.Join(5000);
                            string stdout;
                            string stderr;
                            lock (outputLock) { stdout = stdoutBuffer.ToString(); stderr = stderrBuffer.ToString(); }
                            if (timedOut)
                                message = "Le diagnostic PowerShell a dépassé 15 secondes.";
                            else if (!stdoutDrained || !stderrDrained)
                                message = "Le diagnostic PowerShell n'a pas fermé ses flux de sortie.";
                            else if (stdoutTruncated[0] || stderrTruncated[0])
                                message = "Échec du diagnostic PowerShell : sortie supérieure aux limites autorisées.";
                            else
                            {
                                ok = process.ExitCode == 0 && stdout.IndexOf("MEL_POWERSHELL_ENGINE_OK", StringComparison.Ordinal) >= 0;
                                message = ok ? stdout.Trim() : "Échec du diagnostic PowerShell. " + (string.IsNullOrWhiteSpace(stderr) ? "Code " + process.ExitCode : stderr.Trim());
                            }
                        }
                    }
                }
            }
            catch (Exception ex) { message = "Erreur du diagnostic PowerShell : " + ex.GetType().Name; }
            finally
            {
                if (!IsDisposed && IsHandleCreated)
                {
                    try { BeginInvoke((MethodInvoker)delegate {
                        MessageBox.Show(this, message, "MEL — moteur PowerShell",
                            MessageBoxButtons.OK, ok ? MessageBoxIcon.Information : MessageBoxIcon.Warning);
                        Interlocked.Exchange(ref powerShellTestBusy, 0);
                    }); }
                    catch { Interlocked.Exchange(ref powerShellTestBusy, 0); }
                }
                else Interlocked.Exchange(ref powerShellTestBusy, 0);
            }
        });
    }
    void ControlDevExecutor(string action)
    {
        try {
            MelApp.LoadConfig();
            string repo=MelApp.ConfigString("dev_executor_repo");
            if (action!="Stop" && !MelApp.ValidDevExecutorRepo(repo)) {
                using(var picker=new FolderBrowserDialog { Description="Choisis le dépôt MEL principal (pas .mel-dev-candidates)." }) {
                    if(picker.ShowDialog(this)!=DialogResult.OK)return;
                    repo=picker.SelectedPath;
                }
            }
            MelApp.RequestDevExecutor(action,repo);
            devExecutorDetails.Text="Commande locale transmise · attente de confirmation du moteur…";
        } catch { MessageBox.Show(this,"Commande non confirmée. Vérifie le dépôt et le moteur Companion ; attends la fin de toute commande précédente.","Exécuteur de développement"); }
    }
    void RefreshDevExecutor()
    {
        var view=MelApp.ReadDevExecutorView();
        if(view==null) {
            devExecutorDetails.Text="État : Erreur · moteur arrêté ou heartbeat local expiré\r\nDépôt configuré : "+MelApp.ConfigString("dev_executor_repo")+"\r\nRelais GitHub Cloud : inconnu · le PC reste facultatif pour MAX";
            return;
        }
        try {
            devExecutorDetails.Text="État : "+Convert.ToString(view["state"])+" · Relais GitHub Cloud : "+Convert.ToString(view["relay"])
                +"\r\nDépôt : "+Convert.ToString(view["repo"])
                +"\r\nDernier heartbeat confirmé par MEL : "+Convert.ToString(view["heartbeat"])+" · Erreur : "+Convert.ToString(view["error"]);
        } catch { devExecutorDetails.Text="État : erreur de diagnostic local"; }
    }
    void RefreshAdbDiagnostics()
    {
        if (IsDisposed || Interlocked.Exchange(ref adbRefreshBusy, 1) != 0) return;
        ThreadPool.QueueUserWorkItem(delegate(object unused) {
            string message = "ADB Wi-Fi : diagnostic indisponible";
            Color color = gray;
            try
            {
                if (!File.Exists(MelApp.AdbWifiPath))
                    message = "ADB Wi-Fi : moniteur absent · réinstaller le Companion";
                else
                {
                    var psi = new ProcessStartInfo("powershell.exe");
                    psi.Arguments = "-NoProfile -ExecutionPolicy Bypass -File \"" + MelApp.AdbWifiPath + "\" -Once";
                    psi.UseShellExecute = false;
                    psi.CreateNoWindow = true;
                    // Do not redirect child pipes unless they are drained; ADB output can fill
                    // the pipe and hang before the timeout is observed.
                    psi.RedirectStandardError = false;
                    psi.RedirectStandardOutput = false;
                    using (var process = Process.Start(psi))
                    {
                        if (process == null)
                            message = "ADB Wi-Fi : impossible de démarrer le diagnostic";
                        else if (!process.WaitForExit(12000))
                        {
                            try { process.Kill(); } catch { }
                            message = "ADB Wi-Fi : diagnostic expiré · réessayez";
                        }
                        else if (process.ExitCode != 0)
                        {
                            message = "ADB Wi-Fi : le diagnostic s’est terminé en erreur";
                        }
                        else
                        {
                            string report = Path.Combine(MelApp.MelDir, "android-adb-wifi.json");
                            if (File.Exists(report))
                            {
                                var a = MelApp.Json.Deserialize<Dictionary<string,object>>(File.ReadAllText(report));
                                object connected, available, errorValue, errorDetailValue, model, installed, observed;
                                DateTime when;
                                bool fresh = a.TryGetValue("observed_at_utc", out observed)
                                    && DateTime.TryParse(Convert.ToString(observed), out when)
                                    && (DateTime.UtcNow - when.ToUniversalTime()).TotalSeconds >= -30
                        && (DateTime.UtcNow - when.ToUniversalTime()).TotalSeconds < 75;
                                bool adbAvailable = a.TryGetValue("adb_available", out available) && Convert.ToBoolean(available);
                                bool isConnected = a.TryGetValue("connected", out connected) && Convert.ToBoolean(connected);
                                string errorCode = a.TryGetValue("error", out errorValue) && errorValue != null ? Convert.ToString(errorValue) : "";
                                string errorDetail = a.TryGetValue("error_detail", out errorDetailValue) && errorDetailValue != null ? Convert.ToString(errorDetailValue) : "";
                                string name = a.TryGetValue("android_model", out model) ? Convert.ToString(model) : "";
                                bool hasMel = a.TryGetValue("mel_installed", out installed) && Convert.ToBoolean(installed);
                                message = !fresh ? "ADB Wi-Fi : diagnostic ancien"
                                    : !adbAvailable ? "ADB Wi-Fi : outils ADB introuvables"
                                    : !String.IsNullOrEmpty(errorCode) ? "ADB Wi-Fi : échec · " + errorCode + (String.IsNullOrEmpty(errorDetail) ? "" : " · " + errorDetail)
                                    : isConnected ? "ADB Wi-Fi : connecté · " + name + " · MEL " + (hasMel ? "installée" : "absente")
                                    : "ADB Wi-Fi : non appairé ou déconnecté · Configurer ADB Wi-Fi";
                                color = fresh && isConnected && String.IsNullOrEmpty(errorCode) ? Color.FromArgb(25,125,85) : gray;
                            }
                        }
                    }
                }
            }
            catch { message = "ADB Wi-Fi : échec du diagnostic · ouvrir le journal local"; }
            finally
            {
                try { if (!IsDisposed && IsHandleCreated) BeginInvoke((MethodInvoker)delegate {
                    if (!IsDisposed && adbWifiStatus != null) { adbWifiStatus.Text = message; adbWifiStatus.ForeColor = color; }
                }); } catch { }
                Interlocked.Exchange(ref adbRefreshBusy, 0);
            }
        });
    }

    void RefreshTriadActivity()
    {
        if (!Visible || IsDisposed || Interlocked.Exchange(ref triadRefreshing, 1) != 0) return;
        // Never block the Windows forms event loop on a remote API request.
        ThreadPool.QueueUserWorkItem(delegate(object unused) {
            try
            {
                var label=MelApp.AndroidTriadActivityLabel();
                if (!IsDisposed && IsHandleCreated)
                    BeginInvoke((MethodInvoker)delegate {
                        if (!IsDisposed && triadActivityStatus != null)
                            triadActivityStatus.Text=label;
                    });
            }
            catch { }
            finally { Interlocked.Exchange(ref triadRefreshing, 0); }
        });
    }

    void ResizeCards()
    {
        if(cards==null || cards.IsDisposed)return;
        // Two fluid columns on desktop, one on narrow windows.
        // Scrollbar allowance is applied before measuring to avoid wrap oscillation.
        int width=Math.Max(S(340),cards.ClientSize.Width-S(24));
        bool twoColumns=width>=S(1000);
        int tileWidth=twoColumns?(width-S(24))/2:width;
        cards.SuspendLayout();
        foreach(Panel tile in cards.Controls.OfType<Panel>())
        {
            tile.Anchor=AnchorStyles.Top|AnchorStyles.Left;
            tile.Width=tileWidth;
        }
        cards.ResumeLayout(true);
    }
    string AskPhrase(string title, string phrase)
    {
        using (var dialog=new Form())
        {
            dialog.Text=title;
            dialog.ClientSize=new Size(520,150);
            dialog.FormBorderStyle=FormBorderStyle.FixedDialog;
            dialog.StartPosition=FormStartPosition.CenterParent;
            dialog.MaximizeBox=false;dialog.MinimizeBox=false;
            dialog.Controls.Add(new Label{Text="Tapez exactement "+phrase,Left=16,Top=16,Width=480,Height=36});
            var box=new TextBox{Left=16,Top=58,Width=480};
            var ok=new Button{Text="Continuer",Left=286,Top=100,Width=100,DialogResult=DialogResult.OK};
            var cancel=new Button{Text="Annuler",Left=396,Top=100,Width=100,DialogResult=DialogResult.Cancel};
            dialog.Controls.Add(box);dialog.Controls.Add(ok);dialog.Controls.Add(cancel);
            dialog.AcceptButton=ok;dialog.CancelButton=cancel;
            if(dialog.ShowDialog(this)!=DialogResult.OK)return null;
            return (box.Text??"").Trim();
        }
    }
    void ShowLocalResult(string title, string text)
    {
        if(IsDisposed)return;
        var body=text??"";
        if(body.Length>4000)body=body.Substring(0,4000);
        if(body.Length==0)body="Terminé.";
        using(var dialog=new Form())
        {
            dialog.Text=title;
            dialog.ClientSize=new Size(640,420);
            dialog.StartPosition=FormStartPosition.CenterParent;
            dialog.FormBorderStyle=FormBorderStyle.Sizable;
            var output=new TextBox{Left=12,Top=12,Width=616,Height=350,Multiline=true,ReadOnly=true,ScrollBars=ScrollBars.Vertical,Text=body,Font=new Font("Consolas",9f)};
            var close=new Button{Text="Fermer",Left=520,Top=372,Width=108,DialogResult=DialogResult.OK};
            dialog.Controls.Add(output);dialog.Controls.Add(close);
            dialog.AcceptButton=close;
            dialog.ShowDialog(this);
        }
    }
    void RunHidden(string title, string scriptPath, string extraArgs)
    {
        if(string.IsNullOrEmpty(scriptPath)||!File.Exists(scriptPath))
        {
            MessageBox.Show(this,"Outil absent. Réinstallez le Companion.","MEL Companion",MessageBoxButtons.OK,MessageBoxIcon.Warning);
            return;
        }
        ThreadPool.QueueUserWorkItem(delegate {
            var text="";
            try
            {
                var psi=new ProcessStartInfo("powershell.exe");
                psi.WorkingDirectory=MelApp.MelDir;
                psi.Arguments="-NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File \""+scriptPath+"\" "+(extraArgs??"");
                psi.UseShellExecute=false;
                psi.CreateNoWindow=true;
                psi.RedirectStandardOutput=true;
                psi.RedirectStandardError=true;
                psi.WindowStyle=ProcessWindowStyle.Hidden;
                using(var process=Process.Start(psi))
                {
                    if(process==null)throw new InvalidOperationException("Le programme local n'a pas démarré.");
                    var output=new System.Text.StringBuilder();
                    process.OutputDataReceived+=delegate(object s,DataReceivedEventArgs ev){if(ev.Data!=null)output.AppendLine(ev.Data);};
                    process.ErrorDataReceived+=delegate(object s,DataReceivedEventArgs ev){if(ev.Data!=null)output.AppendLine(ev.Data);};
                    process.BeginOutputReadLine();
                    process.BeginErrorReadLine();
                    if(!process.WaitForExit(20*60*1000))
                    {
                        try{process.Kill();}catch{}
                        text="Interrompu après 20 minutes. L'action n'a pas été perdue : relancez-la depuis MEL.";
                    }
                    else
                    {
                        process.WaitForExit();
                        text=output.ToString().Trim();
                        if(text.Length==0)text="Terminé. Code "+process.ExitCode+".";
                    }
                }
            }
            catch(Exception ex){text=ex.Message;}
            if(IsDisposed)return;
            try{BeginInvoke((Action)delegate{ShowLocalResult(title,text);});}catch{}
        });
    }
    void RunAndroidWifiPairing(object sender,EventArgs e)
    {
        if (!File.Exists(MelApp.AndroidWifiPairingPath))
        {
            MessageBox.Show(this,"Assistant ADB Wi-Fi absent. Réinstallez le package MEL Companion Windows complet.",
                "MEL — Android Wi-Fi",MessageBoxButtons.OK,MessageBoxIcon.Warning);
            return;
        }
        if (MessageBox.Show(this,
            "Le téléphone et le PC doivent être sur le même Wi-Fi. Le code se saisit dans la fenêtre locale, jamais dans MEL. Continuer ?",
            "Configurer ADB Wi-Fi",MessageBoxButtons.YesNo,MessageBoxIcon.Information)!=DialogResult.Yes)return;
        try
        {
            var psi=new ProcessStartInfo("powershell.exe");
            psi.UseShellExecute=true;
            psi.WindowStyle=ProcessWindowStyle.Normal;
            psi.WorkingDirectory=MelApp.MelDir;
            psi.Arguments="-NoProfile -ExecutionPolicy Bypass -File \""+MelApp.AndroidWifiPairingPath+"\" -Pair";
            Process.Start(psi);
        }
        catch(Exception ex)
        {
            MessageBox.Show(this,"Impossible d'ouvrir l'assistant ADB Wi-Fi : "+ex.Message,
                "MEL — Android Wi-Fi",MessageBoxButtons.OK,MessageBoxIcon.Error);
        }
    }
    void ChooseMiniUsbAction(object sender,EventArgs e)
    {
        var choice=MessageBox.Show(this,
            "Ce bouton flashe la MINI par USB. Il télécharge le firmware publié, vérifie son empreinte, efface la carte, puis écrit le firmware. La fenêtre demandera EFFACER_MINI. Continuer ?",
            "MEL MINI — flash USB",MessageBoxButtons.YesNo,MessageBoxIcon.Warning);
        if(choice==DialogResult.Yes)RunMiniFirstInstall(sender,e);
    }
    void RunMiniUsbBackup(object sender,EventArgs e)
    {
        // On-device confirmation and a second literal approval happen in the terminal.
        // This is a read-only, double-read, full flash backup. No OTA write or erase.
        if (!MelApp.MiniUsbPreflightInstalled() || !File.Exists(MelApp.MiniUsbBackupPath))
        {
            MessageBox.Show(this,"Outils USB de sauvegarde absents : installez le paquet Windows complet.",
                "MEL MINI — sauvegarde",MessageBoxButtons.OK,MessageBoxIcon.Warning);
            return;
        }
        var ports=System.IO.Ports.SerialPort.GetPortNames()
            .Where(p=>System.Text.RegularExpressions.Regex.IsMatch(p,@"^COM[0-9]{1,3}$",
                System.Text.RegularExpressions.RegexOptions.IgnoreCase))
            .Select(p=>p.ToUpperInvariant()).Distinct().OrderBy(p=>p).ToArray();
        if (ports.Length==0)
        {
            MessageBox.Show(this,"Aucun port COM disponible. Branchez la MINI.",
                "MEL MINI — sauvegarde",MessageBoxButtons.OK,MessageBoxIcon.Warning);
            return;
        }
        using (var dialog=new Form())
        {
            dialog.Text="Sauvegarder la MINI par USB";
            dialog.ClientSize=new Size(570,220);
            dialog.FormBorderStyle=FormBorderStyle.FixedDialog;
            dialog.StartPosition=FormStartPosition.CenterParent;
            dialog.MaximizeBox=false;dialog.MinimizeBox=false;
            var note=new Label {
                Text="Sauvegarde complète en lecture seule. Le bootloader peut redémarrer la MINI. " +
                    "Les fichiers contiennent des secrets Wi-Fi/NVS : gardez-les sur cet ordinateur. " +
                    "Ne débranchez pas le câble pendant les deux lectures.",
                Left=16,Top=12,Width=535,Height=91
            };
            var portList=new ComboBox {
                Left=16,Top=109,Width=210,DropDownStyle=ComboBoxStyle.DropDownList
            };
            portList.Items.AddRange(ports.Cast<object>().ToArray());
            int index=Array.IndexOf(ports,"COM3");
            portList.SelectedIndex=index>=0?index:0;
            var cancel=new Button {Text="Annuler",Left=333,Top=164,Width=100,DialogResult=DialogResult.Cancel};
            var start=new Button {Text="Sauvegarder",Left=441,Top=164,Width=113,DialogResult=DialogResult.OK};
            dialog.Controls.Add(note);dialog.Controls.Add(portList);
            dialog.Controls.Add(cancel);dialog.Controls.Add(start);
            dialog.AcceptButton=start;dialog.CancelButton=cancel;
            if(k>1f)dialog.Scale(new SizeF(k,k));
            if(dialog.ShowDialog(this)!=DialogResult.OK)return;
            var port=Convert.ToString(portList.SelectedItem);
            if(!System.Text.RegularExpressions.Regex.IsMatch(port??"",@"^COM[0-9]{1,3}$"))
                throw new InvalidOperationException("Port USB invalide.");
            if(MessageBox.Show(this,
                "Lancer la sauvegarde intégrale sur "+port+" ? " +
                "Cela peut durer plusieurs minutes et nécessite une alimentation stable. " +
                "Aucune écriture sur la MINI ne sera effectuée.",
                "MEL MINI — sauvegarde USB",MessageBoxButtons.YesNo,MessageBoxIcon.Warning)!=DialogResult.Yes)return;
            var phrase=AskPhrase("MEL MINI — sauvegarde","SAUVEGARDER_MINI_USB");
            if(phrase!="SAUVEGARDER_MINI_USB")
            {
                if(phrase!=null)MessageBox.Show(this,"La phrase ne correspond pas. Rien n'a été lancé.","MEL MINI — sauvegarde",MessageBoxButtons.OK,MessageBoxIcon.Warning);
                return;
            }
            RunHidden("MEL MINI — sauvegarde",MelApp.MiniUsbBackupPath,"-Port "+port+" -Approval SAUVEGARDER_MINI_USB");
        }
    }
    void RunMiniFirstInstall(object sender,EventArgs e)
    {
        // Explicit local, destructive first-install path only. Never remote dispatch.
        if (!File.Exists(MelApp.MiniFirstInstallPath))
        {
            MessageBox.Show(this,"Installateur MINI absent. Réinstallez le paquet Windows officiel.",
                "MEL — MINI",MessageBoxButtons.OK,MessageBoxIcon.Warning);
            return;
        }
        if (MessageBox.Show(this,
            "PREMIÈRE INSTALLATION UNIQUEMENT. L'outil efface intégralement la mémoire de la carte ESP32-S3. Ne l'utilisez PAS pour mettre à jour une MINI configurée. La sauvegarde et la restauration ne sont pas assurées par cet outil. Continuer ?",
            "MEL — Effacement total de la MINI",MessageBoxButtons.YesNo,MessageBoxIcon.Warning)!=DialogResult.Yes)return;
        RunHidden("MEL — MINI",MelApp.MiniFirstInstallPath,"");
    }
    void RunMiniUsbPreflight(object sender,EventArgs e)
    {
        // Never offer remote flashing: this starts a local, interactive,
        // read-only bootloader check requiring a second literal confirmation.
        if (!MelApp.MiniUsbPreflightInstalled())
        {
            MessageBox.Show(this,"Précontrôle MINI incomplet. Réinstallez le paquet Windows officiel.",
                "MEL — USB MINI",MessageBoxButtons.OK,MessageBoxIcon.Warning);
            return;
        }
        string[] available = System.IO.Ports.SerialPort.GetPortNames();
        var ports = available.Where(p=>System.Text.RegularExpressions.Regex.IsMatch(
            p,@"^COM[0-9]{1,3}$",System.Text.RegularExpressions.RegexOptions.IgnoreCase))
            .Select(p=>p.ToUpperInvariant()).Distinct().OrderBy(p=>p).ToArray();
        if (ports.Length==0)
        {
            MessageBox.Show(this,"Aucun port COM détecté. Connectez la MINI par USB et réessayez.",
                "MEL — USB MINI",MessageBoxButtons.OK,MessageBoxIcon.Information);
            return;
        }
        using (var dialog=new Form())
        {
            dialog.Text="Précontrôle local USB MINI";
            dialog.ClientSize=new Size(480,170);dialog.FormBorderStyle=FormBorderStyle.FixedDialog;
            dialog.StartPosition=FormStartPosition.CenterParent;dialog.MaximizeBox=false;dialog.MinimizeBox=false;
            var note=new Label {Text="Sélectionnez le port de la MINI. Lecture seule : la connexion au bootloader peut redémarrer l'appareil. Aucun flashage.",
                Left=16,Top=12,Width=445,Height=58};
            var portList=new ComboBox {Left=16,Top=76,Width=220,DropDownStyle=ComboBoxStyle.DropDownList};
            portList.Items.AddRange(ports.Cast<object>().ToArray());
            int miniPortIndex=Array.IndexOf(ports,"COM3");
            portList.SelectedIndex=miniPortIndex>=0?miniPortIndex:0;
            var cancel=new Button {Text="Annuler",Left=245,Top=118,Width=100,DialogResult=DialogResult.Cancel};
            var start=new Button {Text="Continuer",Left=356,Top=118,Width=108,DialogResult=DialogResult.OK};
            dialog.Controls.Add(note);dialog.Controls.Add(portList);
            dialog.Controls.Add(cancel);dialog.Controls.Add(start);
            dialog.AcceptButton=start;dialog.CancelButton=cancel;
            if(k>1f)dialog.Scale(new SizeF(k,k));
            if (dialog.ShowDialog(this)!=DialogResult.OK)return;
            var port=Convert.ToString(portList.SelectedItem);
            if (!System.Text.RegularExpressions.Regex.IsMatch(port??"", @"^COM[0-9]{1,3}$"))
                throw new InvalidOperationException("Port MINI invalide.");
            if (MessageBox.Show(this,"Le précontrôle peut redémarrer la MINI. Une phrase exacte est encore demandée. Aucune fenêtre PowerShell.",
                "MEL — USB MINI",MessageBoxButtons.YesNo,MessageBoxIcon.Warning)!=DialogResult.Yes)return;
            var phrase=AskPhrase("MEL — USB MINI","AUTORISER_LECTURE_USB_MINI");
            if(phrase!="AUTORISER_LECTURE_USB_MINI")
            {
                if(phrase!=null)MessageBox.Show(this,"La phrase ne correspond pas. Rien n'a été lancé.","MEL — USB MINI",MessageBoxButtons.OK,MessageBoxIcon.Warning);
                return;
            }
            RunHidden("MEL — USB MINI",MelApp.MiniUsbPreflightPath,"-Port "+port+" -Approval AUTORISER_LECTURE_USB_MINI");
        }
    }
    void RunGrandCleanup(object sender,EventArgs e)
    {
        if(!File.Exists(MelApp.CleanupPath))
        {
            MessageBox.Show("Nettoyage absent. Réinstallez le Companion depuis l'archive Windows récente.",
                "MEL Companion",MessageBoxButtons.OK,MessageBoxIcon.Warning);
            return;
        }
        if(MessageBox.Show(
            "Lancer le grand nettoyage ? Une sauvegarde et une simulation passent d'abord. Tapez O dans la fenetre pour supprimer seulement les branches deja fusionnees, les vieux caches et les runs annules. main, release, candidate, la memoire, MAX, les preuves et les revenus ne sont pas touches.",
            "Grand nettoyage MEL",MessageBoxButtons.YesNo,MessageBoxIcon.Question)!=DialogResult.Yes)return;
        RunHidden("Grand nettoyage MEL",MelApp.CleanupPath,"");
    }

    void RunLocalAiBenchmark(object sender,EventArgs e)
    {
        var button=sender as Button;
        if(button==null||!button.Enabled)return;
        if(!MelApp.ConfigBool("local_compute_enabled"))
        {
            MessageBox.Show("Activez d'abord le calcul local dans Autorisations. Le GPU reste facultatif.",
                "MEL Companion",MessageBoxButtons.OK,MessageBoxIcon.Information);
            return;
        }
        if(!File.Exists(MelApp.LocalAiBenchmarkPath))
        {
            MessageBox.Show("Diagnostic absent. Réinstallez le Companion depuis l'archive Windows récente.",
                "MEL Companion",MessageBoxButtons.OK,MessageBoxIcon.Warning);
            return;
        }
        if(MessageBox.Show(
            "Lancer un essai Ollama local sur un modèle déjà installé ? Le test peut utiliser le CPU/GPU autorisé et durer jusqu'à 25 secondes. Aucun dialogue n'est envoyé.",
            "Diagnostic IA locale",MessageBoxButtons.YesNo,MessageBoxIcon.Question)!=DialogResult.Yes)return;
        button.Enabled=false;
        ThreadPool.QueueUserWorkItem(delegate(object unused) {
            string message="Diagnostic non disponible.";
            try
            {
                var path=MelApp.LocalAiBenchmarkReportPath;
                try {if(File.Exists(path))File.Delete(path);}catch{}
                var psi=new ProcessStartInfo("powershell.exe");
                psi.Arguments="-NoProfile -NonInteractive -ExecutionPolicy Bypass -File \""+
                    MelApp.LocalAiBenchmarkPath+"\" -ConfigPath \""+MelApp.ConfigPath+
                    "\" -OutputPath \""+path+"\" -AllowUserActivity";
                psi.UseShellExecute=false;
                psi.CreateNoWindow=true;
                psi.WindowStyle=ProcessWindowStyle.Hidden;
                using(var process=Process.Start(psi))
                {
                    if(process==null)throw new InvalidOperationException("Impossible de démarrer le diagnostic Windows.");
                    if(!process.WaitForExit(45000))
                    {
                        try{process.Kill();}catch{}
                        throw new TimeoutException("Diagnostic interrompu après expiration du délai.");
                    }
                }
                if(!File.Exists(path))throw new InvalidOperationException("Aucun rapport de diagnostic produit.");
                var data=MelApp.Json.Deserialize<Dictionary<string,object>>(File.ReadAllText(path));
                object value;
                var status=data.TryGetValue("status",out value)?Convert.ToString(value):"UNKNOWN";
                if(status=="MEASURED")
                {
                    string latency=data.TryGetValue("round_trip_latency_ms",out value)?Convert.ToString(value):"?";
                    string throughput=data.TryGetValue("tokens_per_second",out value)?Convert.ToString(value):"?";
                    message="Essai local effectué. Délai : "+latency+" ms ; débit : "+throughput+
                        " jetons/s. Gain GPU non prouvé. Rapport local : "+path;
                }
                else message="Diagnostic : "+status+". Aucun gain accélérateur présumé. Rapport local : "+path;
            }
            catch(Exception ex){message="Diagnostic indisponible : "+ex.Message;}
            if(!IsDisposed&&IsHandleCreated)
                BeginInvoke((MethodInvoker)delegate {
                    if(IsDisposed)return;
                    button.Enabled=true;
                    MessageBox.Show(this,message,"MEL — IA locale",MessageBoxButtons.OK,MessageBoxIcon.Information);
                });
        });
    }
    void RePair(object sender,EventArgs e)
    {
        if(MessageBox.Show("Réappairer ce PC à MEL ?","MEL Companion",MessageBoxButtons.YesNo)!=DialogResult.Yes)return;
        try{File.Delete(MelApp.ConfigPath);}catch{}
        Hide();var setup=new SetupForm();
        if(setup.ShowDialog()==DialogResult.OK&&MelApp.LoadConfig()){
            MelApp.InstallFiles(autostart.Checked);MelApp.StartCompanion();Show();RefreshAll();
        }else Show();
    }
    string Get(Dictionary<string,object> d,string k)
    {
        object v;return d!=null&&d.TryGetValue(k,out v)&&v!=null?Convert.ToString(v):"";
    }
    bool Bool(Dictionary<string,object> d,string k)
    {
        object v;return d!=null&&d.TryGetValue(k,out v)&&v!=null&&Convert.ToBoolean(v);
    }
    void RefreshAll()
    {
        if(refreshing)return;
        refreshing=true;
        try{
            MelApp.EnsureCompanion();
            var online=MelApp.Heartbeat();
            var engineUp=MelApp.CompanionRunning();
            var pcAccess=MelApp.ConfigBool("remote_access_enabled");
            var computeAllowed=MelApp.ConfigBool("local_compute_enabled");
            var computeProfile=MelApp.ConfigString("local_compute_profile");
            var connectionText=online?"Connecté à MEL"
                :!engineUp?"Moteur local arrêté"+(MelApp.LastEngineStartError.Length==0?"":" · "+MelApp.LastEngineStartError)
                :"Serveur indisponible — reconnexion automatique";
            connection.Text=connectionText;
            localAccessStatus.Text="Accès PC : "+(pcAccess?"autorisé":"désactivé")
                +"  |  Calcul local : "+(computeAllowed?(String.IsNullOrWhiteSpace(computeProfile)?"activé":computeProfile):"désactivé");
            connection.ForeColor=online?Color.FromArgb(25,125,85):gray;
            if(MelApp.Tray!=null)MelApp.Tray.Text=online?"MEL Companion — connecté":engineUp?"MEL Companion — reconnexion":"MEL Companion — moteur arrêté";
            var adbReport = Path.Combine(MelApp.MelDir, "android-adb-wifi.json");
            adbWifiStatus.Text = "ADB Wi-Fi : en attente du premier diagnostic";
            if (File.Exists(adbReport))
            {
                try
                {
                    var a = MelApp.Json.Deserialize<Dictionary<string,object>>(File.ReadAllText(adbReport));
                    if (a == null || !a.ContainsKey("schema") ||
                        !String.Equals(Convert.ToString(a["schema"]), "mel.adb-wifi-status.v1", StringComparison.Ordinal) ||
                        !a.ContainsKey("observed_at_utc") || !a.ContainsKey("connected") || !a.ContainsKey("adb_available"))
                        throw new InvalidDataException("ADB_STATUS_SCHEMA_INVALID");
                    object observed, connected, model, installed, available, errorValue, errorDetailValue;
                    DateTime when;
                    bool fresh = a.TryGetValue("observed_at_utc", out observed)
                        && DateTime.TryParse(Convert.ToString(observed), System.Globalization.CultureInfo.InvariantCulture,
                            System.Globalization.DateTimeStyles.AssumeUniversal | System.Globalization.DateTimeStyles.AdjustToUniversal, out when)
                        && (DateTime.UtcNow - when.ToUniversalTime()).TotalSeconds >= -30
                        && (DateTime.UtcNow - when.ToUniversalTime()).TotalSeconds < 75;
                    bool isConnected = fresh && a.TryGetValue("connected", out connected) && Convert.ToBoolean(connected);
                    bool adbAvailable = a.TryGetValue("adb_available", out available) && Convert.ToBoolean(available);
                    string errorCode = a.TryGetValue("error", out errorValue) && errorValue != null ? Convert.ToString(errorValue) : "";
                    string errorDetail = a.TryGetValue("error_detail", out errorDetailValue) && errorDetailValue != null ? Convert.ToString(errorDetailValue) : "";
                    string name = a.TryGetValue("android_model", out model) ? Convert.ToString(model) : "";
                    bool hasMel = a.TryGetValue("mel_installed", out installed) && Convert.ToBoolean(installed);
                    adbWifiStatus.Text = !fresh ? "ADB Wi-Fi : diagnostic ancien · actualisez"
                        : !adbAvailable ? "ADB Wi-Fi : Android Platform Tools introuvables"
                        : !String.IsNullOrEmpty(errorCode) ? "ADB Wi-Fi : échec · " + errorCode + (String.IsNullOrEmpty(errorDetail) ? "" : " · " + errorDetail)
                        : isConnected ? "ADB Wi-Fi : connecté · " + name + " · MEL " + (hasMel ? "installée" : "absente")
                        : "ADB Wi-Fi : téléphone non appairé ou déconnecté · utilisez Configurer ADB Wi-Fi";
                    adbWifiStatus.ForeColor = fresh && isConnected ? Color.FromArgb(25,125,85) : gray;
                }
                catch { adbWifiStatus.Text = "ADB Wi-Fi : rapport invalide ou indisponible · actualisez"; adbWifiStatus.ForeColor = gray; }
            }

            var devices=MelApp.Devices();
            cards.SuspendLayout();
            var previousCards=cards.Controls.Cast<Control>().ToArray();
            cards.Controls.Clear();
            foreach(var oldCard in previousCards)oldCard.Dispose();
            if(devices.Count==0)
            {
                var empty=NewDeviceSurface();
                var notice=CellLabel(empty,"Aucun appareil détecté pour le moment",13f,true);
                notice.Padding=new Padding(16);
            }
            else
            {
                foreach(var d in devices)
                {
                    var tile=NewDeviceSurface();
                    var layout=new TableLayoutPanel {
                        Dock=DockStyle.Fill,ColumnCount=2,RowCount=3,
                        Margin=new Padding(0),BackColor=Color.Transparent
                    };
                    layout.ColumnStyles.Add(new ColumnStyle(SizeType.Percent,70f));
                    layout.ColumnStyles.Add(new ColumnStyle(SizeType.Percent,30f));
                    layout.RowStyles.Add(Abs(46f));
                    layout.RowStyles.Add(new RowStyle(SizeType.Percent,100f));
                    layout.RowStyles.Add(Abs(46f));
                    tile.Controls.Add(layout);
                    var kind=Get(d,"kind")=="android"?"Android":"MINI";
                    var title=new Label{
                        Text=kind+" — "+Get(d,"name"),Dock=DockStyle.Fill,
                        Font=new Font("Segoe UI",13f,FontStyle.Bold),
                        ForeColor=text,BackColor=Color.Transparent,
                        TextAlign=ContentAlignment.MiddleLeft,
                        AutoEllipsis=false,Margin=new Padding(0)
                    };
                    layout.Controls.Add(title,0,0);
                    var onlineDevice=Bool(d,"online");
                    var status=new Label {
                        Text=onlineDevice?"En ligne":"Hors ligne",
                        Dock=DockStyle.Fill,TextAlign=ContentAlignment.MiddleRight,
                        Font=new Font("Segoe UI",10f,FontStyle.Bold),
                        ForeColor=onlineDevice?Color.FromArgb(25,125,85):gray,
                        BackColor=Color.Transparent,Margin=new Padding(0)
                    };
                    layout.Controls.Add(status,1,0);
                    var phase=Get(d,"phase");
                    var firmware=Get(d,"firmware");
                    var detail=!onlineDevice && string.Equals(phase,"ONLINE",StringComparison.OrdinalIgnoreCase)
                        ? "Dernier état reçu : ONLINE · connexion actuelle hors ligne · "+firmware
                        : phase+"  ·  "+firmware;
                    var details=new Label{
                        Text=detail,Dock=DockStyle.Fill,ForeColor=gray,
                        Font=new Font("Segoe UI",10f),
                        TextAlign=ContentAlignment.TopLeft,
                        AutoEllipsis=false,Margin=new Padding(0,10,0,0)
                    };
                    layout.Controls.Add(details,0,1);
                    layout.SetColumnSpan(details,2);
                    var cam=ActionButton("Caméra",125,delegate{
                        if(Bool(d,"live_stream"))MelApp.OpenMel();
                        else MessageBox.Show("Aucun flux vidéo live n'est disponible pour cet appareil.","MEL Companion");
                    });
                    cam.Enabled=Bool(d,"camera");
                    cam.Anchor=AnchorStyles.Left;
                    layout.Controls.Add(cam,0,2);
                    layout.SetColumnSpan(cam,2);
                }
            }
            cards.ResumeLayout();ResizeCards();
        }catch(Exception ex){
            connection.Text="Erreur : "+ex.GetType().Name;
            try{Directory.CreateDirectory(MelApp.MelDir);
                File.AppendAllText(Path.Combine(MelApp.MelDir,"companion-ui.log"),
                    DateTime.UtcNow.ToString("o")+" "+ex+Environment.NewLine);}catch{}
        }finally{refreshing=false;}
    }
}

class Program
{
    static Mutex mutex;
    static void StartupError(string stage, Exception ex)
    {
        try
        {
            Directory.CreateDirectory(MelApp.MelDir);
            File.AppendAllText(Path.Combine(MelApp.MelDir, "companion-startup.log"),
                DateTime.UtcNow.ToString("o") + " [" + stage + "] " + ex.ToString() + Environment.NewLine);
        }
        catch { }
    }

    [STAThread]
    static void Main(string[] args)
    {
        // Read-only actual engine preflight under the dedicated non-admin SID.
        // Every digest must be supplied by the operator's independent release
        // inventory. This entry cannot advertise native command admission,
        // start a listener, or fall through to ordinary Companion startup.
        if (args != null && Array.Exists(args, a => String.Equals(a, "--max3-lab-engine-preflight", StringComparison.OrdinalIgnoreCase)))
        {
            Environment.ExitCode = 2;
            if (args.Length != 8 || !String.Equals(args[0], "--max3-lab-engine-preflight", StringComparison.OrdinalIgnoreCase)) return;
            try {
                var context = CompanionExecutionContext.FromArguments(new[] { "--max3-lab" },
                    Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData));
                using (var job = new CompanionLabChildJob(context, args[1], args[2]))
                using (var engine = job.StartPowerShellEngine(args[3], args[4], args[5], args[6], args[7], true)) {
                    if (!engine.WaitForExit(45000)) {
                        job.StopAndConfirm();
                        throw new InvalidOperationException("MAX3_LAB_ENGINE_PREFLIGHT_TIMEOUT");
                    }
                    if (engine.ExitCode() != 0 || job.IsExactEngineAdmissionLive())
                        throw new InvalidOperationException("MAX3_LAB_ENGINE_PREFLIGHT_REFUSED");
                    job.StopAndConfirm();
                }
                Console.WriteLine("MAX3_LAB_ENGINE_PREFLIGHT_OK");
                Environment.ExitCode = 0;
            } catch (Exception ex) {
                Console.Error.WriteLine("MAX3_LAB_ENGINE_PREFLIGHT_REFUSED " + ex.GetType().Name);
            }
            return;
        }
        // A distinct, one-shot laboratory entry, never regular startup.
        // The worker still requires an independently signed exact mission
        // approval. A live child or pipe alone cannot authorize a command.
        if (args != null && Array.Exists(args, a => String.Equals(a, "--max3-lab-supervise-once", StringComparison.OrdinalIgnoreCase)))
        {
            Environment.ExitCode = 2;
            if (args.Length != 10 || !String.Equals(args[0], "--max3-lab-supervise-once", StringComparison.OrdinalIgnoreCase)) return;
            try {
                var context = CompanionExecutionContext.FromArguments(new[] { "--max3-lab" },
                    Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData));
                using (var job = new CompanionLabChildJob(context, args[1], args[2])) {
                    job.AssertAdmissionPeer(args[9]);
                    if (args[8].Length != 64 || !args[8].All(c => (c >= '0' && c <= '9') || (c >= 'a' && c <= 'f')) ||
                        args[8].All(c => c == '0')) throw new InvalidOperationException("MAX3_NATIVE_ADMISSION_SCOPE_INVALID");
                    using (var engine = job.StartPowerShellEngine(args[3], args[4], args[5], args[6], args[7]))
                    using (var supervisor = new CompanionLabNativeSupervisor(job, args[8], args[9], 180000)) {
                        supervisor.Start();
                        if (!engine.WaitForExit(185000)) {
                            supervisor.StopAndConfirm();
                            throw new InvalidOperationException("MAX3_LAB_ENGINE_MISSION_TIMEOUT");
                        }
                        uint result = engine.ExitCode();
                        supervisor.StopAndConfirm();
                        if (result != 0 || !supervisor.StopConfirmed || job.IsExactEngineAdmissionLive())
                            throw new InvalidOperationException("MAX3_LAB_ENGINE_MISSION_REFUSED");
                    }
                }
                Console.WriteLine("MAX3_LAB_ENGINE_MISSION_EXIT_CONFIRMED");
                Environment.ExitCode = 0;
            } catch (Exception ex) {
                Console.Error.WriteLine("MAX3_LAB_ENGINE_MISSION_REFUSED " + ex.GetType().Name);
            }
            return;
        }
        // Reserved read-only storage check. Even invalid arguments exit here;
        // never fall through to startup, configuration loading or provisioning.
        if (args != null && Array.Exists(args, a => String.Equals(a, "--max3-lab-storage-check", StringComparison.OrdinalIgnoreCase)))
        {
            Environment.ExitCode = 2;
            if (args.Length != 3 || !String.Equals(args[0], "--max3-lab-storage-check", StringComparison.OrdinalIgnoreCase)) return;
            try {
                var context = CompanionExecutionContext.FromArguments(new[] { "--max3-lab" },
                    Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData));
                int entries = context.InspectIsolatedStorageForAdmission(args[1], args[2]);
                Console.WriteLine("MAX3_LAB_STORAGE_INSPECTED " + entries);
                Environment.ExitCode = 0;
            } catch (Exception ex) {
                // Stable code only. Exception details may include local paths.
                Console.Error.WriteLine("MAX3_LAB_STORAGE_CHECK_REFUSED " + ex.GetType().Name);
            }
            return;
        }
        if (CompanionExecutionContext.IsLaboratoryRequested(args))
        {
            MessageBox.Show("Le mode laboratoire isolé n'est pas encore disponible. Aucun démarrage n'a été effectué.",
                "MEL Companion", MessageBoxButtons.OK, MessageBoxIcon.Error);
            Environment.ExitCode = 2;
            return;
        }
        MelApp.EnableDpiAwareness();
        if(args!=null&&Array.Exists(args,a=>a=="--provision-local-action-attestation-key")) {
            if(args.Length!=1) { MessageBox.Show("Cette commande locale doit être utilisée seule.","VIA — clé d’attestation");return; }
            try { ViaLocalStatusIpc.ProvisionActionAttestation(); }
            catch(Exception ex) {
                StartupError("local-action-attestation-provision",ex);
                MessageBox.Show("Provisionnement refusé. Ne supprimez aucune clé ni preuve. Consultez le journal local.",
                    "VIA — clé d’attestation",MessageBoxButtons.OK,MessageBoxIcon.Error);
            }
            return;
        }
        if(args!=null&&Array.Exists(args,a=>a=="--provision-local-action-receipt-key")) {
            if(args.Length!=1) { MessageBox.Show("Cette commande locale doit être utilisée seule.","VIA — clé de reçus");return; }
            try { ViaLocalStatusIpc.ProvisionActionReceipt(); }
            catch(Exception ex) {
                StartupError("local-action-receipt-provision",ex);
                MessageBox.Show("Provisionnement refusé. Ne supprimez aucune clé ni preuve. Consultez le journal local.","VIA — clé de reçus",MessageBoxButtons.OK,MessageBoxIcon.Error);
            }
            return;
        }
        if(args!=null&&Array.Exists(args,a=>a=="--provision-local-status-key")) {
            try { ViaLocalStatusIpc.Provision(); } catch(Exception ex) { StartupError("local-status-provision",ex); }
            return;
        }
        bool selfTest = args != null && Array.Exists(args, a => a == "--self-test");
        if (selfTest)
        {
            MelApp.RunSelfTest();
            return;
        }

        bool created; mutex=new Mutex(true,MelApp.ExecutionContext.DesktopMutexName,out created);
        if (!created)
        {
            if (args == null || !Array.Exists(args, a => a == "--background"))
                MessageBox.Show("MEL Companion est deja lance dans cette session. Verifiez la zone de notification Windows.", "MEL Companion", MessageBoxButtons.OK, MessageBoxIcon.Information);
            return;
        }
        Application.EnableVisualStyles(); Application.SetCompatibleTextRenderingDefault(false);
        bool background = args != null && Array.Exists(args, a => a == "--background");
        if (!MelApp.LoadConfig())
        {
            var setup=new SetupForm(); if(setup.ShowDialog()!=DialogResult.OK || !MelApp.LoadConfig()) return;
        }
        ViaLocalStatusIpc localStatus=null;
        try
        {
            // Show the application before network access, script installation, or local engine startup.
            // None of these optional operations should prevent the main window from opening.
            MelApp.Main = new MainForm();
            if (!background) MelApp.Main.Show();
            try { MelApp.BuildTray(); } catch (Exception ex) { StartupError("tray", ex); }
            try { MelApp.HotKey = new HotKeyWindow(); } catch (Exception ex) { StartupError("hotkey", ex); }
            try { MelApp.InstallFiles(MelApp.StartupEnabled()); } catch (Exception ex) { StartupError("install", ex); }
            try { MelApp.StartCompanion(); } catch (Exception ex) { StartupError("engine", ex); }
            try { MelApp.StartBackgroundSupervisor(); } catch (Exception ex) { StartupError("supervisor", ex); }
            try { localStatus=ViaLocalStatusIpc.StartIfProvisioned(MelApp.ReadLocalStatusIpc); } catch(Exception ex) { StartupError("local-status-ipc",ex); }
            // Heartbeat supervision no longer depends on the window being visible.
            Application.Run();
        }
        catch (Exception ex)
        {
            StartupError("fatal", ex);
            MessageBox.Show("Le Companion n'a pas pu demarrer. Consultez le journal dans %LOCALAPPDATA%\\MEL\\companion-startup.log", "MEL Companion", MessageBoxButtons.OK, MessageBoxIcon.Error);
        }
        finally
        {
            try { MelApp.LocalObservationSession.Revoke(); } catch { }
            try { if(localStatus!=null)localStatus.Dispose(); } catch { }
            try { MelApp.StopBackgroundSupervisor(); } catch { }
            try { if (MelApp.HotKey != null) MelApp.HotKey.Dispose(); } catch { }
            mutex.ReleaseMutex();
        }
    }
}

 // Read-only, owner-provisioned local status IPC. No action, cloud client or token access.
// Read-only authority owned by the native desktop, not the client or an
// incoming observation. No listener or grant for Windows input. The bridge
// must revalidate real OS identities and STOP before obtaining a binding.
internal sealed class ViaObservationSession
{
    readonly object gate=new object();
    Dictionary<string,string> missions;
    string clientHash,nativeHash,engineHash,ownerSid;
    int session,enginePid;
    long engineCreated;
    Stopwatch lifetime;
    // At most one read can be in flight, across all missions. Expiry or
    // revocation never clears this fence: an outstanding UIA call may
    // still be blocked. Only the exact exchange may acknowledge drainage.
    ReadLease pending,lastDrained;
    bool engineDispatchStarted,previewDeliveryStarted;
    // Lifetime of this desktop process, including scope revocations. Do not
    // evict ticket IDs on expiry or clock rollback. At capacity refuse reads.
    const int MaxConsumedObservationTickets=4096;
    readonly HashSet<string> consumedTickets=new HashSet<string>(StringComparer.Ordinal);
    bool eventsRegistered;
    ManualResetEvent listenerStop;
    long revision;
    internal long Revision { get { lock(gate) return revision; } }
    internal sealed class ReadLease
    {
        internal readonly string TicketId,Mission,Url;
        internal readonly long ScopeRevision;
        internal readonly int DesktopPid;
        internal readonly long DesktopCreated;
        internal readonly int EnginePid;
        internal readonly long EngineCreated;
        readonly Stopwatch clock=Stopwatch.StartNew();
        internal ReadLease(string ticket,string mission,string url,long rev,int desktopPid,long desktopCreated,int enginePid,long engineCreated)
        { TicketId=ticket;Mission=mission;Url=url;ScopeRevision=rev;DesktopPid=desktopPid;DesktopCreated=desktopCreated;EnginePid=enginePid;EngineCreated=engineCreated; }
        internal bool Expired { get { return clock.ElapsedMilliseconds>=5000; } }
    }

    internal bool EnsureRevocationEvents()
    {
        lock(gate) {
            if(eventsRegistered)return true;
            try {
                Microsoft.Win32.SystemEvents.SessionSwitch += OnSessionSwitch;
                try { Microsoft.Win32.SystemEvents.PowerModeChanged += OnPowerModeChanged; }
                catch { Microsoft.Win32.SystemEvents.SessionSwitch -= OnSessionSwitch;throw; }
                eventsRegistered=true;return true;
            } catch { Revoke();return false; }
        }
    }
    void OnSessionSwitch(object sender,Microsoft.Win32.SessionSwitchEventArgs args) { Revoke(); }
    void OnPowerModeChanged(object sender,Microsoft.Win32.PowerModeChangedEventArgs args)
    { if(args.Mode==Microsoft.Win32.PowerModes.Suspend||args.Mode==Microsoft.Win32.PowerModes.Resume)Revoke(); }
    internal void Revoke()
    {
        lock(gate) { missions=null;clientHash=nativeHash=engineHash=ownerSid=null;session=enginePid=0;engineCreated=0;lifetime=null;revision=checked(revision+1);if(listenerStop!=null)listenerStop.Set(); }
    }
    // Roll back only the exact failed setup, under the same lock as OpenReadOnly.
    // Revoke retains pending/consumed tickets and the listener drain fence.
    internal bool TryRevokeRevision(long expectedRevision)
    {
        lock(gate) {
            if(revision!=expectedRevision||missions==null)return false;
            Revoke();
            return true;
        }
    }
    static bool Hash(string value)
    { return value!=null&&value.Length==64&&value.Any(c=>c!='0')&&value.All(c=>(c>='0'&&c<='9')||(c>='a'&&c<='f')); }
    internal long OpenReadOnly(IDictionary<string,string> approved,string client,string native,string engine,string sid,int ownerSession,int pid,long created,long expectedRevision)
    {
        if(approved==null||approved.Count<1||approved.Count>3||!Hash(client)||!Hash(native)||!Hash(engine)||
            String.IsNullOrEmpty(sid)||ownerSession<=0||pid<=0||created<=0)throw new ArgumentException("VIA_OBSERVATION_POLICY");
        var copy=new Dictionary<string,string>(StringComparer.Ordinal);
        var urls=new HashSet<string>(StringComparer.Ordinal);
        foreach(var item in approved) {
            if(!new[]{"COMPANION","MEL_MAX","VIA_ONE"}.Contains(item.Key)||
                !System.Text.RegularExpressions.Regex.IsMatch(item.Value??"",@"\Ahttps://chatgpt\.com/c/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\z")||
                !urls.Add(item.Value))throw new ArgumentException("VIA_OBSERVATION_MISSION");
            copy.Add(item.Key,item.Value);
        }
        lock(gate) {
            if(revision!=expectedRevision)throw new InvalidOperationException("VIA_OBSERVATION_SETUP_REVOKED");
            if(pending!=null)throw new InvalidOperationException("VIA_OBSERVATION_EXCHANGE_NOT_DRAINED");
            if(listenerStop!=null)throw new InvalidOperationException("VIA_OBSERVATION_PREVIOUS_LISTENER_NOT_CLOSED");
            revision=checked(revision+1);
            missions=copy;clientHash=client;nativeHash=native;engineHash=engine;ownerSid=sid;
            session=ownerSession;enginePid=pid;engineCreated=created;lifetime=Stopwatch.StartNew();
            return revision;
        }
    }
    // One listener belongs to one exact revision. An old listener cannot
    // attach to renewed scope or revoke a newer generation during cleanup.
    internal bool AttachListener(long expectedRevision,ManualResetEvent stop)
    {
        lock(gate) {
            if(stop==null||listenerStop!=null||RemainingListenerMilliseconds(expectedRevision)<=0)return false;
            listenerStop=stop;return true;
        }
    }
    internal int RemainingListenerMilliseconds(long expectedRevision)
    {
        lock(gate) {
            if(revision!=expectedRevision||missions==null||lifetime==null)return 0;
            return (int)Math.Max(0,3600000-Math.Min(3600000,lifetime.ElapsedMilliseconds));
        }
    }
    internal void CloseListener(long expectedRevision,ManualResetEvent stop)
    {
        lock(gate) {
            if(!Object.ReferenceEquals(listenerStop,stop))return;
            if(revision==expectedRevision)Revoke();
            listenerStop=null;
        }
    }
    // Called only by the authenticated desktop/engine bridge after
    // independent OS checks. It is not a public request parser or endpoint.
    internal ReadLease TryBeginRead(string ticket,string mission,string url,string client,string native,string engine,string sid,
        int ownerSession,int pid,long created,long expectedRevision)
    {
        if(!Hash(ticket))return null;
        lock(gate) {
            if(pending!=null||consumedTickets.Contains(ticket)||consumedTickets.Count>=MaxConsumedObservationTickets||
                !Matches(mission,url,client,native,engine,sid,ownerSession,pid,created,expectedRevision))return null;
            using(var desktop=Process.GetCurrentProcess()) {
                if(desktop.SessionId!=ownerSession)return null;
                var lease=new ReadLease(ticket,mission,url,expectedRevision,desktop.Id,desktop.StartTime.ToUniversalTime().ToFileTimeUtc(),pid,created);
                // Consumed before dispatch, never restored on refusal or timeout.
                if(!consumedTickets.Add(ticket))return null;
                pending=lease;lastDrained=null;engineDispatchStarted=false;previewDeliveryStarted=false;
                return pending;
            }
        }
    }
    internal bool CanDeliver(ReadLease lease,string client,string native,string engine,string sid,int ownerSession,int pid,long created)
    {
        lock(gate) {
            return lease!=null&&Object.ReferenceEquals(pending,lease)&&!lease.Expired&&
                Matches(lease.Mission,lease.Url,client,native,engine,sid,ownerSession,pid,created,lease.ScopeRevision);
        }
    }
    // Serialize only initiation of an asynchronous write with local
    // revocation. No pipe wait, EndWrite, UIA or hashing under the gate.
    // Once BeginWrite starts, it may have transferred bytes even if it
    // throws. Never treat that exception as proof of non-dispatch.
    internal bool TryStartEngineDispatch(ReadLease lease,Func<bool> fresh,Action begin)
    {
        lock(gate) {
            if(lease==null||!Object.ReferenceEquals(pending,lease)||engineDispatchStarted||lease.Expired||
                RemainingListenerMilliseconds(lease.ScopeRevision)<=0||fresh==null||begin==null||!fresh())return false;
            engineDispatchStarted=true;
            begin();return true;
        }
    }
    internal bool TryStartPreviewDelivery(ReadLease lease,Func<bool> fresh,Action begin)
    {
        lock(gate) {
            if(lease==null||pending!=null||!Object.ReferenceEquals(lastDrained,lease)||previewDeliveryStarted||lease.Expired||
                RemainingListenerMilliseconds(lease.ScopeRevision)<=0||fresh==null||begin==null||!fresh())return false;
            previewDeliveryStarted=true;
            begin();return true;
        }
    }
    // Must only be called after the exact engine response, or confirmed
    // engine exit / cancellation and drained exchange. A timeout alone is
    // not drainage. A stale completion cannot release a subsequent lease.
    internal bool FinishDrained(ReadLease lease)
    {
        lock(gate) {
            if(lease==null||!Object.ReferenceEquals(pending,lease))return false;
            pending=null;lastDrained=lease;previewDeliveryStarted=false;return true;
        }
    }
    // Only the exact retained engine's observed exit is a drainage proof.
    internal void ConfirmEngineExit(Process process)
    {
        if(process==null)return;
        try {
            if(!process.HasExited)return;
            int id=process.Id;long created=process.StartTime.ToUniversalTime().ToFileTimeUtc();
            lock(gate) {
                if(pending!=null&&pending.EnginePid==id&&pending.EngineCreated==created)pending=null;
            }
        } catch { /* No proof, retain the fence. */ }
    }
    // A caller supplies independently checked OS peer/engine identities,
    // never request fields. This is a read-only scope check, not admission.
    internal bool Matches(string mission,string url,string client,string native,string engine,string sid,int ownerSession,int pid,long created,long expectedRevision)
    {
        lock(gate) {
            string target;
            return revision==expectedRevision&&missions!=null&&lifetime!=null&&lifetime.ElapsedMilliseconds<3600000&&
                missions.TryGetValue(mission??"",out target)&&target==url&&clientHash==client&&nativeHash==native&&
                engineHash==engine&&ownerSid==sid&&session==ownerSession&&enginePid==pid&&engineCreated==created;
        }
    }
}

// Internal result only. This is not a wire protocol or an authenticated
// client endpoint. The future handler must retain the approved ticket and
// expected window independently, correlate the exact lease and process
// generation, and revalidate client identity before publishing any result.
// Native independent foreground observation: no input, focus switch or
// conversation data. The owner-approved retained window must still match.
internal static class ViaObservationWindow
{
    static readonly string[] Fields={"hwnd","pid","thread","session","creation_filetime"};
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll",SetLastError=true)] static extern uint GetWindowThreadProcessId(IntPtr window,out uint process);
    static string Number(long n) { return n.ToString(System.Globalization.CultureInfo.InvariantCulture); }
    internal static bool MatchesIdentity(IDictionary<string,string> expected,IDictionary<string,string> actual)
    {
        if(expected==null||actual==null||expected.Count!=Fields.Length||actual.Count!=Fields.Length)return false;
        foreach(string name in Fields) {
            string left,right;
            if(!expected.TryGetValue(name,out left)||!actual.TryGetValue(name,out right)||left!=right||
                !System.Text.RegularExpressions.Regex.IsMatch(left??"",@"\A[1-9][0-9]{0,18}\z"))return false;
        }
        return true;
    }
    internal static bool ValidTicketInterval(IDictionary<string,string> ticket)
    {
        if(ticket==null)return false;
        string issuedText,expiresText;long issued,expires;
        if(!ticket.TryGetValue("issued_unix_ms",out issuedText)||!ticket.TryGetValue("expires_unix_ms",out expiresText)||
            !System.Text.RegularExpressions.Regex.IsMatch(issuedText??"",@"\A[1-9][0-9]{0,18}\z")||
            !System.Text.RegularExpressions.Regex.IsMatch(expiresText??"",@"\A[1-9][0-9]{0,18}\z")||
            !Int64.TryParse(issuedText,System.Globalization.NumberStyles.None,System.Globalization.CultureInfo.InvariantCulture,out issued)||
            !Int64.TryParse(expiresText,System.Globalization.NumberStyles.None,System.Globalization.CultureInfo.InvariantCulture,out expires))return false;
        long now=(DateTime.UtcNow.Ticks-new DateTime(1970,1,1,0,0,0,DateTimeKind.Utc).Ticks)/TimeSpan.TicksPerMillisecond;
        return issued>0&&expires>issued&&expires-issued<=30000&&issued<=now&&now<expires;
    }
    internal static bool MatchesForeground(IDictionary<string,string> expected,int ownerSession)
    { return MatchesIdentity(expected,CaptureForeground(ownerSession)); }
    internal static IDictionary<string,string> CaptureForeground(int ownerSession)
    {
        try {
            if(ownerSession<=0||!Environment.UserInteractive)return null;
            IntPtr hwnd=GetForegroundWindow();uint pid;
            if(hwnd==IntPtr.Zero||hwnd.ToInt64()<=0)return null;
            uint thread=GetWindowThreadProcessId(hwnd,out pid);
            if(thread==0||pid==0||pid>Int32.MaxValue)return null;
            using(var process=Process.GetProcessById((int)pid)) {
                if(process.HasExited||process.SessionId!=ownerSession||!String.Equals(process.ProcessName,"firefox",StringComparison.OrdinalIgnoreCase))return null;
                long created=process.StartTime.ToUniversalTime().ToFileTimeUtc();
                var actual=new Dictionary<string,string>(StringComparer.Ordinal){{"hwnd",Number(hwnd.ToInt64())},{"pid",Number(pid)},
                    {"thread",Number(thread)},{"session",Number(process.SessionId)},{"creation_filetime",Number(created)}};
                uint again;
                return !process.HasExited&&process.StartTime.ToUniversalTime().ToFileTimeUtc()==created&&
                    GetForegroundWindow()==hwnd&&GetWindowThreadProcessId(hwnd,out again)==thread&&again==pid?actual:null;
            }
        } catch { return null; }
    }
}

internal sealed class ViaObservationExchangeResult
{
    internal const string PartialPreviewDrained="PARTIAL_PREVIEW_DRAINED";
    internal const string RefusedDrained="REFUSED_DRAINED";
    internal const string UncertainNotDrained="UNCERTAIN_NOT_DRAINED";
    internal readonly string Outcome;
    internal readonly ViaObservationSession.ReadLease Lease;
    readonly byte[] preview;
    ViaObservationExchangeResult(string outcome,ViaObservationSession.ReadLease lease,byte[] content)
    { Outcome=outcome;Lease=lease;preview=content==null?null:(byte[])content.Clone(); }
    internal static ViaObservationExchangeResult Unbound()
    { return new ViaObservationExchangeResult(UncertainNotDrained,null,null); }
    // released is true only after FinishDrained accepted the identical lease
    // for a non-dispatched or authenticated completed engine exchange.
    // Unknown, stale and pre-admission outcomes are deliberately conservative.
    internal static ViaObservationExchangeResult FromCompletion(ViaObservationSession.ReadLease lease,bool released,byte[] content)
    {
        if(lease==null)return Unbound();
        if(!released)return new ViaObservationExchangeResult(UncertainNotDrained,lease,null);
        if(content==null||content.Length==0)return new ViaObservationExchangeResult(RefusedDrained,lease,null);
        return new ViaObservationExchangeResult(PartialPreviewDrained,lease,content);
    }
    internal static bool MatchesExchange(ViaObservationExchangeResult result,IDictionary<string,string> ticket,long revision,
        int desktopPid,long desktopCreated,int enginePid,long engineCreated)
    {
        if(result==null||result.Lease==null||ticket==null)return false;
        string id,mission,url;
        var lease=result.Lease;
        return ticket.TryGetValue("ticket_id",out id)&&ticket.TryGetValue("mission",out mission)&&ticket.TryGetValue("url",out url)&&
            lease.TicketId==id&&lease.Mission==mission&&lease.Url==url&&lease.ScopeRevision==revision&&
            lease.DesktopPid==desktopPid&&lease.DesktopCreated==desktopCreated&&lease.EnginePid==enginePid&&lease.EngineCreated==engineCreated;
    }
    internal byte[] CopyPreview()
    { return preview==null?null:(byte[])preview.Clone(); }
}

// Dedicated client transport, NOT the private desktop-engine pipe.
// Strict canonical request avoids duplicate keys, type coercion and escapes.
internal sealed class ViaObservationClientRequest
{
    internal const string Protocol="via.companion.local-observation-client.v1";
    internal const string PipeName="VIA.Companion.LocalObservation.v1";
    internal const int MaxRequest=4096,MaxResponse=400000;
    static readonly System.Text.RegularExpressions.Regex Pattern=new System.Text.RegularExpressions.Regex(
        @"\A\{""protocol"":""via\.companion\.local-observation-client\.v1"",""ticket"":\{""ticket_id"":""(?<id>[0-9a-f]{64})"",""mission"":""(?<mission>COMPANION|MEL_MAX|VIA_ONE)"",""url"":""(?<url>https://chatgpt\.com/c/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})"",""issued_unix_ms"":""(?<issued>[1-9][0-9]{0,18})"",""expires_unix_ms"":""(?<expires>[1-9][0-9]{0,18})""\},""window"":\{""hwnd"":""(?<hwnd>[1-9][0-9]{0,18})"",""pid"":""(?<pid>[1-9][0-9]{0,18})"",""thread"":""(?<thread>[1-9][0-9]{0,18})"",""session"":""(?<session>[1-9][0-9]{0,18})"",""creation_filetime"":""(?<created>[1-9][0-9]{0,18})""\},""scope_revision"":""(?<rev>[1-9][0-9]{0,18})"",""desktop_pid"":""(?<dpid>[1-9][0-9]{0,9})"",""desktop_creation_filetime"":""(?<dcreated>[1-9][0-9]{0,18})"",""engine_pid"":""(?<epid>[1-9][0-9]{0,9})"",""engine_creation_filetime"":""(?<ecreated>[1-9][0-9]{0,18})""\}\z",
        System.Text.RegularExpressions.RegexOptions.CultureInvariant);
    internal readonly int DesktopPid,EnginePid;
    internal readonly long DesktopCreated,EngineCreated,ScopeRevision;
    readonly Dictionary<string,string> ticket,window;
    internal IDictionary<string,string> Ticket {get{return new Dictionary<string,string>(ticket,StringComparer.Ordinal);}}
    internal IDictionary<string,string> Window {get{return new Dictionary<string,string>(window,StringComparer.Ordinal);}}
    ViaObservationClientRequest(Dictionary<string,string> t,Dictionary<string,string> w,int dp,long dc,int ep,long ec,long revision)
    {ticket=t;window=w;DesktopPid=dp;DesktopCreated=dc;EnginePid=ep;EngineCreated=ec;ScopeRevision=revision;}
    internal static ViaObservationClientRequest Parse(byte[] frame)
    {
        if(frame==null||frame.Length==0||frame.Length>MaxRequest||frame.Any(b=>b<32||b>126))return null;
        var m=Pattern.Match(Encoding.ASCII.GetString(frame));
        if(!m.Success||m.Groups["id"].Value==new string('0',64))return null;
        var inv=System.Globalization.CultureInfo.InvariantCulture;
        var none=System.Globalization.NumberStyles.None;
        int dp,ep;long dc,ec,revision;
        if(!Int32.TryParse(m.Groups["dpid"].Value,none,inv,out dp)||!Int32.TryParse(m.Groups["epid"].Value,none,inv,out ep)||dp==ep||
            !Int64.TryParse(m.Groups["dcreated"].Value,none,inv,out dc)||!Int64.TryParse(m.Groups["ecreated"].Value,none,inv,out ec)||!Int64.TryParse(m.Groups["rev"].Value,none,inv,out revision))return null;
        var t=new Dictionary<string,string>(StringComparer.Ordinal){{"ticket_id",m.Groups["id"].Value},{"mission",m.Groups["mission"].Value},
            {"url",m.Groups["url"].Value},{"issued_unix_ms",m.Groups["issued"].Value},{"expires_unix_ms",m.Groups["expires"].Value}};
        var w=new Dictionary<string,string>(StringComparer.Ordinal){{"hwnd",m.Groups["hwnd"].Value},{"pid",m.Groups["pid"].Value},
            {"thread",m.Groups["thread"].Value},{"session",m.Groups["session"].Value},{"creation_filetime",m.Groups["created"].Value}};
        if(!ViaObservationWindow.ValidTicketInterval(t))return null;
        return new ViaObservationClientRequest(t,w,dp,dc,ep,ec,revision);
    }
    internal bool MatchesGeneration(int dp,long dc,int ep,long ec)
    {return DesktopPid==dp&&DesktopCreated==dc&&EnginePid==ep&&EngineCreated==ec;}
    internal bool MatchesResult(ViaObservationExchangeResult result)
    {
        return result!=null&&result.Lease!=null&&ViaObservationExchangeResult.MatchesExchange(result,ticket,ScopeRevision,
            DesktopPid,DesktopCreated,EnginePid,EngineCreated);
    }
    internal byte[] EncodeResult(ViaObservationExchangeResult result,bool permitPreview)
    {
        if(!MatchesResult(result))return null;
        byte[] preview=result.CopyPreview();
        string outcome=result.Outcome;
        if(outcome==ViaObservationExchangeResult.PartialPreviewDrained&&!permitPreview) {
            outcome=ViaObservationExchangeResult.RefusedDrained;preview=null;
        }
        if(outcome==ViaObservationExchangeResult.PartialPreviewDrained) {
            if(preview==null||preview.Length==0||preview.Length>262144||preview[preview.Length-1]!=10)return null;
        }else if((outcome!=ViaObservationExchangeResult.RefusedDrained&&outcome!=ViaObservationExchangeResult.UncertainNotDrained)||preview!=null)return null;
        string digest="";
        if(preview!=null)using(var sha=SHA256.Create())digest=BitConverter.ToString(sha.ComputeHash(preview)).Replace("-","").ToLowerInvariant();
        var inv=System.Globalization.CultureInfo.InvariantCulture;
        var response=new Dictionary<string,string>{{"protocol","via.companion.local-observation-client-result.v1"},{"outcome",outcome},
            {"ticket_id",ticket["ticket_id"]},{"mission",ticket["mission"]},{"url",ticket["url"]},{"scope_revision",ScopeRevision.ToString(inv)},
            {"desktop_pid",DesktopPid.ToString(inv)},{"desktop_creation_filetime",DesktopCreated.ToString(inv)},
            {"engine_pid",EnginePid.ToString(inv)},{"engine_creation_filetime",EngineCreated.ToString(inv)},
            {"preview_b64",preview==null?"":Convert.ToBase64String(preview)},{"sha256",digest}};
        byte[] bytes=Encoding.ASCII.GetBytes(new JavaScriptSerializer{MaxJsonLength=MaxResponse}.Serialize(response));
        return bytes.Length<=MaxResponse?bytes:null;
    }
}

internal static class ViaObservationClientTransport
{
    // One connected pipe, one transaction, bound to the exact attended
    // listener scope. This routine never resends.
    internal static void ServeOne(System.IO.Pipes.NamedPipeServerStream pipe,long listenerRevision)
    {
        try {
            if(pipe==null||!pipe.IsConnected||!Environment.UserInteractive)return;
            var request=ViaObservationClientRequest.Parse(ViaLocalStatusIpc.ReadPreviewFrame(pipe,Stopwatch.StartNew(),ViaObservationClientRequest.MaxRequest));
            if(request==null||request.ScopeRevision!=listenerRevision||MelApp.LocalObservationSession.Revision!=listenerRevision)return;
            using(var self=Process.GetCurrentProcess())using(var owner=System.Security.Principal.WindowsIdentity.GetCurrent()) {
                int session=self.SessionId;string sid=owner.User.Value;
                using(var peer=ViaLocalStatusIpc.OpenObservationClientPeer(pipe,sid,session)) {
                    if(peer==null||peer.Id==self.Id)return;
                    long created=peer.StartTime.ToUniversalTime().ToFileTimeUtc();
                    string hash=ViaLocalStatusIpc.BinaryHash(peer.MainModule.FileName);
                    var result=MelApp.ReadLocalObservationFromClient(pipe,request.Ticket,request.Window,request);
                    if(!request.MatchesResult(result)||!ViaLocalStatusIpc.ObservationClientStillMatches(pipe,peer,created,sid,session,hash))return;
                    bool permit=result.Outcome==ViaObservationExchangeResult.PartialPreviewDrained&&MelApp.MayPublishObservationPreview(request,result,peer);
                    byte[] response=request.EncodeResult(result,permit);
                    if(response==null||!ViaLocalStatusIpc.ObservationClientStillMatches(pipe,peer,created,sid,session,hash))return;
                    if(permit&&!MelApp.MayPublishObservationPreview(request,result,peer)) {permit=false;response=request.EncodeResult(result,false);}
                    if(response==null)return;
                    var clock=Stopwatch.StartNew();
                    byte[] frame=ViaLocalStatusIpc.MakePreviewFrame(response,ViaObservationClientRequest.MaxResponse);
                    IAsyncResult write=null;
                    if(permit) {
                        if(!MelApp.LocalObservationSession.TryStartPreviewDelivery(result.Lease,
                            ()=>ViaObservationWindow.ValidTicketInterval(request.Ticket)&&clock.ElapsedMilliseconds<5000,
                            delegate {write=pipe.BeginWrite(frame,0,frame.Length,null,null);})) {
                            // No preview write started. Never retry a partially sent frame.
                            response=request.EncodeResult(result,false);
                            if(response==null||!ViaLocalStatusIpc.ObservationClientStillMatches(pipe,peer,created,sid,session,hash))return;
                            frame=ViaLocalStatusIpc.MakePreviewFrame(response,ViaObservationClientRequest.MaxResponse);
                            write=pipe.BeginWrite(frame,0,frame.Length,null,null);
                        }
                    }else write=pipe.BeginWrite(frame,0,frame.Length,null,null);
                    ViaLocalStatusIpc.WaitPreviewIo(write,clock);pipe.EndWrite(write);
                    // Keep the OS peer available for client post-read verification.
                    // Client closes the connection after settling its own I/O.
                    byte[] extra=new byte[1];var close=pipe.BeginRead(extra,0,1,null,null);
                    ViaLocalStatusIpc.WaitPreviewIo(close,clock);pipe.EndRead(close);
                }
            }
        }catch { /* EOF/timeout never implies drainage. Do not log preview text. */ }
    }
}

// A listener is started only by the attended desktop approval dialog.
// One worker, one connected client at a time; waits on pipe connection,
// revocation or the monotonic scope deadline. Never stops the engine.
internal static class ViaObservationClientListener
{
    internal static void Start(ViaObservationSession scope,long revision,string sid)
    {
        if(scope==null||String.IsNullOrEmpty(sid)||!Environment.UserInteractive)throw new InvalidOperationException("VIA_OBSERVATION_LISTENER_DENIED");
        var stop=new ManualResetEvent(false);
        if(!scope.AttachListener(revision,stop)){stop.Dispose();throw new InvalidOperationException("VIA_OBSERVATION_LISTENER_SCOPE");}
        System.IO.Pipes.NamedPipeServerStream first=null;
        try {
            first=ViaLocalStatusIpc.OpenProtectedPipe(ViaObservationClientRequest.PipeName,sid);
            var thread=new Thread(()=>Run(scope,revision,sid,stop,first)){IsBackground=true,Name="VIA read-only observation client"};
            thread.Start();
        }catch {
            if(first!=null)first.Dispose();
            scope.CloseListener(revision,stop);stop.Dispose();throw;
        }
    }
    static void Run(ViaObservationSession scope,long revision,string sid,ManualResetEvent stop,System.IO.Pipes.NamedPipeServerStream first)
    {
        System.IO.Pipes.NamedPipeServerStream next=first;
        try {
            while(!stop.WaitOne(0)&&scope.RemainingListenerMilliseconds(revision)>0) {
                using(var pipe=next??ViaLocalStatusIpc.OpenProtectedPipe(ViaObservationClientRequest.PipeName,sid)) {
                    next=null;
                    var wait=pipe.BeginWaitForConnection(null,null);
                    if(WaitHandle.WaitAny(new WaitHandle[]{stop,wait.AsyncWaitHandle},scope.RemainingListenerMilliseconds(revision))!=1)break;
                    pipe.EndWaitForConnection(wait);
                    if(stop.WaitOne(0)||scope.RemainingListenerMilliseconds(revision)<=0)break;
                    ViaObservationClientTransport.ServeOne(pipe,revision);
                }
            }
        }catch { /* Stop on listener failure; do not spin, log content or retry. */ }
        finally {
            if(next!=null)try{next.Dispose();}catch{}
            scope.CloseListener(revision,stop);stop.Dispose();
        }
    }
}

// One bounded accept on a dedicated local pipe. The attended host owns the
// scope and stop event; this adapter never opens an authority or retries.
// The caller retains the authenticated connection only on success.
internal static class ViaImmediateListenerAdmission
{
    // Construct the matcher only from the retained native preparation.
    // The host still obtains the consent revision from its protected store
    // and independently checks STOP, current peer, target and lane ownership.
    internal static Func<ViaLocalImmediateActionRequestV2,bool> BindPrepared(
        string[] retainedFields,string retainedNonce,long consentRevision)
    {
        if(consentRevision<=0)throw new ArgumentException("IMMEDIATE_V2_LISTENER_CONSENT_REVISION");
        var pair=ViaLocalOnDemandActivation.ParseEngineFields(retainedFields,retainedNonce);
        var bound=ViaLocalOnDemandActivation.Build(pair.Item1,pair.Item2);
        int session=pair.Item1.Session;
        string client=pair.Item2.ClientHash;
        long observed=pair.Item2.Observed,validUntil=pair.Item2.ValidUntil;
        return request=>{
            if(request==null)return false;
            long now=DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
            if(request.ActionId!=bound.ActionId||request.Attempt!=bound.Attempt||
                request.PayloadSha256!=bound.PayloadHash||request.TargetSha256!=bound.TargetHash||
                request.ContextSha256!=bound.ContextHash||request.ClientSha256!=client||
                request.NativeSha256!=bound.NativeHash||request.EngineSha256!=bound.EngineHash||
                request.Session!=session)return false;
            if(request.Phase=="BEFORE")
                return now>=observed&&now<validUntil&&String.IsNullOrEmpty(request.NativeNonce)&&request.ConsentRevision==0;
            if(request.Phase!="TRY_ONCE"&&request.Phase!="AFTER")return false;
            // AFTER may follow an already completed action after preparation expiry.
            // The retained sequence still requires the exact durable receipt digest.
            return request.NativeNonce==bound.Nonce&&request.ConsentRevision==consentRevision&&
                (request.Phase=="AFTER"||(now>=observed&&now<validUntil));
        };
    }

    internal static ViaImmediateAuthenticatedConnection AcceptPrepared(
        System.IO.Pipes.NamedPipeServerStream pipe,WaitHandle stop,Func<bool> scopeCurrent,
        ViaLocalImmediateActionSequenceGuard sequence,string[] retainedFields,string retainedNonce,
        long consentRevision,string sid,int session,string client,string native,string engine)
    {
        if(pipe==null)throw new ArgumentNullException("pipe");
        Func<ViaLocalImmediateActionRequestV2,bool> matches;
        try { matches=BindPrepared(retainedFields,retainedNonce,consentRevision); }
        catch { pipe.Dispose();throw; }
        return AcceptOne(pipe,stop,scopeCurrent,sequence,matches,sid,session,client,native,engine);
    }

    internal static ViaImmediateAuthenticatedConnection AcceptOne(
        System.IO.Pipes.NamedPipeServerStream pipe,WaitHandle stop,Func<bool> scopeCurrent,
        ViaLocalImmediateActionSequenceGuard sequence,Func<ViaLocalImmediateActionRequestV2,bool> requestMatches,
        string sid,int session,string client,string native,string engine)
    {
        if(pipe==null)throw new ArgumentNullException("pipe");
        ViaImmediateAuthenticatedConnection connection=null;
        bool handed=false;
        try {
            if(stop==null||scopeCurrent==null||sequence==null||requestMatches==null||stop.WaitOne(0)||!scopeCurrent())
                throw new InvalidOperationException("IMMEDIATE_V2_LISTENER_SCOPE");
            var clock=Stopwatch.StartNew();
            var wait=pipe.BeginWaitForConnection(null,null);
            int remaining=Math.Max(0,5000-(int)Math.Min(5000,clock.ElapsedMilliseconds));
            if(remaining==0||WaitHandle.WaitAny(new WaitHandle[]{stop,wait.AsyncWaitHandle},remaining)!=1)
                throw new TimeoutException("IMMEDIATE_V2_LISTENER_WAIT");
            pipe.EndWaitForConnection(wait);
            if(stop.WaitOne(0)||!scopeCurrent()||clock.ElapsedMilliseconds>=5000)
                throw new InvalidOperationException("IMMEDIATE_V2_LISTENER_SCOPE");
            connection=ViaImmediateAuthenticatedConnection.Read(pipe,clock,sid,session,client,native,engine,
                ()=>!stop.WaitOne(0)&&scopeCurrent());
            if(stop.WaitOne(0)||!scopeCurrent()||!connection.PeerStillMatches())
                throw new InvalidOperationException("IMMEDIATE_V2_LISTENER_SCOPE");
            // Match the exact retained preparation before consuming any phase.
            // Authentication of the peer alone does not bind an action or target.
            if(!requestMatches(connection.Request))
                throw new InvalidOperationException("IMMEDIATE_V2_LISTENER_REQUEST_BINDING");
            if(stop.WaitOne(0)||!scopeCurrent()||!connection.PeerStillMatches())
                throw new InvalidOperationException("IMMEDIATE_V2_LISTENER_SCOPE");
            // Use the host's retained sequence, not one created per pipe.
            // A duplicate or out-of-order phase closes the connection before dispatch.
            sequence.Accept(connection.Request);
            if(stop.WaitOne(0)||!scopeCurrent()||!connection.PeerStillMatches())
                throw new InvalidOperationException("IMMEDIATE_V2_LISTENER_SCOPE");
            handed=true;
            return connection;
        } finally {
            if(!handed) {
                if(connection!=null)connection.Dispose();
                else pipe.Dispose();
            }
        }
    }
}

// A retained, synchronous host session. The existing engine owns the lane,
// current scope predicate and dispatch implementation. This class creates no
// worker, execution grant, signing key or automatic production registration.
internal sealed class ViaImmediatePreparedListener : IDisposable
{
    readonly ViaLocalImmediateActionSequenceGuard sequence=new ViaLocalImmediateActionSequenceGuard();
    readonly Func<ViaLocalImmediateActionRequestV2,bool> matches;
    readonly Func<bool> scopeCurrent;
    readonly WaitHandle stop;
    readonly string sid,client,native,engine;
    readonly int session,ownerThread;
    bool closed,serving;
    internal ViaImmediatePreparedListener(string[] fields,string nonce,long revision,
        WaitHandle stop,Func<bool> scopeCurrent,string sid,int session,string client,string native,string engine)
    {
        if(stop==null||scopeCurrent==null||stop.WaitOne(0)||!scopeCurrent())
            throw new InvalidOperationException("IMMEDIATE_V2_LISTENER_SCOPE");
        var pair=ViaLocalOnDemandActivation.ParseEngineFields(fields,nonce);
        if(pair.Item1.Session!=session||pair.Item2.ClientHash!=client||
            pair.Item2.NativeHash!=native||pair.Item2.EngineHash!=engine||
            String.IsNullOrEmpty(sid))
            throw new InvalidOperationException("IMMEDIATE_V2_LISTENER_HOST_BINDING");
        matches=ViaImmediateListenerAdmission.BindPrepared(fields,nonce,revision);
        this.stop=stop;this.scopeCurrent=scopeCurrent;this.sid=sid;this.session=session;
        this.client=client;this.native=native;this.engine=engine;
        ownerThread=Thread.CurrentThread.ManagedThreadId;
    }
    void RequireOwner()
    {
        if(Thread.CurrentThread.ManagedThreadId!=ownerThread)
            throw new InvalidOperationException("IMMEDIATE_V2_LISTENER_HOST_THREAD");
    }
    internal void ServeNext(Action<ViaImmediateAuthenticatedConnection,ViaLocalImmediateActionSequenceGuard> dispatch)
    {
        RequireOwner();
        if(closed||serving||dispatch==null||sequence.CurrentPhase=="AFTER")
            throw new InvalidOperationException("IMMEDIATE_V2_LISTENER_HOST_STATE");
        serving=true;
        try {
            if(stop.WaitOne(0)||!scopeCurrent())
                throw new InvalidOperationException("IMMEDIATE_V2_LISTENER_SCOPE");
            string prefix=@"\\.\pipe\";
            string fullName=ViaLocalImmediateActionRequestV2.PipeName;
            if(!fullName.StartsWith(prefix,StringComparison.Ordinal))
                throw new InvalidOperationException("IMMEDIATE_V2_LISTENER_PIPE_NAME");
            using(var pipe=ViaLocalStatusIpc.OpenProtectedPipe(fullName.Substring(prefix.Length),sid))
            using(var connection=ViaImmediateListenerAdmission.AcceptOne(pipe,stop,
                ()=>!closed&&scopeCurrent(),sequence,matches,sid,session,client,native,engine)) {
                if(!connection.PeerStillMatches()||stop.WaitOne(0)||closed||!scopeCurrent())
                    throw new InvalidOperationException("IMMEDIATE_V2_LISTENER_SCOPE");
                dispatch(connection,sequence);
                if(!connection.DeliveryCompleted)
                    throw new InvalidOperationException("IMMEDIATE_V2_LISTENER_NO_COMPLETED_DELIVERY");
                if(!connection.HasNextPhase)closed=true;
            }
            if(sequence.CurrentPhase=="AFTER")closed=true;
        } catch {closed=true;throw;}
        finally {serving=false;}
    }
    public void Dispose()
    {
        RequireOwner();
        closed=true;
    }
}

// One authenticated local connection and at most one response delivery.
// The attended host supplies the exact approved scope, phase and public
// pins. This class does not start a listener, dispatch an action or sign.
internal sealed class ViaImmediateAuthenticatedConnection : IDisposable
{
    readonly System.IO.Pipes.NamedPipeServerStream pipe;
    readonly Stopwatch clock;
    readonly Process peer;
    readonly string sid,client;
    readonly int session;
    readonly long created;
    readonly ViaLocalImmediateActionRequestV2 request;
    readonly Func<bool> scopeCurrent;
    int responseAttempted;
    bool deliveryCompleted,hasNextPhase;
    internal bool DeliveryCompleted {get{return deliveryCompleted;}}
    internal bool HasNextPhase {get{return deliveryCompleted&&hasNextPhase;}}
    internal static bool OutcomeContinues(string phase,string outcome)
    {
        return (phase=="BEFORE"&&outcome=="READY")||(phase=="TRY_ONCE"&&outcome=="completed");
    }
    ViaImmediateAuthenticatedConnection(System.IO.Pipes.NamedPipeServerStream pipe,
        Stopwatch clock,Process peer,string sid,int session,string client,ViaLocalImmediateActionRequestV2 request,
        Func<bool> scopeCurrent)
    {
        this.pipe=pipe;this.clock=clock;this.peer=peer;this.sid=sid;this.session=session;
        this.client=client;this.request=request;this.scopeCurrent=scopeCurrent;created=request.ProcessCreationFiletime;
    }
    internal ViaLocalImmediateActionRequestV2 Request {get{return request;}}
    internal static ViaImmediateAuthenticatedConnection Read(System.IO.Pipes.NamedPipeServerStream pipe,
        Stopwatch clock,string sid,int session,string client,string native,string engine,Func<bool> scopeCurrent)
    {
        Process peer=null;
        try {
            if(scopeCurrent==null||!scopeCurrent())throw new InvalidOperationException("IMMEDIATE_V2_RESPONSE_SCOPE");
            var request=ViaLocalStatusIpc.ReadAuthenticatedImmediateRequest(pipe,clock,sid,session,
                client,native,engine,out peer);
            return new ViaImmediateAuthenticatedConnection(pipe,clock,peer,sid,session,client,request,scopeCurrent);
        } catch { if(peer!=null)peer.Dispose();if(pipe!=null)pipe.Dispose();throw; }
    }
    internal bool PeerStillMatches()
    {
        return clock.ElapsedMilliseconds<5000&&
            ViaLocalStatusIpc.ObservationClientStillMatches(pipe,peer,created,sid,session,client);
    }
    void RequireScope()
    {
        if(!scopeCurrent())throw new InvalidOperationException("IMMEDIATE_V2_RESPONSE_SCOPE");
    }
    // A verified signature is not authorization. The retained listener scope
    // is checked before delivery; the host must also check its native phase.
    // Mark attempted before validation/write: never retransmit after failure.
    internal void Deliver(byte[] response,string receiptX,string receiptY,
        string attestationX,string attestationY,long lastRevision)
    {
        if(Interlocked.Exchange(ref responseAttempted,1)!=0)
            throw new InvalidOperationException("IMMEDIATE_V2_RESPONSE_ALREADY_ATTEMPTED");
        RequireScope();
        if(!PeerStillMatches())throw new InvalidOperationException("IMMEDIATE_V2_RESPONSE_PEER_CHANGED");
        string verifiedOutcome;
        byte[] frame=ViaLocalImmediateResponseFrame.Verify(request,response,receiptX,receiptY,
            attestationX,attestationY,lastRevision,DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(),out verifiedOutcome);
        if(!PeerStillMatches())throw new InvalidOperationException("IMMEDIATE_V2_RESPONSE_PEER_CHANGED");
        RequireScope();
        var write=pipe.BeginWrite(frame,0,frame.Length,null,null);
        ViaLocalStatusIpc.WaitPreviewIo(write,clock);pipe.EndWrite(write);
        // Keep the connection alive for the Go client's post-read identity
        // check. EOF is not action evidence and is never a retry signal.
        var extra=new byte[1];
        var close=pipe.BeginRead(extra,0,1,null,null);
        ViaLocalStatusIpc.WaitPreviewIo(close,clock);
        if(pipe.EndRead(close)!=0)throw new InvalidDataException("IMMEDIATE_V2_RESPONSE_EXTRA_FRAME");
        hasNextPhase=OutcomeContinues(request.Phase,verifiedOutcome);
        deliveryCompleted=true;
    }
    public void Dispose()
    { try {pipe.Dispose();}finally{peer.Dispose();} }
}

internal sealed class ViaLocalStatusIpc : IDisposable
{
    internal const string Protocol = "via.companion.local-status.v1";
    internal const string PipeName = "VIA.Companion.LocalStatus.v1";
    const string KeyName = "VIA.Companion.LocalStatus.v1";
    static string PublicPath { get { return Path.Combine(MelApp.MelDir,"via-local-status-public.json"); } }
    readonly string name, approvedHash;
    readonly CngKey key;
    readonly Func<string[]> snapshot;
    readonly Action<string> diagnostic;
    // A separate instance and pipe, never the existing status endpoint.
    // The future producer must supply already durable authoritative terminal
    // evidence from the native journal. No runtime source is wired here.
    Func<ViaLocalActionReceiptContract.Query,LocalTerminalEvidence> terminalSource;
    string receiptNativeHash,receiptEngineHash;
    Func<FileStream> receiptPinCheck;
    internal sealed class LocalTerminalEvidence
    {
        internal readonly string ActionId,PayloadHash,TargetHash,ContextHash,EvidenceHash,NativeHash,EngineHash;
        internal readonly int Attempt;
        internal readonly long Revision;
        internal LocalTerminalEvidence(string actionId,int attempt,string payload,string target,string context,string evidence,long revision,string nativeHash,string engineHash)
        { ActionId=actionId;Attempt=attempt;PayloadHash=payload;TargetHash=target;ContextHash=context;EvidenceHash=evidence;Revision=revision;NativeHash=nativeHash;EngineHash=engineHash; }
    }
    readonly ManualResetEvent stopping = new ManualResetEvent(false);
    readonly object gate = new object();
    readonly Dictionary<string,long> seen = new Dictionary<string,long>();
    System.IO.Pipes.NamedPipeServerStream active;
    Thread thread;
    readonly int session, pid;
    readonly string sid;
    [StructLayout(LayoutKind.Sequential)] struct SecurityAttributes { public int length; public IntPtr descriptor; public int inherit; }
    [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)]
    static extern Microsoft.Win32.SafeHandles.SafePipeHandle CreateNamedPipe(string name,uint openMode,uint pipeMode,uint instances,uint outSize,uint inSize,uint timeout,ref SecurityAttributes sa);
    [DllImport("kernel32.dll",SetLastError=true)] static extern bool GetNamedPipeClientProcessId(Microsoft.Win32.SafeHandles.SafePipeHandle pipe,out uint id);
    [DllImport("kernel32.dll",SetLastError=true)] static extern bool ProcessIdToSessionId(uint id,out uint session);
    [DllImport("kernel32.dll")] static extern IntPtr GetCurrentThread();
    [DllImport("kernel32.dll",SetLastError=true)] static extern bool CloseHandle(IntPtr handle);
    [DllImport("advapi32.dll",SetLastError=true)] static extern bool OpenThreadToken(IntPtr thread,uint access,bool openAsSelf,out IntPtr token);
    [DllImport("advapi32.dll",SetLastError=true)] static extern bool OpenProcessToken(IntPtr process,uint access,out IntPtr token);
    [DllImport("advapi32.dll",SetLastError=true)] static extern bool GetTokenInformation(IntPtr token,int info,IntPtr data,int size,out int needed);
    // SecurityIdentification only permits inspection. Query the actual thread token
    // with OpenAsSelf; never fall back to the server's own identity.
    static string TokenSid(IntPtr token)
    {
        int size;
        GetTokenInformation(token,1,IntPtr.Zero,0,out size);
        if(size<=0||size>65536)throw new InvalidDataException("LOCAL_TOKEN_SIZE");
        IntPtr data=Marshal.AllocHGlobal(size);
        try {
            int actual;
            if(!GetTokenInformation(token,1,data,size,out actual)||actual<IntPtr.Size)throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
            return new System.Security.Principal.SecurityIdentifier(Marshal.ReadIntPtr(data)).Value;
        } finally { Marshal.FreeHGlobal(data); }
    }
    static string ThreadSid()
    {
        IntPtr token;
        if(!OpenThreadToken(GetCurrentThread(),8,true,out token))throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
        try{return TokenSid(token);}finally{CloseHandle(token);}
    }
    internal static string ProcessSid(Process process)
    {
        IntPtr token;
        if(!OpenProcessToken(process.Handle,8,out token))throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
        try{return TokenSid(token);}finally{CloseHandle(token);}
    }
    static string Hex(byte[] value) { return BitConverter.ToString(value).Replace("-","").ToLowerInvariant(); }
    static bool IsHex(string value,int length) { return value!=null && value.Length==length && value.All(c=>(c>='0'&&c<='9')||(c>='a'&&c<='f')); }
    internal static string BinaryHash(string path)
    {
        var full=Path.GetFullPath(path);
        if (new DriveInfo(Path.GetPathRoot(full)).DriveType!=DriveType.Fixed) throw new InvalidDataException("LOCAL_BINARY_REQUIRED");
        for (string part=full; !String.IsNullOrEmpty(part); part=Path.GetDirectoryName(part))
            if ((File.GetAttributes(part)&FileAttributes.ReparsePoint)!=0) throw new InvalidDataException("LOCAL_BINARY_REPARSE");
        using(var file=new FileStream(full,FileMode.Open,FileAccess.Read,FileShare.Read))
        using(var sha=SHA256.Create()) {
            if(file.Length<=0||file.Length>128L*1024*1024)throw new InvalidDataException("LOCAL_BINARY_SIZE");
            return Hex(sha.ComputeHash(file));
        }
    }
    static long Now() { return DateTimeOffset.UtcNow.ToUnixTimeSeconds(); }
    static byte[] Digest(string challenge,int serverPid,int serverSession,string version,string state,long issued)
    {
        var inv=System.Globalization.CultureInfo.InvariantCulture;
        string canonical=String.Join("\n",new[]{Protocol,challenge,serverPid.ToString(inv),serverSession.ToString(inv),version,"LOCAL_ONLY",state,issued.ToString(inv)})+"\n";
        using(var sha=SHA256.Create()) return sha.ComputeHash(Encoding.ASCII.GetBytes(canonical));
    }
    static Dictionary<string,object> PublicFields(CngKey k,string clientHash)
    {
        byte[] blob=k.Export(CngKeyBlobFormat.EccPublicBlob);
        if(blob.Length!=72||BitConverter.ToUInt32(blob,0)!=0x31534345||BitConverter.ToInt32(blob,4)!=32)throw new InvalidDataException("LOCAL_KEY_INVALID");
        return new Dictionary<string,object>{{"protocol",Protocol},{"x",Hex(blob.Skip(8).Take(32).ToArray())},{"y",Hex(blob.Skip(40).Take(32).ToArray())},{"client_sha256",clientHash}};
    }
    // Explicit attended provisioning. No automatic key creation or replacement on startup.
    internal static void Provision()
    {
        if(!Environment.UserInteractive||Process.GetCurrentProcess().SessionId==0)throw new InvalidOperationException("INTERACTIVE_SESSION_REQUIRED");
        using(var picker=new OpenFileDialog{Title="Sélectionner le binaire SUPERVISION LITE approuvé",Filter="Exécutable Windows (*.exe)|*.exe",CheckFileExists=true,Multiselect=false}) {
            if(picker.ShowDialog()!=DialogResult.OK)return;
            string hash=BinaryHash(picker.FileName);
            if(MessageBox.Show("Autoriser uniquement ce binaire à lire le statut local ?\nSHA-256 : "+hash+"\nAucune autorisation de pilotage Windows n'est accordée.","VIA — IPC local",MessageBoxButtons.YesNo,MessageBoxIcon.Question)!=DialogResult.Yes)return;
            var parameters=new CngKeyCreationParameters{ExportPolicy=CngExportPolicies.None,KeyUsage=CngKeyUsages.Signing};
            using(var k=CngKey.Exists(KeyName)?CngKey.Open(KeyName):CngKey.Create(CngAlgorithm.ECDsaP256,KeyName,parameters)) {
                Directory.CreateDirectory(MelApp.MelDir);
                string temp=PublicPath+"."+Guid.NewGuid().ToString("N")+".tmp";
                try {
                    File.WriteAllText(temp,new JavaScriptSerializer().Serialize(PublicFields(k,hash)),new UTF8Encoding(false));
                    if(File.Exists(PublicPath))File.Replace(temp,PublicPath,null);else File.Move(temp,PublicPath);
                } finally { if(File.Exists(temp))File.Delete(temp); }
            }
            MessageBox.Show("Clé publique et empreinte enregistrées dans :\n"+PublicPath+"\nRedémarrer Companion. Transmettre uniquement la clé publique à LITE.","VIA — IPC local");
        }
    }
    static string ReadStatusPublicForReceiptProvision()
    {
        string full=Path.GetFullPath(PublicPath);
        if(new DriveInfo(Path.GetPathRoot(full)).DriveType!=DriveType.Fixed)throw new IOException("LOCAL_STATUS_PIN_PATH");
        for(string part=full;!String.IsNullOrEmpty(part);part=Path.GetDirectoryName(part))
            if((File.GetAttributes(part)&FileAttributes.ReparsePoint)!=0)throw new IOException("LOCAL_STATUS_PIN_REPARSE");
        using(var stream=new FileStream(full,FileMode.Open,FileAccess.Read,FileShare.Read)) {
            if(stream.Length<=0||stream.Length>4096)throw new IOException("LOCAL_STATUS_PIN_SIZE");
            byte[] data=new byte[(int)stream.Length];int offset=0;
            while(offset<data.Length){int n=stream.Read(data,offset,data.Length-offset);if(n==0)throw new EndOfStreamException();offset+=n;}
            if(stream.Length!=data.Length)throw new IOException("LOCAL_STATUS_PIN_CHANGED");
            return new UTF8Encoding(false,true).GetString(data);
        }
    }

    // Separate attended key provisioning only, no pipe or control grant.
    // The existing status key and exact approved client pin must already
    // be present. Neither existing key nor public pin file is overwritten.
    internal static void ProvisionActionReceipt()
    {
        using(var process=Process.GetCurrentProcess())
            if(!Environment.UserInteractive||process.SessionId<=0)throw new InvalidOperationException("INTERACTIVE_SESSION_REQUIRED");
        string snapshot=ReadStatusPublicForReceiptProvision();
        var cfg=new JavaScriptSerializer{MaxJsonLength=4096}.Deserialize<Dictionary<string,object>>(snapshot);
        if(cfg==null||cfg.Count!=4||!cfg.ContainsKey("protocol")||!Object.Equals(cfg["protocol"],Protocol)||
           !cfg.ContainsKey("client_sha256")||!IsHex(cfg["client_sha256"] as string,64)||
           !cfg.ContainsKey("x")||!IsHex(cfg["x"] as string,64)||!cfg.ContainsKey("y")||!IsHex(cfg["y"] as string,64))
            throw new InvalidDataException("LOCAL_STATUS_PIN_INVALID");
        using(var picker=new OpenFileDialog{Title="Sélectionner le même binaire SUPERVISION LITE approuvé",Filter="Exécutable Windows (*.exe)|*.exe",CheckFileExists=true,Multiselect=false}) {
            if(picker.ShowDialog()!=DialogResult.OK)return;
            string hash=BinaryHash(picker.FileName);
            if(hash!=(string)cfg["client_sha256"])throw new InvalidDataException("LOCAL_RECEIPT_CLIENT_PIN_MISMATCH");
            if(MessageBox.Show("Créer une clé distincte pour les reçus locaux de ce binaire ?\nSHA-256 : "+hash+
                "\nAucune exécution, clôture automatique, connexion IPC ou autorisation Windows n'est accordée.",
                "VIA — clé de reçus",MessageBoxButtons.YesNo,MessageBoxIcon.Question,MessageBoxDefaultButton.Button2)!=DialogResult.Yes)return;
            if(BinaryHash(picker.FileName)!=hash||ReadStatusPublicForReceiptProvision()!=snapshot)
                throw new InvalidDataException("LOCAL_RECEIPT_PROVISION_PINS_CHANGED");
            string output=ViaLocalActionReceiptContract.ProvisionOwnerReceiptKey(MelApp.MelDir,hash,(string)cfg["x"],(string)cfg["y"]);
            MessageBox.Show("Clé dédiée créée. Seuls les paramètres publics sont enregistrés dans :\n"+output+
                "\nAucun service n'a été activé.","VIA — clé de reçus");
        }
    }

    // Explicit attended approval for a third, independent signing purpose.
    // The existing status and receipt permissions are not expanded.
    internal static void ProvisionActionAttestation()
    {
        using(var process=Process.GetCurrentProcess())
            if(!Environment.UserInteractive||process.SessionId<=0||
                Thread.CurrentThread.GetApartmentState()!=ApartmentState.STA)
                throw new InvalidOperationException("INTERACTIVE_SESSION_REQUIRED");
        string path=Path.Combine(MelApp.MelDir,ViaLocalActionReceiptContract.ReceiptPublicFileName);
        string snapshot;
        if((File.GetAttributes(path)&(FileAttributes.Directory|FileAttributes.ReparsePoint))!=0)
            throw new IOException("LOCAL_RECEIPT_PUBLIC_PATH");
        using(var stream=new FileStream(path,FileMode.Open,FileAccess.Read,FileShare.Read)) {
            if(stream.Length<=0||stream.Length>4096)throw new IOException("LOCAL_RECEIPT_PUBLIC_SIZE");
            byte[] data=new byte[(int)stream.Length];int offset=0;
            while(offset<data.Length){int n=stream.Read(data,offset,data.Length-offset);if(n==0)throw new EndOfStreamException();offset+=n;}
            if(stream.Length!=data.Length)throw new IOException("LOCAL_RECEIPT_PUBLIC_CHANGED");
            snapshot=new UTF8Encoding(false,true).GetString(data);
        }
        var cfg=new JavaScriptSerializer{MaxJsonLength=4096}.Deserialize<Dictionary<string,object>>(snapshot);
        if(cfg==null||cfg.Count!=6||!cfg.ContainsKey("protocol")||
            !Object.Equals(cfg["protocol"],"via.companion.local-action-receipt.v1"))
            throw new InvalidDataException("LOCAL_RECEIPT_PIN_INVALID");
        foreach(string field in new[]{"client_sha256","x","y","status_x","status_y"})
            if(!cfg.ContainsKey(field)||!IsHex(cfg[field] as string,64))
                throw new InvalidDataException("LOCAL_RECEIPT_PIN_INVALID");
        string hash=(string)cfg["client_sha256"],rx=(string)cfg["x"],ry=(string)cfg["y"],
            sx=(string)cfg["status_x"],sy=(string)cfg["status_y"];
        using(var pins=ViaLocalActionReceiptContract.OpenApprovedPublicFile(MelApp.MelDir,hash,rx,ry,sx,sy))
        using(var receipt=ViaLocalActionReceiptContract.OpenPinnedReceiptKey(rx,ry,sx,sy))
        using(var picker=new OpenFileDialog{Title="Sélectionner le même binaire SUPERVISION LITE approuvé",
            Filter="Exécutable Windows (*.exe)|*.exe",CheckFileExists=true,Multiselect=false}) {
            if(picker.ShowDialog()!=DialogResult.OK)return;
            if(BinaryHash(picker.FileName)!=hash)throw new InvalidDataException("LOCAL_ATTESTATION_CLIENT_PIN_MISMATCH");
            if(MessageBox.Show("Créer une clé indépendante pour signer les attestations locales BEFORE et AFTER ?"+
                "\nSHA-256 du binaire : "+hash+"\nClé de reçus X : "+rx+"\nClé de reçus Y : "+ry+
                "\nClé de statut X : "+sx+"\nClé de statut Y : "+sy+
                "\nAucune exécution, activation de service ou autorisation Windows n’est accordée.",
                "VIA — clé d’attestation",MessageBoxButtons.YesNo,MessageBoxIcon.Question,
                MessageBoxDefaultButton.Button2)!=DialogResult.Yes)return;
            if(BinaryHash(picker.FileName)!=hash)throw new InvalidDataException("LOCAL_ATTESTATION_CLIENT_PIN_CHANGED");
            string output=ViaLocalActionReceiptContract.ProvisionOwnerAttestationKey(MelApp.MelDir,hash,rx,ry,sx,sy);
            MessageBox.Show("Clé dédiée créée. Paramètres publics :\n"+output+
                "\nAucun service n’a été activé.","VIA — clé d’attestation");
        }
    }

    internal static ViaLocalStatusIpc StartIfProvisioned(Func<string[]> snapshot)
    {
        if(!Environment.UserInteractive||Process.GetCurrentProcess().SessionId==0||!File.Exists(PublicPath)||!CngKey.Exists(KeyName))return null;
        var cfg=new JavaScriptSerializer().Deserialize<Dictionary<string,object>>(File.ReadAllText(PublicPath));
        if(!cfg.ContainsKey("client_sha256")||!IsHex(cfg["client_sha256"] as string,64))throw new InvalidDataException("LOCAL_CLIENT_PIN_INVALID");
        var k=CngKey.Open(KeyName);
        try {
            var fields=PublicFields(k,(string)cfg["client_sha256"]);
            if(!cfg.ContainsKey("x")||!cfg.ContainsKey("y")||!Object.Equals(fields["x"],cfg["x"])||!Object.Equals(fields["y"],cfg["y"]))throw new InvalidDataException("LOCAL_KEY_PIN_MISMATCH");
            var server=new ViaLocalStatusIpc(PipeName,(string)cfg["client_sha256"],k,snapshot);
            server.Start();return server;
        } catch { k.Dispose();throw; }
    }
    internal ViaLocalStatusIpc(string pipeName,string hash,CngKey signingKey,Func<string[]> readSnapshot,Action<string> report=null)
    {
        name=pipeName;approvedHash=hash;key=signingKey;snapshot=readSnapshot;diagnostic=report;
        using(var p=Process.GetCurrentProcess()){session=p.SessionId;pid=p.Id;}
        using(var id=System.Security.Principal.WindowsIdentity.GetCurrent()){sid=id.User.Value;}
        if(session<=0||!IsHex(approvedHash,64))throw new InvalidOperationException("LOCAL_SESSION_OR_PIN_INVALID");
    }
    // Factory only: not called by startup. Pins are independently approved,
    // never taken as authority from the public key document or the query.
    internal static ViaLocalStatusIpc CreateReceiptConsultation(string clientHash,string x,string y,string statusX,string statusY,
        string nativeHash,string engineHash,Func<ViaLocalActionReceiptContract.Query,LocalTerminalEvidence> source,Action<string> report=null)
    {
        if(source==null||!Environment.UserInteractive||!IsHex(nativeHash,64)||!IsHex(engineHash,64))
            throw new InvalidOperationException("LOCAL_RECEIPT_SOURCE_OR_PINS_REQUIRED");
        using(var current=Process.GetCurrentProcess()) {
            if(current.SessionId<=0||BinaryHash(current.MainModule.FileName)!=nativeHash||BinaryHash(MelApp.CompanionPath)!=engineHash)
                throw new InvalidOperationException("LOCAL_RECEIPT_BINARY_PIN_MISMATCH");
        }
        var k=ViaLocalActionReceiptContract.OpenApprovedReceiptKey(MelApp.MelDir,clientHash,x,y,statusX,statusY);
        try {
            var server=new ViaLocalStatusIpc(ViaLocalActionReceiptContract.PipeName,clientHash,k,null,report);
            server.terminalSource=source;server.receiptNativeHash=nativeHash;server.receiptEngineHash=engineHash;
            server.receiptPinCheck=()=>ViaLocalActionReceiptContract.OpenApprovedPublicFile(MelApp.MelDir,clientHash,x,y,statusX,statusY);
            return server;
        } catch { k.Dispose();throw; }
    }
    // Explicit construction only. Startup must independently authorize the
    // producer store, verifier, key and pins; this factory never provisions
    // a journal, starts the pipe, executes an action or grants consent.
    internal static ViaLocalStatusIpc CreateProducerReceiptConsultation(string clientHash,string x,string y,
        string statusX,string statusY,string nativeHash,string engineHash,ViaLocalActionJournal journal,
        Func<ViaLocalActionJournal.TerminalCandidate,bool> verify,Action<string> report=null)
    {
        if(journal==null||verify==null)throw new ArgumentNullException("producer journal or verifier");
        return CreateReceiptConsultation(clientHash,x,y,statusX,statusY,nativeHash,engineHash,q=>{
            var candidate=journal.ReadVerifiedProducerTerminal(q,nativeHash,engineHash,verify);
            var intent=candidate.Intent;
            return new LocalTerminalEvidence(intent.ActionId,intent.Attempt,intent.PayloadHash,
                intent.TargetHash,intent.ContextHash,candidate.EvidenceHash,candidate.Revision,
                intent.NativeHash,intent.EngineHash);
        },report);
    }
    // Typed V2 source: no client-supplied verifier or marker path. The
    // authorized local host must independently retain the marker digest,
    // device, original engine PID and session. The factory still neither
    // provisions a store/key nor starts the pipe.
    internal static Func<ViaLocalActionReceiptContract.Query,LocalTerminalEvidence> CreateImmediateMarkerReceiptSource(
        ViaLocalActionJournal journal,string markerHash,string device,int originalEnginePID,int originalSession,
        string clientHash,string nativeHash,string engineHash)
    {
        if(journal==null||!IsHex(markerHash,64)||String.IsNullOrEmpty(device)||
            originalEnginePID<=0||originalSession<=0||!IsHex(clientHash,64)||!IsHex(nativeHash,64)||!IsHex(engineHash,64)||nativeHash==engineHash)
            throw new ArgumentException("LOCAL_IMMEDIATE_RECEIPT_SOURCE_PIN");
        return q=>{
            var candidate=journal.ReadImmediateMarkerTerminal(markerHash,device,originalEnginePID,originalSession,clientHash,q,nativeHash,engineHash);
            var intent=candidate.Intent;
            return new LocalTerminalEvidence(intent.ActionId,intent.Attempt,intent.PayloadHash,
                intent.TargetHash,intent.ContextHash,candidate.EvidenceHash,candidate.Revision,
                intent.NativeHash,intent.EngineHash);
        };
    }
    internal static ViaLocalStatusIpc CreateImmediateMarkerReceiptConsultation(string clientHash,string x,string y,
        string statusX,string statusY,string nativeHash,string engineHash,ViaLocalActionJournal journal,
        string markerHash,string device,int originalEnginePID,int originalSession,Action<string> report=null)
    {
        using(var current=Process.GetCurrentProcess()) {
            if(current.SessionId!=originalSession)throw new InvalidOperationException("LOCAL_IMMEDIATE_RECEIPT_SESSION");
        }
        var source=CreateImmediateMarkerReceiptSource(journal,markerHash,device,originalEnginePID,originalSession,clientHash,nativeHash,engineHash);
        return CreateReceiptConsultation(clientHash,x,y,statusX,statusY,nativeHash,engineHash,source,report);
    }
    internal void Start()
    {
        if(thread!=null||((name==ViaLocalActionReceiptContract.PipeName)!=(terminalSource!=null))||
            (terminalSource==null&&snapshot==null))throw new InvalidOperationException("LOCAL_IPC_SOURCE_OR_STATE");
        thread=new Thread(Loop){IsBackground=true,Name=terminalSource==null?"VIA read-only local status":"VIA read-only terminal receipt"};
        thread.Start();
    }
    System.IO.Pipes.NamedPipeServerStream OpenPipe()
    { return OpenProtectedPipe(name,sid); }
    internal static System.IO.Pipes.NamedPipeServerStream OpenProtectedPipe(string name,string sid)
    {
        // Protected DACL, current user only; REJECT_REMOTE_CLIENTS at kernel level.
        var descriptor=new System.Security.AccessControl.RawSecurityDescriptor("D:P(A;;GA;;;"+sid+")");
        var bytes=new byte[descriptor.BinaryLength];descriptor.GetBinaryForm(bytes,0);
        IntPtr ptr=Marshal.AllocHGlobal(bytes.Length);
        try {
            Marshal.Copy(bytes,0,ptr,bytes.Length);
            var sa=new SecurityAttributes{length=Marshal.SizeOf(typeof(SecurityAttributes)),descriptor=ptr,inherit=0};
            var handle=CreateNamedPipe(@"\\.\pipe\"+name,0x40080003U,0x8U,1,4096,4096,0,ref sa);
            if(handle.IsInvalid){handle.Dispose();throw new IOException("LOCAL_PIPE_CREATE_FAILED");}
            try{return new System.IO.Pipes.NamedPipeServerStream(System.IO.Pipes.PipeDirection.InOut,true,false,handle);}
            catch{handle.Dispose();throw;}
        } finally { Marshal.FreeHGlobal(ptr); }
    }
    // Bounded binary frames on the private engine bridge, not on status or
    // receipt endpoints. A timeout disposes only the pipe, not the UIA call.
    internal static void WaitPreviewIo(IAsyncResult ar,Stopwatch clock)
    {
        int left=Math.Max(0,5000-(int)Math.Min(5000,clock.ElapsedMilliseconds));
        if(left==0||!ar.AsyncWaitHandle.WaitOne(left))throw new TimeoutException("VIA_ENGINE_PREVIEW_TIMEOUT");
    }
    static byte[] ReadPreviewBytes(Stream stream,Stopwatch clock,int count)
    {
        byte[] bytes=new byte[count];int offset=0;
        while(offset<count) {
            var ar=stream.BeginRead(bytes,offset,count-offset,null,null);WaitPreviewIo(ar,clock);
            int n=stream.EndRead(ar);if(n==0)throw new EndOfStreamException();offset+=n;
        }
        return bytes;
    }
    internal static byte[] ReadPreviewFrame(Stream stream,Stopwatch clock,int max)
    {
        int size=BitConverter.ToInt32(ReadPreviewBytes(stream,clock,4),0);
        if(size<=0||size>max)throw new InvalidDataException("VIA_ENGINE_PREVIEW_FRAME_SIZE");
        return ReadPreviewBytes(stream,clock,size);
    }
    internal static byte[] MakePreviewFrame(byte[] bytes,int max)
    {
        if(bytes==null||bytes.Length==0||bytes.Length>max||max>400000)throw new InvalidDataException("VIA_OBSERVATION_FRAME_SIZE");
        byte[] framed=new byte[bytes.Length+4];Buffer.BlockCopy(BitConverter.GetBytes(bytes.Length),0,framed,0,4);
        Buffer.BlockCopy(bytes,0,framed,4,bytes.Length);return framed;
    }
    internal static void WritePreviewFrame(Stream stream,Stopwatch clock,byte[] bytes)
    {
        byte[] framed=MakePreviewFrame(bytes,4096);
        var ar=stream.BeginWrite(framed,0,framed.Length,null,null);WaitPreviewIo(ar,clock);stream.EndWrite(ar);
    }
    internal static bool IsEnginePreviewPeer(System.IO.Pipes.NamedPipeServerStream pipe,Process engine,long created,string sid,int session)
    {
        uint pid;
        if(!GetNamedPipeClientProcessId(pipe.SafePipeHandle,out pid)||pid!=(uint)engine.Id||engine.HasExited||
            engine.StartTime.ToUniversalTime().ToFileTimeUtc()!=created||engine.SessionId!=session||ProcessSid(engine)!=sid)return false;
        // Impersonation requires the client to have written a frame; the
        // caller performs this additional check after receiving the hello.
        return true;
    }
    internal static bool EnginePreviewTokenMatches(System.IO.Pipes.NamedPipeServerStream pipe,string sid)
    {
        string peer=null;pipe.RunAsClient(delegate {peer=ThreadSid();});return peer==sid;
    }
    // The SID is obtained from the kernel peer token, never from a
    // request. The caller separately compares the binary with the live
    // owner-approved observation policy before admission.
    internal static Process OpenObservationClientPeer(System.IO.Pipes.NamedPipeServerStream pipe,string sid,int session)
    {
        Process peer=null;
        try {
            uint id,actualSession;
            if(pipe==null||!pipe.IsConnected||session<=0||!GetNamedPipeClientProcessId(pipe.SafePipeHandle,out id)||
                id==0||id>Int32.MaxValue||!ProcessIdToSessionId(id,out actualSession)||actualSession!=(uint)session||
                !EnginePreviewTokenMatches(pipe,sid))return null;
            peer=Process.GetProcessById((int)id);
            if(peer.HasExited||peer.SessionId!=session||ProcessSid(peer)!=sid){peer.Dispose();return null;}
            // Retain a process handle while the exchange is outstanding.
            if(peer.Handle==IntPtr.Zero){peer.Dispose();return null;}
            return peer;
        }catch {if(peer!=null)peer.Dispose();return null;}
    }
    internal static bool ObservationClientStillMatches(System.IO.Pipes.NamedPipeServerStream pipe,Process peer,long created,string sid,int session,string hash)
    {
        try {
            uint id;
            return pipe!=null&&pipe.IsConnected&&peer!=null&&!peer.HasExited&&peer.StartTime.ToUniversalTime().ToFileTimeUtc()==created&&
                peer.SessionId==session&&ProcessSid(peer)==sid&&GetNamedPipeClientProcessId(pipe.SafePipeHandle,out id)&&id==(uint)peer.Id&&
                EnginePreviewTokenMatches(pipe,sid)&&BinaryHash(peer.MainModule.FileName)==hash;
        }catch{return false;}
    }
    // Inbound V2 frame receiver only. No listener registration, action
    // dispatch, signing, or admission. The caller owns the connected pipe
    // and retains the returned peer through its independently authorized
    // exchange. Pins must originate from the trusted native scope.
    internal static ViaLocalImmediateActionRequestV2 ReadAuthenticatedImmediateRequest(
        System.IO.Pipes.NamedPipeServerStream pipe,Stopwatch clock,string approvedSid,int approvedSession,
        string approvedClient,string approvedNative,string approvedEngine,out Process authenticatedPeer)
    {
        authenticatedPeer=null;
        if(pipe==null||clock==null||!pipe.IsConnected||approvedSession<=0||String.IsNullOrEmpty(approvedSid))
            throw new InvalidOperationException("IMMEDIATE_V2_PEER_SCOPE");
        uint id,session;
        if(!GetNamedPipeClientProcessId(pipe.SafePipeHandle,out id)||id==0||id>Int32.MaxValue||
            !ProcessIdToSessionId(id,out session)||session!=(uint)approvedSession)
            throw new InvalidOperationException("IMMEDIATE_V2_PEER_SESSION");
        // The client must write before the kernel impersonation check.
        byte[] frame;
        using(var bytes=new MemoryStream()) {
            var one=new byte[1];
            bool complete=false;
            for(int i=0;i<ViaLocalImmediateActionRequestV2.MaxFrame;i++) {
                if(clock.ElapsedMilliseconds>=5000)throw new TimeoutException("IMMEDIATE_V2_FRAME_TIMEOUT");
                var read=pipe.BeginRead(one,0,1,null,null);
                WaitPreviewIo(read,clock);
                if(pipe.EndRead(read)!=1)throw new EndOfStreamException("IMMEDIATE_V2_FRAME_EOF");
                bytes.WriteByte(one[0]);
                if(one[0]==10){complete=true;break;}
                if(one[0]<32||one[0]>126)throw new InvalidDataException("IMMEDIATE_V2_FRAME_ASCII");
            }
            if(!complete)throw new InvalidDataException("IMMEDIATE_V2_FRAME_OVERSIZE");
            frame=bytes.ToArray();
        }
        var request=ViaLocalImmediateActionRequestV2.ParseFrame(frame);
        var peer=OpenObservationClientPeer(pipe,approvedSid,approvedSession);
        if(peer==null)throw new InvalidOperationException("IMMEDIATE_V2_PEER_AUTHENTICATION");
        try {
            long created=peer.StartTime.ToUniversalTime().ToFileTimeUtc();
            if(peer.Id!=(int)id||
                !ObservationClientStillMatches(pipe,peer,created,approvedSid,approvedSession,approvedClient)||
                clock.ElapsedMilliseconds>=5000)
                throw new InvalidOperationException("IMMEDIATE_V2_PEER_CHANGED");
            request.RequireAuthenticatedPeer(peer.Id,approvedSession,created,
                approvedClient,approvedNative,approvedEngine);
            authenticatedPeer=peer;
            return request;
        } catch { peer.Dispose();throw; }
    }

    void Loop()
    {
        while(!stopping.WaitOne(0)) {
            try {
                using(var pipe=OpenPipe()) {
                    lock(gate){if(stopping.WaitOne(0))return;active=pipe;}
                    var wait=pipe.BeginWaitForConnection(null,null);
                    // The .NET Framework pipe APM implementation owns the event:
                    // EndWaitForConnection must consume it before it can be closed.
                    if(WaitHandle.WaitAny(new WaitHandle[]{stopping,wait.AsyncWaitHandle})!=1)return;
                    pipe.EndWaitForConnection(wait);
                    try { Serve(pipe); } catch(Exception ex) { Report("LOCAL_IPC_EXCEPTION:"+ex.GetType().Name+":"+ex.HResult.ToString("X8")); }
                }
            } catch(Exception ex) { Report("LOCAL_PIPE_EXCEPTION:"+ex.GetType().Name+":"+ex.HResult.ToString("X8")); if(stopping.WaitOne(1000))return; }
            finally { lock(gate){active=null;} }
        }
    }
    void Report(string code) { if(diagnostic!=null)try{diagnostic(code);}catch{} }
    int Remaining(Stopwatch clock)
    {
        int limit=terminalSource==null?8000:5000;
        return Math.Max(0,limit-(int)Math.Min(limit,clock.ElapsedMilliseconds));
    }
    void Await(IAsyncResult ar,Stopwatch clock)
    {
        // Do not dispose AsyncWaitHandle here. PipeStream.EndRead/EndWrite
        // still use it and close it themselves on .NET Framework 4.x.
        // On timeout the enclosing pipe is disposed to cancel the pending I/O.
        if(WaitHandle.WaitAny(new WaitHandle[]{stopping,ar.AsyncWaitHandle},Remaining(clock))!=1)throw new TimeoutException("LOCAL_IPC_TIMEOUT");
    }
    string ReadRequest(System.IO.Pipes.NamedPipeServerStream pipe,Stopwatch clock)
    {
        var bytes=new List<byte>();var one=new byte[1];
        int limit=terminalSource==null?512:ViaLocalActionReceiptContract.MaxFrame;
        while(bytes.Count<limit&&Remaining(clock)>0) {
            var ar=pipe.BeginRead(one,0,1,null,null);Await(ar,clock);
            if(pipe.EndRead(ar)!=1)throw new IOException("LOCAL_IPC_EOF");
            if(one[0]==10)return Encoding.ASCII.GetString(bytes.ToArray());
            if(one[0]<32||one[0]>126)throw new InvalidDataException("LOCAL_IPC_ASCII");
            bytes.Add(one[0]);
        }
        throw new InvalidDataException("LOCAL_IPC_FRAME");
    }
    void Serve(System.IO.Pipes.NamedPipeServerStream pipe)
    {
        var clock=Stopwatch.StartNew();
        uint client,clientSession;
        if(!GetNamedPipeClientProcessId(pipe.SafePipeHandle,out client)||client==0||!ProcessIdToSessionId(client,out clientSession)||clientSession!=(uint)session){Report("LOCAL_CLIENT_SESSION_DENIED");return;}
        string request=ReadRequest(pipe,clock);
        // Verify OS peer account after receiving its message (named pipe impersonation).
        string peer=null;
        pipe.RunAsClient(delegate { peer=ThreadSid(); });
        if(peer!=sid){Report("LOCAL_CLIENT_TOKEN_DENIED");return;}
        using(var process=Process.GetProcessById((int)client)) {
            var started=process.StartTime;string image=process.MainModule.FileName;
            if(process.SessionId!=session||ProcessSid(process)!=sid||BinaryHash(image)!=approvedHash||Remaining(clock)==0){Report("LOCAL_CLIENT_BINARY_OR_IDENTITY_DENIED");return;}
            if(terminalSource!=null) { ServeTerminal(pipe,clock,process,started,client,request);return; }
            var json=new JavaScriptSerializer{MaxJsonLength=512};
            var match=System.Text.RegularExpressions.Regex.Match(request,@"\A *\{ *""challenge"" *: *""([a-f0-9]{64})"" *\} *\z");
            if(!match.Success)return;
            string challenge=match.Groups[1].Value;
            long issued=Now();
            foreach(var expired in seen.Where(x=>issued-x.Value>=10).Select(x=>x.Key).ToArray())seen.Remove(expired);
            if(seen.ContainsKey(challenge)||seen.Count>=256)return;
            seen.Add(challenge,issued);
            var status=snapshot();
            if(status==null||status.Length!=2||!System.Text.RegularExpressions.Regex.IsMatch(status[0]??"",@"\A[0-9]+\.[0-9]+\.[0-9]+\z")||
                !new[]{"READY","STOPPED","UNAVAILABLE"}.Contains(status[1]))return;
            uint again;
            if(process.HasExited||process.StartTime!=started||process.SessionId!=session||ProcessSid(process)!=sid||!GetNamedPipeClientProcessId(pipe.SafePipeHandle,out again)||again!=client||Remaining(clock)==0){Report("LOCAL_CLIENT_CHANGED");return;}
            byte[] signature;
            using(var signer=new ECDsaCng(key))signature=signer.SignHash(Digest(challenge,pid,session,status[0],status[1],issued));
            if(signature.Length!=64||Now()-issued>=10||Remaining(clock)==0){Report("LOCAL_SIGNATURE_OR_DEADLINE_INVALID");return;}
            var reply=new Dictionary<string,object>{{"protocol",Protocol},{"challenge",challenge},{"pid",pid},{"session",session},{"engine_version",status[0]},{"mode","LOCAL_ONLY"},{"state",status[1]},{"issued_unix",issued},{"signature",Hex(signature)}};
            byte[] response=Encoding.ASCII.GetBytes(json.Serialize(reply)+"\n");
            WriteReply(pipe,clock,response);
        }
    }
    void WriteReply(System.IO.Pipes.NamedPipeServerStream pipe,Stopwatch clock,byte[] response)
    {
            if(Remaining(clock)==0||stopping.WaitOne(0))return;
            var write=pipe.BeginWrite(response,0,response.Length,null,null);Await(write,clock);pipe.EndWrite(write);
            // The client must be able to verify OS server PID/session after reading.
            // Keep the handle connected until client close, but never block indefinitely
            // in FlushFileBuffers/WaitForPipeDrain. Extra data is not another request.
            Report("LOCAL_IPC_RESPONSE_WRITTEN");
            var closeByte=new byte[1];
            try {
                var closing=pipe.BeginRead(closeByte,0,1,null,null);Await(closing,clock);
                if(pipe.EndRead(closing)!=0)Report("LOCAL_IPC_EXTRA_DATA_DENIED");
            } catch(IOException) { /* Normal broken pipe after client disconnect. */ }
            catch(TimeoutException) { Report("LOCAL_IPC_CLOSE_TIMEOUT"); }
    }
    // Read-only historical consultation. Missing, mismatched or uncertain
    // evidence yields no frame, never a fabricated terminal or non-admission.
    void ServeTerminal(System.IO.Pipes.NamedPipeServerStream pipe,Stopwatch clock,Process process,DateTime started,uint client,string request)
    {
        var q=ViaLocalActionReceiptContract.ParseQuery(Encoding.ASCII.GetBytes(request+"\n"));
        long issued=Now();
        foreach(var expired in seen.Where(x=>issued-x.Value>=10).Select(x=>x.Key).ToArray())seen.Remove(expired);
        if(seen.ContainsKey(q.Challenge)||seen.Count>=256||Remaining(clock)==0)return;
        seen.Add(q.Challenge,issued);
        var evidence=terminalSource(q);
        if(evidence==null||evidence.NativeHash!=receiptNativeHash||evidence.EngineHash!=receiptEngineHash||Remaining(clock)==0)return;
        using(var current=Process.GetCurrentProcess())
            if(BinaryHash(current.MainModule.FileName)!=receiptNativeHash||BinaryHash(MelApp.CompanionPath)!=receiptEngineHash)return;
        uint again;
        if(process.HasExited||process.StartTime!=started||process.SessionId!=session||ProcessSid(process)!=sid||
            !GetNamedPipeClientProcessId(pipe.SafePipeHandle,out again)||again!=client||Remaining(clock)==0||stopping.WaitOne(0))return;
        // Revalidate the independently approved pin file, including its ACL.
        // Hold the protected read handle through signing and delivery.
        if(receiptPinCheck==null)return;
        using(var pins=receiptPinCheck()) {
        byte[] canonical=ViaLocalActionReceiptContract.CanonicalTerminal(q,evidence.ActionId,evidence.Attempt,
            evidence.PayloadHash,evidence.TargetHash,evidence.ContextHash,evidence.EvidenceHash,evidence.Revision,pid,session,
            evidence.NativeHash,evidence.EngineHash,issued);
        byte[] signature;
        using(var signer=new ECDsaCng(key))signature=signer.SignHash(ViaLocalActionReceiptContract.Digest(canonical));
        long age=Now()-issued;
        if(signature.Length!=64||age<0||age>=5||Remaining(clock)==0||stopping.WaitOne(0))return;
        byte[] response=ViaLocalActionReceiptContract.EncodeTerminalResponse(q,evidence.ActionId,evidence.Attempt,
            evidence.PayloadHash,evidence.TargetHash,evidence.ContextHash,evidence.EvidenceHash,evidence.Revision,pid,session,
            evidence.NativeHash,evidence.EngineHash,issued,signature);
        WriteReply(pipe,clock,response);
        }
    }
    public void Dispose()
    {
        stopping.Set();lock(gate){if(active!=null)try{active.Dispose();}catch{}}
        if(thread==null||thread.Join(9000)){key.Dispose();stopping.Dispose();}
    }
}

