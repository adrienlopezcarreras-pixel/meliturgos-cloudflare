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

    static Win32Exception Failure(string code)
    {
        return new Win32Exception(Marshal.GetLastWin32Error(), code);
    }

    static SafeFileHandle NewJob()
    {
        SafeFileHandle job = CreateJobObject(IntPtr.Zero, null);
        if (job.IsInvalid) { job.Dispose(); throw Failure("ISOLATED_JOB_CREATE_FAILED"); }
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
        string commandLine, string directory, int timeoutMilliseconds, Func<bool> stillAuthorized)
    {
        using (SafeFileHandle token = ViaRestrictedIdentity.CreateForDistinctIdentity(source, expectedSid, ownerSid))
            return RunRestricted(token, executable, commandLine, directory, timeoutMilliseconds, stillAuthorized);
    }

    static uint RunRestricted(SafeFileHandle token, string executable, string commandLine,
        string directory, int timeoutMilliseconds, Func<bool> stillAuthorized)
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
        if (!stillAuthorized()) throw new OperationCanceledException("ISOLATED_AUTHORIZATION_DENIED");

        using (SafeFileHandle job = NewJob()) {
            IntPtr attributes = IntPtr.Zero, jobs = IntPtr.Zero, environment = IntPtr.Zero;
            bool initialized = false;
            ProcessInformation created = new ProcessInformation();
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
                if (!CreateProcessAsUser(token, executable, new StringBuilder(commandLine), IntPtr.Zero,
                    IntPtr.Zero, false, CreateSuspended | CreateUnicodeEnvironment | ExtendedStartupInfoPresent |
                    CreateNoWindow, environment, directory, ref startup, out created))
                    throw Failure("ISOLATED_PROCESS_CREATE_FAILED");
            } finally {
                if (initialized) DeleteProcThreadAttributeList(attributes);
                if (attributes != IntPtr.Zero) Marshal.FreeHGlobal(attributes);
                if (jobs != IntPtr.Zero) Marshal.FreeHGlobal(jobs);
                if (environment != IntPtr.Zero) Marshal.FreeHGlobal(environment);
            }

            using (var process = new SafeFileHandle(created.Process, true))
            using (var thread = new SafeFileHandle(created.Thread, true)) {
                bool inJob;
                if (!IsProcessInJob(process, job, out inJob)) throw Failure("ISOLATED_JOB_QUERY_FAILED");
                if (!inJob) throw new InvalidOperationException("ISOLATED_JOB_MISSING");
                if (!stillAuthorized()) throw new OperationCanceledException("ISOLATED_AUTHORIZATION_DENIED");
                uint previous = ResumeThread(thread);
                if (previous == UInt32.MaxValue) throw Failure("ISOLATED_RESUME_FAILED");
                if (previous != 1) throw new InvalidOperationException("ISOLATED_SUSPEND_COUNT_INVALID");
                var clock = System.Diagnostics.Stopwatch.StartNew();
                while (true) {
                    if (!stillAuthorized()) {
                        Stop(job, process);
                        throw new OperationCanceledException("ISOLATED_AUTHORIZATION_REVOKED");
                    }
                    long remaining = timeoutMilliseconds - clock.ElapsedMilliseconds;
                    if (remaining <= 0) {
                        Stop(job, process);
                        throw new TimeoutException("ISOLATED_PROCESS_TIMEOUT");
                    }
                    uint state = WaitForSingleObject(process, (uint)Math.Min(remaining, 100));
                    if (state == 0) break;
                    if (state != 0x102) throw Failure("ISOLATED_WAIT_FAILED");
                }
                if (!stillAuthorized()) throw new OperationCanceledException("ISOLATED_AUTHORIZATION_REVOKED");
                uint exitCode;
                if (!GetExitCodeProcess(process, out exitCode)) throw Failure("ISOLATED_EXIT_CODE_FAILED");
                return exitCode;
            }
        }
    }

    static void Stop(SafeFileHandle job, SafeFileHandle process)
    {
        if (!TerminateJobObject(job, 1)) throw Failure("ISOLATED_JOB_TERMINATE_FAILED");
        if (WaitForSingleObject(process, 5000) != 0)
            throw new InvalidOperationException("ISOLATED_PROCESS_STOP_UNCONFIRMED");
    }
}
