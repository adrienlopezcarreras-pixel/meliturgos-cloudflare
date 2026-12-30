// Windows .NET Framework storage primitive for a HALTED laboratory enrollment.
// No startup hook, directory provisioning, token release, or production paths.
// The independent enrollment/key custody and cross-account boundary are
// outside this primitive; its callers must still validate DPAPI and authority.
using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Cryptography;
using System.Security.Principal;
using Microsoft.Win32.SafeHandles;

namespace Mel.Max3
{
    public static class LabCredentialStore
    {
        const int Limit = 8192;
        const string Leaf = "lab-credential-v1.json";
        const uint ListDirectory = 1, ReadControl = 0x00020000, GenericRead = 0x80000000,
            ShareRead = 1, ShareWrite = 2, OpenExisting = 3,
            BackupSemantics = 0x02000000, OpenReparsePoint = 0x00200000;

        [StructLayout(LayoutKind.Sequential)]
        struct NativeInfo
        {
            public uint Attributes;
            public System.Runtime.InteropServices.ComTypes.FILETIME Creation, Access, Write;
            public uint Volume, SizeHigh, SizeLow, Links, IndexHigh, IndexLow;
        }

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        static extern SafeFileHandle CreateFile(string path, uint access, uint share, IntPtr security,
            uint creation, uint flags, IntPtr template);
        [DllImport("kernel32.dll", SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        static extern bool GetFileInformationByHandle(SafeFileHandle handle, out NativeInfo info);
        [DllImport("advapi32.dll")]
        static extern uint GetSecurityInfo(SafeFileHandle handle, uint objectType, uint securityInfo,
            out IntPtr owner, out IntPtr group, out IntPtr dacl, out IntPtr sacl, out IntPtr descriptor);
        [DllImport("advapi32.dll")]
        static extern uint GetSecurityDescriptorLength(IntPtr descriptor);
        [DllImport("kernel32.dll")]
        static extern IntPtr LocalFree(IntPtr pointer);

        static IOException Refuse(string code) { return new IOException("MAX3_LAB_CREDENTIAL_" + code); }

        static SecurityIdentifier Account(string labSid, string productionSid)
        {
            if (Environment.OSVersion.Platform != PlatformID.Win32NT) throw Refuse("WINDOWS_REQUIRED");
            var lab = new SecurityIdentifier(labSid);
            var production = new SecurityIdentifier(productionSid);
            using (var identity = WindowsIdentity.GetCurrent())
                if (!lab.IsAccountSid() || !production.IsAccountSid() || lab.Equals(production) ||
                    !String.Equals(lab.Value, labSid, StringComparison.Ordinal) ||
                    !String.Equals(production.Value, productionSid, StringComparison.Ordinal) ||
                    identity.User == null || !identity.User.Equals(lab)) throw Refuse("IDENTITY_MISMATCH");
            return lab;
        }

        static SecurityIdentifier SystemSid()
        { return new SecurityIdentifier(WellKnownSidType.LocalSystemSid, null); }

        static string Root(string localAppData)
        {
            // Fixed child name; no caller-supplied filename/relative path,
            // UNC, namespace path, ADS, or noncanonical profile location.
            if (String.IsNullOrEmpty(localAppData) || localAppData.Length < 4 ||
                localAppData[1] != ':' || localAppData[2] != Path.DirectorySeparatorChar ||
                localAppData.IndexOf(':', 2) >= 0 ||
                !String.Equals(localAppData, Path.GetFullPath(localAppData), StringComparison.OrdinalIgnoreCase))
                throw Refuse("ROOT_INVALID");
            var drive = new DriveInfo(Path.GetPathRoot(localAppData));
            if (drive.DriveType != DriveType.Fixed || !String.Equals(drive.DriveFormat, "NTFS", StringComparison.OrdinalIgnoreCase))
                throw Refuse("NTFS_REQUIRED");
            return Path.Combine(localAppData, "MEL-Max3-Lab");
        }

        static NativeInfo Info(SafeFileHandle handle)
        {
            NativeInfo info;
            if (handle == null || handle.IsInvalid || !GetFileInformationByHandle(handle, out info))
                throw Refuse("HANDLE_UNAVAILABLE");
            return info;
        }

        static void CheckDirectory(SafeFileHandle handle)
        {
            var info = Info(handle);
            if ((info.Attributes & (uint)FileAttributes.Directory) == 0 ||
                (info.Attributes & (uint)FileAttributes.ReparsePoint) != 0) throw Refuse("DIRECTORY_ALIAS");
        }

        static int RegularLength(SafeFileHandle handle)
        {
            var info = Info(handle);
            if ((info.Attributes & (uint)(FileAttributes.Directory | FileAttributes.ReparsePoint)) != 0 || info.Links != 1)
                throw Refuse("FILE_ALIAS");
            if (info.SizeHigh != 0 || info.SizeLow > Limit) throw Refuse("SIZE_INVALID");
            return (int)info.SizeLow;
        }

        // Query the actual opened handle, not a second path lookup.
        static void CheckAcl(SafeFileHandle handle, SecurityIdentifier lab)
        {
            IntPtr owner, group, dacl, sacl, sd;
            uint error = GetSecurityInfo(handle, 1, 5, out owner, out group, out dacl, out sacl, out sd);
            if (error != 0 || sd == IntPtr.Zero)
            {
                if (sd != IntPtr.Zero) LocalFree(sd);
                throw Refuse("ACL_UNAVAILABLE");
            }
            try
            {
                uint size = GetSecurityDescriptorLength(sd);
                if (size == 0 || size > 65536) throw Refuse("ACL_INVALID");
                var data = new byte[(int)size];
                Marshal.Copy(sd, data, 0, data.Length);
                var raw = new RawSecurityDescriptor(data, 0);
                if (raw.Owner == null || !raw.Owner.Equals(lab) ||
                    (raw.ControlFlags & ControlFlags.DiscretionaryAclPresent) == 0 ||
                    (raw.ControlFlags & ControlFlags.DiscretionaryAclProtected) == 0 ||
                    raw.DiscretionaryAcl == null) throw Refuse("ACL_UNPROTECTED");
                bool full = false;
                var system = SystemSid();
                foreach (GenericAce entry in raw.DiscretionaryAcl)
                {
                    var ace = entry as CommonAce;
                    if (ace == null || ace.IsCallback || ace.AceType != AceType.AccessAllowed ||
                        (!ace.SecurityIdentifier.Equals(lab) && !ace.SecurityIdentifier.Equals(system)))
                        throw Refuse("ACL_UNEXPECTED_ACE");
                    if (ace.SecurityIdentifier.Equals(lab) && (ace.AceFlags & AceFlags.InheritOnly) == 0 &&
                        (ace.AccessMask & (int)FileSystemRights.FullControl) == (int)FileSystemRights.FullControl)
                        full = true;
                }
                if (!full) throw Refuse("ACL_INCOMPLETE");
            }
            finally { LocalFree(sd); }
        }

        sealed class DirectoryLease : IDisposable
        {
            readonly List<SafeFileHandle> handles = new List<SafeFileHandle>();
            readonly SecurityIdentifier lab;
            public readonly string FilePath;
            public DirectoryLease(string root, SecurityIdentifier lab, string leaf = Leaf)
            {
                this.lab = lab;
                FilePath = Path.Combine(root, leaf);
                try
                {
                    var ancestry = new Stack<string>();
                    for (var dir = new DirectoryInfo(root); dir != null; dir = dir.Parent)
                    {
                        if (ancestry.Count >= 64) throw Refuse("ANCESTRY_LIMIT");
                        ancestry.Push(dir.FullName);
                    }
                    while (ancestry.Count != 0)
                    {
                        string dir = ancestry.Pop();
                        uint access = ListDirectory | (ancestry.Count == 0 ? ReadControl : 0);
                        // No delete share, no reparse following on any existing
                        // ancestor, no auto creation of missing directories.
                        var handle = CreateFile(dir, access, ShareRead | ShareWrite, IntPtr.Zero,
                            OpenExisting, BackupSemantics | OpenReparsePoint, IntPtr.Zero);
                        handles.Add(handle);
                        CheckDirectory(handle);
                    }
                    Verify();
                }
                catch { Dispose(); throw; }
            }
            public void Verify()
            {
                foreach (var handle in handles) CheckDirectory(handle);
                CheckAcl(handles[handles.Count - 1], lab);
            }
            public void Dispose()
            {
                for (int i = handles.Count - 1; i >= 0; i--) handles[i].Dispose();
                handles.Clear();
            }
        }

        static void CheckDigest(byte[] bytes, string expected)
        {
            if (bytes == null || bytes.Length == 0 || bytes.Length > Limit || expected == null || expected.Length != 64)
                throw Refuse("DIGEST_REQUIRED");
            using (var sha = SHA256.Create())
            {
                string actual = BitConverter.ToString(sha.ComputeHash(bytes)).Replace("-", "").ToLowerInvariant();
                if (!String.Equals(expected, actual, StringComparison.Ordinal)) throw Refuse("DIGEST_MISMATCH");
            }
        }

        static FileSecurity PrivateFileSecurity(SecurityIdentifier lab)
        {
            var acl = new FileSecurity();
            acl.SetOwner(lab);
            acl.SetAccessRuleProtection(true, false);
            acl.AddAccessRule(new FileSystemAccessRule(lab, FileSystemRights.FullControl, AccessControlType.Allow));
            acl.AddAccessRule(new FileSystemAccessRule(SystemSid(), FileSystemRights.FullControl, AccessControlType.Allow));
            return acl;
        }

        // Create exactly once, with a protected ACL from creation. Never
        // overwrite, repair, remove or retry a partial write automatically.
        // On interruption the existing file is either exact or rejected by
        // its independently supplied digest; recovery must be explicit.
        public static void Create(string localAppData, string labSid, string productionSid, byte[] bytes, string expected)
        {
            var lab = Account(labSid, productionSid);
            CheckDigest(bytes, expected);
            using (var lease = new DirectoryLease(Root(localAppData), lab))
                CreateFixed(lease, lab, bytes);
        }

        static void CreateFixed(DirectoryLease lease, SecurityIdentifier lab, byte[] bytes)
        {
            lease.Verify();
            using (var stream = new FileStream(lease.FilePath, FileMode.CreateNew, FileSystemRights.FullControl,
                FileShare.None, 4096, FileOptions.WriteThrough, PrivateFileSecurity(lab)))
            {
                if (RegularLength(stream.SafeFileHandle) != 0) throw Refuse("NOT_NEW");
                CheckAcl(stream.SafeFileHandle, lab);
                stream.Write(bytes, 0, bytes.Length);
                stream.Flush(true);
                if (RegularLength(stream.SafeFileHandle) != bytes.Length) throw Refuse("SIZE_MISMATCH");
                CheckAcl(stream.SafeFileHandle, lab);
                lease.Verify();
            }
        }

        // Separate explicit command enrollment. No caller path, filename,
        // unattended provisioning, or access to the other account's files.
        static SecurityIdentifier EnrollmentAccount(string ownSid, string otherSid, string productionSid)
        {
            var owner = Account(ownSid, productionSid);
            var other = new SecurityIdentifier(otherSid);
            if (!other.IsAccountSid() || !String.Equals(other.Value, otherSid, StringComparison.Ordinal) ||
                other.Equals(owner) || other.Equals(new SecurityIdentifier(productionSid))) throw Refuse("IDENTITY_MISMATCH");
            using (var impersonated = WindowsIdentity.GetCurrent(true))
                if (impersonated != null) throw Refuse("IDENTITY_MISMATCH");
            var administrators = new SecurityIdentifier(WellKnownSidType.BuiltinAdministratorsSid, null);
            using (var identity = WindowsIdentity.GetCurrent())
                foreach (var group in identity.Groups)
                    if (group.Equals(administrators)) throw Refuse("IDENTITY_MISMATCH");
            return owner;
        }

        public static void CreateCommandBootstrap(string labSid, string workerSid, string productionSid, byte[] bytes, string expected)
        {
            var lab = EnrollmentAccount(labSid, workerSid, productionSid);
            CheckDigest(bytes, expected);
            string root = Root(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData));
            using (var lease = new DirectoryLease(root, lab, "lab-command-bootstrap-v1.json"))
                CreateFixed(lease, lab, bytes);
        }

        public static void CreateWorkerTransport(string workerSid, string labSid, string productionSid, byte[] bytes, string expected)
        {
            var worker = EnrollmentAccount(workerSid, labSid, productionSid);
            CheckDigest(bytes, expected);
            string root = Root(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData));
            // Both the lab-root and the worker subdirectory must be private;
            // both ancestor chains remain leased while writing.
            using (var parent = new DirectoryLease(root, worker))
            using (var lease = new DirectoryLease(Path.Combine(root, "worker"), worker, "worker-transport-key.dpapi"))
            {
                parent.Verify();
                CreateFixed(lease, worker, bytes);
                parent.Verify();
            }
        }

        // Read exact bytes via a no-following handle with no write/delete
        // share. Only DPAPI ciphertext leaves this low-level helper; the
        // pairing client immediately validates it against the enrollment.
        public static byte[] Read(string localAppData, string labSid, string productionSid, string expected)
        {
            var lab = Account(labSid, productionSid);
            using (var lease = new DirectoryLease(Root(localAppData), lab))
            {
                var file = CreateFile(lease.FilePath, GenericRead | ReadControl, ShareRead,
                    IntPtr.Zero, OpenExisting, OpenReparsePoint, IntPtr.Zero);
                try
                {
                    int length = RegularLength(file);
                    if (length == 0) throw Refuse("SIZE_INVALID");
                    CheckAcl(file, lab);
                    using (var stream = new FileStream(file, FileAccess.Read))
                    {
                        file = null; // ownership transferred
                        var bytes = new byte[length];
                        int offset = 0;
                        while (offset < bytes.Length)
                        {
                            int count = stream.Read(bytes, offset, bytes.Length - offset);
                            if (count == 0) throw Refuse("TRUNCATED");
                            offset += count;
                        }
                        if (stream.ReadByte() != -1 || RegularLength(stream.SafeFileHandle) != length)
                            throw Refuse("SIZE_MISMATCH");
                        CheckDigest(bytes, expected);
                        CheckAcl(stream.SafeFileHandle, lab);
                        lease.Verify();
                        return bytes;
                    }
                }
                finally { if (file != null) file.Dispose(); }
            }
        }
    }
}
