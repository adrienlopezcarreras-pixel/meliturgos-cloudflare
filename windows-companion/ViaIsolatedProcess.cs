using System;
using System.ComponentModel;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using Microsoft.Win32.SafeHandles;

// Candidate only. This class is not wired into Companion or a remote authorization.
internal static class ViaIsolatedProcess
{
    const uint CreateSuspended = 0x00000004, CreateUnicodeEnvironment = 0x00000400;
    const uint ExtendedStartupInfoPresent = 0x00080000, CreateNoWindow = 0x08000000;
    const int JobObjectExtendedLimitInformation = 9;
    const uint KillOnJobClose = 0x00002000;
    static readonly IntPtr JobListAttribute = new IntPtr(0x0002000d);

    [StructLayout(LayoutKind.Sequential)]
    struct BasicLimits {
        public long ProcessTime, JobTime;
        public uint Flags;
        public UIntPtr MinWorkingSet, MaxWorkingSet;
        public uint ActiveProcesses;
        public UIntPtr Affinity;
        public uint PriorityClass, SchedulingClass;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct IoCounters { public ulong ReadOps, WriteOps, OtherOps, ReadBytes, WriteBytes, OtherBytes; }
    [StructLayout(LayoutKind.Sequential)]
    struct ExtendedLimits {
        public BasicLimits Basic;
        public IoCounters Io;
        public UIntPtr ProcessMemory, JobMemory, PeakProcessMemory, PeakJobMemory;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct BasicAccounting {
        public long UserTime, KernelTime, PeriodUserTime, PeriodKernelTime;
        public uint PageFaults, TotalProcesses, ActiveProcesses, TerminatedProcesses;
    }
    [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)]
    struct StartupInfo {
        public int Size;
        public string Reserved, Desktop, Title;
        public uint X, Y, XSize, YSize, XCount, YCount, Fill, Flags;
        public ushort Show, ReservedSize;
        public IntPtr Reserved2, StdInput, StdOutput, StdError;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct StartupInfoEx { public StartupInfo Startup; public IntPtr Attributes; }
    [StructLayout(LayoutKind.Sequential)]
    struct ProcessInformation { public IntPtr Process, Thread; public uint ProcessId, ThreadId; }
    sealed class ChildHandles : IDisposable {
        internal readonly SafeFileHandle Process, Thread;
        internal ChildHandles(ProcessInformation value) {
            Process = new SafeFileHandle(value.Process, true);
            Thread = new SafeFileHandle(value.Thread, true);
        }
        public void Dispose() { Thread.Dispose(); Process.Dispose(); }
    }

    [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
    static extern SafeFileHandle CreateJobObject(IntPtr attributes, string name);
    [DllImport("kernel32.dll", SetLastError=true)]
    static extern bool SetInformationJobObject(SafeFileHandle job, int type, IntPtr info, uint length);
    [DllImport("kernel32.dll", SetLastError=true)]
    static extern bool InitializeProcThreadAttributeList(IntPtr list, int count, int flags, ref UIntPtr size);
    [DllImport("kernel32.dll", SetLastError=true)]
    static extern bool UpdateProcThreadAttribute(IntPtr list, uint flags, IntPtr attribute,
        IntPtr value, UIntPtr size, IntPtr previous, IntPtr returned);
    [DllImport("kernel32.dll")]
    static extern void DeleteProcThreadAttributeList(IntPtr list);
    [DllImport("advapi32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
    static extern bool CreateProcessAsUser(SafeFileHandle token, string application, StringBuilder command,
        IntPtr processAttributes, IntPtr threadAttributes, bool inheritHandles, uint flags,
        IntPtr environment, string directory, ref StartupInfoEx startup, out ProcessInformation process);
    [DllImport("kernel32.dll", SetLastError=true)]
    static extern bool IsProcessInJob(SafeFileHandle process, SafeFileHandle job, out bool result);
    [DllImport("kernel32.dll", SetLastError=true)]
    static extern uint ResumeThread(SafeFileHandle thread);
    [DllImport("kernel32.dll", SetLastError=true)]
    static extern uint WaitForSingleObject(SafeFileHandle handle, uint milliseconds);
    [DllImport("kernel32.dll", SetLastError=true)]
    static extern bool GetExitCodeProcess(SafeFileHandle process, out uint exitCode);
    [DllImport("kernel32.dll", SetLastError=true)]
    static extern bool TerminateJobObject(SafeFileHandle job, uint exitCode);
    [DllImport("kernel32.dll", SetLastError=true)]
    static extern bool QueryInformationJobObject(SafeFileHandle job, int type,
        out BasicAccounting info, uint length, IntPtr returned);

    static Win32Exception Failure(string code)
    {
        return new Win32Exception(Marshal.GetLastWin32Error(), code);
    }

    static SafeFileHandle NewJob()
    {
        SafeFileHandle job = CreateJobObject(IntPtr.Zero, null);
        if (job.IsInvalid) {
            Win32Exception error = Failure("ISOLATED_JOB_CREATE_FAILED");
            job.Dispose();
            throw error;
        }
        IntPtr data = IntPtr.Zero;
        try {
            var limits = new ExtendedLimits();
            limits.Basic.Flags = KillOnJobClose;
            int size = Marshal.SizeOf(typeof(ExtendedLimits));
            data = Marshal.AllocHGlobal(size);
            Marshal.StructureToPtr(limits, data, false);
            if (!SetInformationJobObject(job, JobObjectExtendedLimitInformation, data, (uint)size))
                throw Failure("ISOLATED_JOB_LIMIT_FAILED");
            return job;
        } catch { job.Dispose(); throw; }
        finally { if (data != IntPtr.Zero) Marshal.FreeHGlobal(data); }
    }

    // Both SIDs and executable inputs must be selected by trusted local policy.
    internal static uint Run(IntPtr source, string expectedSid, string ownerSid, string executable,
        string commandLine, string directory, int timeoutMilliseconds, Func<bool> stillAuthorized,
        ViaLocalRevocationFence fence)
    {
        using (SafeFileHandle token = ViaRestrictedIdentity.CreateForDistinctIdentity(source, expectedSid, ownerSid))
            return RunRestricted(token, executable, commandLine, directory, timeoutMilliseconds, stillAuthorized, fence);
    }

    static uint RunRestricted(SafeFileHandle token, string executable, string commandLine,
        string directory, int timeoutMilliseconds, Func<bool> stillAuthorized, ViaLocalRevocationFence fence)
    {
        if (token == null || token.IsInvalid || token.IsClosed) throw new ArgumentException("ISOLATED_TOKEN_REQUIRED");
        if (String.IsNullOrEmpty(executable) || !Path.IsPathRooted(executable) ||
            String.IsNullOrEmpty(directory) || !Path.IsPathRooted(directory) ||
            executable.IndexOf('\0') >= 0 || directory.IndexOf('\0') >= 0 ||
            commandLine == null || commandLine.IndexOf('\0') >= 0 || commandLine.Length > 32766)
            throw new ArgumentException("ISOLATED_INPUT_INVALID");
        if (timeoutMilliseconds < 1 || timeoutMilliseconds > 600000)
            throw new ArgumentOutOfRangeException("timeoutMilliseconds");
        if (stillAuthorized == null) throw new ArgumentNullException("stillAuthorized");
        if (fence == null) throw new ArgumentNullException("fence");
        fence.ThrowIfRevoked();
        if (!stillAuthorized()) {
            fence.Revoke();
            throw new OperationCanceledException("ISOLATED_AUTHORIZATION_DENIED");
        }

        SafeFileHandle job = NewJob();
        bool ownedByFence = false;
        try {
            ChildHandles child = null;
            try {
                try {
                    using (fence.Admit(() => {
                        ownedByFence = true;
                        if (!stillAuthorized()) throw new OperationCanceledException("ISOLATED_AUTHORIZATION_DENIED");
                        child = StartSuspended(token, job, executable, commandLine, directory);
                        bool inJob;
                        if (!IsProcessInJob(child.Process, job, out inJob)) throw Failure("ISOLATED_JOB_QUERY_FAILED");
                        if (!inJob) throw new InvalidOperationException("ISOLATED_JOB_MISSING");
                        if (!stillAuthorized()) throw new OperationCanceledException("ISOLATED_AUTHORIZATION_DENIED");
                        uint previous = ResumeThread(child.Thread);
                        if (previous == UInt32.MaxValue) throw Failure("ISOLATED_RESUME_FAILED");
                        if (previous != 1) throw new InvalidOperationException("ISOLATED_SUSPEND_COUNT_INVALID");
                    }, () => {
                        if (child != null) Stop(job, child.Process);
                        if (child != null) child.Dispose();
                        job.Dispose();
                        ownedByFence = false;
                    })) {
                        var clock = System.Diagnostics.Stopwatch.StartNew();
                        while (true) {
                            fence.ThrowIfRevoked();
                            if (!stillAuthorized()) {
                                fence.Revoke();
                                throw new OperationCanceledException("ISOLATED_AUTHORIZATION_REVOKED");
                            }
                            long remaining = timeoutMilliseconds - clock.ElapsedMilliseconds;
                            if (remaining <= 0) throw new TimeoutException("ISOLATED_PROCESS_TIMEOUT");
                            uint state = WaitForSingleObject(child.Process, (uint)Math.Min(remaining, 100));
                            if (state == 0) break;
                            if (state != 0x102) throw Failure("ISOLATED_WAIT_FAILED");
                        }
                        fence.ThrowIfRevoked();
                        if (!stillAuthorized()) {
                            fence.Revoke();
                            throw new OperationCanceledException("ISOLATED_AUTHORIZATION_REVOKED");
                        }
                        uint exitCode;
                        if (!GetExitCodeProcess(child.Process, out exitCode)) throw Failure("ISOLATED_EXIT_CODE_FAILED");
                        return exitCode;
                    }
                } catch (OperationCanceledException) {
                    fence.Revoke();
                    throw;
                } catch (ObjectDisposedException) {
                    fence.ThrowIfRevoked();
                    throw;
                }
            } finally {
                if (!ownedByFence && child != null) child.Dispose();
            }
        } finally {
            if (!ownedByFence) job.Dispose();
        }
    }

    static ChildHandles StartSuspended(SafeFileHandle token, SafeFileHandle job, string executable,
        string commandLine, string directory)
    {
        IntPtr attributes = IntPtr.Zero, jobs = IntPtr.Zero, environment = IntPtr.Zero;
        bool initialized = false;
        try {
            UIntPtr bytes = UIntPtr.Zero;
            InitializeProcThreadAttributeList(IntPtr.Zero, 1, 0, ref bytes);
            ulong size = bytes.ToUInt64();
            if (size == 0 || size > 65536) throw new InvalidOperationException("ISOLATED_ATTRIBUTES_SIZE");
            attributes = Marshal.AllocHGlobal((int)size);
            if (!InitializeProcThreadAttributeList(attributes, 1, 0, ref bytes))
                throw Failure("ISOLATED_ATTRIBUTES_INIT_FAILED");
            initialized = true;
            jobs = Marshal.AllocHGlobal(IntPtr.Size);
            Marshal.WriteIntPtr(jobs, job.DangerousGetHandle());
            if (!UpdateProcThreadAttribute(attributes, 0, JobListAttribute, jobs,
                (UIntPtr)(uint)IntPtr.Size, IntPtr.Zero, IntPtr.Zero))
                throw Failure("ISOLATED_JOB_ATTRIBUTE_FAILED");
            environment = Marshal.AllocHGlobal(4);
            Marshal.WriteInt32(environment, 0);
            var startup = new StartupInfoEx();
            startup.Startup.Size = Marshal.SizeOf(typeof(StartupInfoEx));
            startup.Attributes = attributes;
            ProcessInformation created;
            if (!CreateProcessAsUser(token, executable, new StringBuilder(commandLine), IntPtr.Zero,
                IntPtr.Zero, false, CreateSuspended | CreateUnicodeEnvironment | ExtendedStartupInfoPresent |
                CreateNoWindow, environment, directory, ref startup, out created))
                throw Failure("ISOLATED_PROCESS_CREATE_FAILED");
            return new ChildHandles(created);
        } finally {
            if (initialized) DeleteProcThreadAttributeList(attributes);
            if (attributes != IntPtr.Zero) Marshal.FreeHGlobal(attributes);
            if (jobs != IntPtr.Zero) Marshal.FreeHGlobal(jobs);
            if (environment != IntPtr.Zero) Marshal.FreeHGlobal(environment);
        }
    }

    static void Stop(SafeFileHandle job, SafeFileHandle process)
    {
        if (!TerminateJobObject(job, 1)) throw Failure("ISOLATED_JOB_TERMINATE_FAILED");
        var clock = System.Diagnostics.Stopwatch.StartNew();
        while (true) {
            BasicAccounting accounting;
            if (!QueryInformationJobObject(job, 1, out accounting,
                (uint)Marshal.SizeOf(typeof(BasicAccounting)), IntPtr.Zero))
                throw Failure("ISOLATED_JOB_ACCOUNTING_FAILED");
            if (accounting.ActiveProcesses == 0 && WaitForSingleObject(process, 0) == 0) return;
            if (clock.ElapsedMilliseconds >= 5000)
                throw new InvalidOperationException("ISOLATED_JOB_STOP_UNCONFIRMED");
            System.Threading.Thread.Sleep(20);
        }
    }
}
