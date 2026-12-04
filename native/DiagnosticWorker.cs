using System;
using System.ComponentModel;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using Microsoft.Win32.SafeHandles;

// The production executable exposes only the two diagnostics in Command().
internal static class DiagnosticWorker
{
    [StructLayout(LayoutKind.Sequential)]
    private struct Security { public int Size; public IntPtr Descriptor; public int Inherit; }
    [StructLayout(LayoutKind.Sequential)]
    private struct Startup
    {
        public int Size;
        public IntPtr Reserved, Desktop, Title;
        public uint X, Y, XSize, YSize, XCount, YCount, Fill, Flags;
        public ushort Show, ReservedSize;
        public IntPtr ReservedPointer, Input, Output, Error;
    }
    [StructLayout(LayoutKind.Sequential)]
    private struct StartupExtended { public Startup Startup; public IntPtr Attributes; }
    [StructLayout(LayoutKind.Sequential)]
    private struct ProcessInfo { public IntPtr Process, Thread; public uint Id, ThreadId; }
    [StructLayout(LayoutKind.Sequential)]
    private struct BasicLimits
    {
        public long ProcessTime, JobTime;
        public uint Flags;
        public UIntPtr MinWorkingSet, MaxWorkingSet;
        public uint ActiveLimit;
        public UIntPtr Affinity;
        public uint Priority, Scheduling;
    }
    [StructLayout(LayoutKind.Sequential)]
    private struct ExtendedLimits
    {
        public BasicLimits Basic;
        public ulong ReadOps, WriteOps, OtherOps, ReadBytes, WriteBytes, OtherBytes;
        public UIntPtr ProcessMemory, JobMemory, PeakProcessMemory, PeakJobMemory;
    }
    [StructLayout(LayoutKind.Sequential)]
    private struct Accounting
    {
        public long User, Kernel, PeriodUser, PeriodKernel;
        public uint Faults, Processes, Active, Terminated;
    }
    [DllImport("kernel32.dll", SetLastError = true)] private static extern IntPtr CreateJobObject(IntPtr security, IntPtr name);
    [DllImport("kernel32.dll", SetLastError = true)] private static extern bool SetInformationJobObject(IntPtr job, int kind, ref ExtendedLimits value, int size);
    [DllImport("kernel32.dll", SetLastError = true)] private static extern bool QueryInformationJobObject(IntPtr job, int kind, out Accounting value, int size, IntPtr written);
    [DllImport("kernel32.dll", SetLastError = true)] private static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
    [DllImport("kernel32.dll", SetLastError = true)] private static extern bool TerminateJobObject(IntPtr job, uint code);
    [DllImport("kernel32.dll", SetLastError = true)] private static extern bool TerminateProcess(IntPtr process, uint code);
    [DllImport("kernel32.dll", SetLastError = true)] private static extern bool CloseHandle(IntPtr handle);
    [DllImport("kernel32.dll", SetLastError = true)] private static extern uint ResumeThread(IntPtr thread);
    [DllImport("kernel32.dll", SetLastError = true)] private static extern uint WaitForSingleObject(IntPtr handle, uint millis);
    [DllImport("kernel32.dll", SetLastError = true)] private static extern bool GetExitCodeProcess(IntPtr handle, out uint code);
    [DllImport("kernel32.dll", SetLastError = true)] private static extern bool CreatePipe(out SafeFileHandle reader, out SafeFileHandle writer, ref Security security, uint size);
    [DllImport("kernel32.dll", SetLastError = true)] private static extern bool SetHandleInformation(SafeFileHandle handle, uint mask, uint flags);
    [DllImport("kernel32.dll", SetLastError = true)] private static extern bool InitializeProcThreadAttributeList(IntPtr list, int count, uint flags, ref IntPtr size);
    [DllImport("kernel32.dll", SetLastError = true)] private static extern bool UpdateProcThreadAttribute(IntPtr list, uint flags,
        IntPtr attribute, IntPtr value, IntPtr size, IntPtr previous, IntPtr returned);
    [DllImport("kernel32.dll")] private static extern void DeleteProcThreadAttributeList(IntPtr list);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, ExactSpelling = true, SetLastError = true)]
    private static extern SafeFileHandle CreateFileW(string name, uint access, uint share, ref Security security, uint disposition, uint flags, IntPtr template);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, ExactSpelling = true, SetLastError = true)]
    private static extern bool CreateProcessW(string application, StringBuilder command, IntPtr processSecurity, IntPtr threadSecurity,
        bool inherit, uint flags, IntPtr environment, string cwd, ref StartupExtended startup, out ProcessInfo process);

    private static void Require(bool result)
    {
        if (!result) throw new Win32Exception(Marshal.GetLastWin32Error());
    }

    private sealed class Pipe : IDisposable
    {
        public SafeFileHandle Reader, Writer;
        public Pipe(ref Security security)
        {
            Require(CreatePipe(out Reader, out Writer, ref security, 0));
            if (!SetHandleInformation(Reader, 1, 0))
            {
                int error = Marshal.GetLastWin32Error();
                Dispose();
                throw new Win32Exception(error);
            }
        }
        public void Dispose() { Reader.Dispose(); Writer.Dispose(); }
    }

    private sealed class Output
    {
        public string Base64;
        public bool Truncated;
    }

    private static Output Drain(SafeFileHandle handle, bool announce = false)
    {
        using (var stream = new FileStream(handle, FileAccess.Read))
        using (var data = new MemoryStream())
        {
            const int limit = 8192;
            var buffer = new byte[1024];
            var truncated = false;
            int size;
            while ((size = stream.Read(buffer, 0, buffer.Length)) > 0)
            {
                int keep = Math.Min(size, limit - (int)data.Length);
                data.Write(buffer, 0, keep);
                truncated |= keep < size;
#if FIXTURE
                if (announce)
                {
                    var text = Encoding.ASCII.GetString(data.ToArray());
                    int end = text.IndexOf('\n');
                    if (end >= 0)
                    {
                        int pid;
                        if (Int32.TryParse(text.Substring(0, end).Trim(), out pid)) Console.WriteLine("{\"fixturePid\":" + pid + "}");
                        announce = false;
                    }
                }
#endif
            }
            return new Output {Base64 = Convert.ToBase64String(data.ToArray()), Truncated = truncated};
        }
    }

    private static uint Active(IntPtr job)
    {
        Accounting value;
        Require(QueryInformationJobObject(job, 1, out value, Marshal.SizeOf(typeof(Accounting)), IntPtr.Zero));
        return value.Active;
    }

    private static string Command(string operation)
    {
        switch (operation)
        {
            case "powershell-version": return "$PSVersionTable.PSVersion.ToString()";
            case "powershell-edition": return "$PSVersionTable.PSEdition";
#if FIXTURE
            case "fixture-wait": return "Write-Output 'fixture-started'; Start-Sleep -Seconds 20";
            case "fixture-assignment": return "Start-Sleep -Seconds 20";
            case "fixture-flood": return "Write-Output ('x' * 25000); Write-Error ('y' * 25000)";
            case "fixture-cap":
            case "fixture-tree":
                return "$ErrorActionPreference='Stop'; $p=Start-Process ($PSHOME + '\\powershell.exe') " +
                    "-ArgumentList '-NoProfile','-EncodedCommand','" +
                    Convert.ToBase64String(Encoding.Unicode.GetBytes("Start-Sleep -Seconds 20")) + "' -PassThru; " +
                    "Write-Output $p.Id; Start-Sleep -Seconds 20";
#endif
            default: throw new ArgumentException();
        }
    }

    private static long Now() { return DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(); }
    private static string Bool(bool value) { return value ? "true" : "false"; }

    private static int Main(string[] args)
    {
        IntPtr job = IntPtr.Zero;
        ProcessInfo process = new ProcessInfo();
        IntPtr environment = IntPtr.Zero;
        bool assigned = false;
        try
        {
            if (args.Length != 3) return 2;
            string script = Command(args[0]);
            int timeout = Int32.Parse(args[1], CultureInfo.InvariantCulture);
            long expires = Int64.Parse(args[2], CultureInfo.InvariantCulture);
            if (timeout < 1 || timeout > 15000 || expires <= Now()) return 2;
            uint limit = 1;
#if FIXTURE
            // A separately compiled test binary exercises child-process cleanup. None of
            // these operation IDs can be launched by the production build.
            if (args[0] == "fixture-tree") limit = 2;
#endif
            var clock = Stopwatch.StartNew();
            job = CreateJobObject(IntPtr.Zero, IntPtr.Zero);
            Require(job != IntPtr.Zero);
            var limits = new ExtendedLimits { Basic = new BasicLimits {Flags = 0x2008, ActiveLimit = limit} };
            Require(SetInformationJobObject(job, 9, ref limits, Marshal.SizeOf(typeof(ExtendedLimits))));

            var security = new Security {Size = Marshal.SizeOf(typeof(Security)), Inherit = 1};
            using (var output = new Pipe(ref security))
            using (var error = new Pipe(ref security))
            using (var input = CreateFileW("NUL", 0x80000000, 3, ref security, 3, 0, IntPtr.Zero))
            {
                Require(!input.IsInvalid);
                string system = Environment.SystemDirectory;
                string systemRoot = Environment.GetEnvironmentVariable("SystemRoot");
                if (String.IsNullOrEmpty(systemRoot) ||
                    !String.Equals(system, Path.Combine(systemRoot, "System32"), StringComparison.OrdinalIgnoreCase))
                    return 3;
                string powershell = Path.Combine(system, "WindowsPowerShell", "v1.0", "powershell.exe");
                environment = Marshal.StringToHGlobalUni("SystemRoot=" + Path.GetDirectoryName(system) + "\0WINDIR=" + Path.GetDirectoryName(system) + "\0\0");
                var startup = new Startup {Size = Marshal.SizeOf(typeof(StartupExtended)), Flags = 0x100,
                    Input = input.DangerousGetHandle(), Output = output.Writer.DangerousGetHandle(), Error = error.Writer.DangerousGetHandle()};
                string encoded = Convert.ToBase64String(Encoding.Unicode.GetBytes(script));
                CreateSuspended(powershell, encoded, environment, system, startup, out process);
                IntPtr assignmentJob = job;
#if FIXTURE
                if (args[0] == "fixture-assignment")
                {
                    Console.WriteLine("{\"fixturePid\":" + process.Id + "}");
                    assignmentJob = IntPtr.Zero;
                }
#endif
                Require(AssignProcessToJobObject(assignmentJob, process.Process));
                assigned = true;
                output.Writer.Dispose();
                error.Writer.Dispose();
                var readOut = Task.Run(() => Drain(output.Reader, args[0] == "fixture-tree"));
                var readErr = Task.Run(() => Drain(error.Reader));
                Console.WriteLine("{\"ready\":true}");
                var gate = Task.Run(() => Console.ReadLine());
                string state = null;
                while (!gate.IsCompleted && state == null)
                {
                    if (Now() >= expires) state = "expired";
                    else if (clock.ElapsedMilliseconds >= timeout) state = "timed-out";
                    else Thread.Sleep(10);
                }
                if (state == null && gate.Result != "go") state = "cancelled";
                if (state == null && Now() >= expires) state = "expired";
                if (state == null && clock.ElapsedMilliseconds >= timeout) state = "timed-out";
                if (state == null)
                {
                    Require(ResumeThread(process.Thread) != UInt32.MaxValue);
                    var cancel = Task.Run(() => Console.ReadLine());
                    while (Active(job) != 0)
                    {
                        if (cancel.IsCompleted) { state = "cancelled"; break; }
                        if (Now() >= expires) { state = "expired"; break; }
                        if (clock.ElapsedMilliseconds >= timeout) { state = "timed-out"; break; }
                        Thread.Sleep(10);
                    }
                }
                if (state != null && Active(job) != 0) Require(TerminateJobObject(job, 1));
                var wait = Stopwatch.StartNew();
                while (Active(job) != 0 && wait.ElapsedMilliseconds < 3000) Thread.Sleep(10);
                Require(Active(job) == 0 && WaitForSingleObject(process.Process, 100) == 0);
                uint code;
                Require(GetExitCodeProcess(process.Process, out code));
                Require(Task.WaitAll(new Task[] {readOut, readErr}, 3000));
                Console.WriteLine("{\"state\":\"" + (state ?? "exited") + "\",\"exitCode\":" + code +
                    ",\"durationMs\":" + clock.ElapsedMilliseconds + ",\"stdout\":\"" + readOut.Result.Base64 +
                    "\",\"stderr\":\"" + readErr.Result.Base64 + "\",\"truncated\":" +
                    Bool(readOut.Result.Truncated || readErr.Result.Truncated) + "}");
            }
            return 0;
        }
        catch
        {
            // Do not emit paths, arguments or process data on failure.
            return 3;
        }
        finally
        {
            if (!assigned && process.Process != IntPtr.Zero)
            {
                TerminateProcess(process.Process, 1);
                WaitForSingleObject(process.Process, 3000);
            }
            if (job != IntPtr.Zero) CloseHandle(job);
            if (process.Thread != IntPtr.Zero) CloseHandle(process.Thread);
            if (process.Process != IntPtr.Zero) CloseHandle(process.Process);
            if (environment != IntPtr.Zero) Marshal.FreeHGlobal(environment);
        }
    }

    private static void CreateSuspended(string executable, string encoded, IntPtr environment,
        string cwd, Startup startup, out ProcessInfo process)
    {
        IntPtr size = IntPtr.Zero;
        InitializeProcThreadAttributeList(IntPtr.Zero, 1, 0, ref size);
        Require(size != IntPtr.Zero);
        IntPtr list = Marshal.AllocHGlobal(size);
        IntPtr handles = IntPtr.Zero;
        bool initialized = false;
        try
        {
            Require(InitializeProcThreadAttributeList(list, 1, 0, ref size));
            initialized = true;
            handles = Marshal.AllocHGlobal(3 * IntPtr.Size);
            Marshal.WriteIntPtr(handles, 0, startup.Input);
            Marshal.WriteIntPtr(handles, IntPtr.Size, startup.Output);
            Marshal.WriteIntPtr(handles, 2 * IntPtr.Size, startup.Error);
            Require(UpdateProcThreadAttribute(list, 0, new IntPtr(0x20002), handles,
                new IntPtr(3 * IntPtr.Size), IntPtr.Zero, IntPtr.Zero));
            var extended = new StartupExtended {Startup = startup, Attributes = list};
            Require(CreateProcessW(executable, new StringBuilder("\"" + executable +
                "\" -NoLogo -NoProfile -NonInteractive -EncodedCommand " + encoded),
                IntPtr.Zero, IntPtr.Zero, true, 0x08080404, environment, cwd, ref extended, out process));
        }
        finally
        {
            if (initialized) DeleteProcThreadAttributeList(list);
            if (handles != IntPtr.Zero) Marshal.FreeHGlobal(handles);
            Marshal.FreeHGlobal(list);
        }
    }
}
