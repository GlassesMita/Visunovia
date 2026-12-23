using System;
using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading.Tasks;
using Microsoft.Win32.SafeHandles;

// One trusted Windows NativeAOT host per session. Only the player selects the
// executable. The job owns its lifetime, not a security boundary for scripts.
internal sealed class ScriptProcess : IScriptTransport
{
    const int MaxReplyBytes = 1 << 20;
    static readonly UTF8Encoding Utf8 = new(false, true);
    readonly Process host;
    internal SafeProcessHandle MeasurementHandle => host.SafeHandle;
    readonly SafeFileHandle job;
    readonly object gate = new();
    byte[] reply = new byte[4096];
    bool closed;

    internal ScriptProcess(string hostExe)
    {
        if (!Path.IsPathFullyQualified(hostExe) || !hostExe.EndsWith(".exe", StringComparison.OrdinalIgnoreCase))
            throw new InvalidDataException("Expected an absolute VNScriptHost executable path.");
        string path = Path.GetFullPath(hostExe);
        string directory = Path.GetDirectoryName(path)!;
        if ((File.GetAttributes(directory) & FileAttributes.ReparsePoint) != 0 ||
            (File.GetAttributes(path) & (FileAttributes.Directory | FileAttributes.ReparsePoint)) != 0)
            throw new InvalidDataException("VNScriptHost requires a regular executable and directory.");

        var info = new ProcessStartInfo(path)
        {
            WorkingDirectory = directory,
            UseShellExecute = false,
            CreateNoWindow = true,
            RedirectStandardInput = true,
            RedirectStandardOutput = true,
            StandardInputEncoding = Utf8,
            StandardOutputEncoding = Utf8
        };
        // Do not pass player credentials, test approval, profiling, startup
        // hooks, or additional assembly probing paths to the script runtime.
        info.Environment.Clear();
        foreach (var key in new[] {
            "SystemRoot", "SystemDrive", "WINDIR", "ProgramFiles", "ProgramFiles(x86)", "ProgramW6432",
            "ProgramData", "TEMP", "TMP", "USERPROFILE", "LOCALAPPDATA", "APPDATA"
        })
            if (Environment.GetEnvironmentVariable(key) is string value) info.Environment[key] = value;
        info.Environment["PATH"] = Environment.SystemDirectory;

        job = CreateJobObjectW(0, 0);
        try
        {
            if (job.IsInvalid) throw new Win32Exception(Marshal.GetLastWin32Error());
            const int JobObjectExtendedLimitInformation = 9;
            const uint KillOnJobClose = 0x2000;
            var limits = new JobLimits { LimitFlags = KillOnJobClose };
            if (SetInformationJobObject(job, JobObjectExtendedLimitInformation, ref limits, Marshal.SizeOf<JobLimits>()) == 0)
                throw new Win32Exception(Marshal.GetLastWin32Error());
            host = Process.Start(info) ?? throw new InvalidOperationException("Could not run VNScriptHost.");
            // The trusted host blocks for its first request. No script bytes
            // or commands are sent until it belongs to this non-inherited job.
            if (AssignProcessToJobObject(job, host.SafeHandle) == 0)
                throw new Win32Exception(Marshal.GetLastWin32Error());
        }
        catch
        {
            job.Dispose();
            if (host != null)
            {
                try { host.Kill(); }
                catch (InvalidOperationException) { }
                finally { host.Dispose(); }
            }
            throw;
        }
    }

    public string Exchange(string request, TimeSpan timeout)
    {
        lock (gate)
        {
            ObjectDisposedException.ThrowIf(closed, this);
            try
            {
                if (timeout <= TimeSpan.Zero) throw new TimeoutException();
                if (request.AsSpan().ContainsAny('\r', '\n'))
                    throw new InvalidDataException("VNScriptHost expects one request per line.");
                // Redirected Windows pipes can block on either operation. Run
                // both on the worker so even a full stdin pipe has a deadline.
                return Task.Run(() => RoundTrip(request)).WaitAsync(timeout).GetAwaiter().GetResult();
            }
            catch
            {
                Stop(graceful: false);
                throw;
            }
        }
    }

    string RoundTrip(string request)
    {
        host.StandardInput.WriteLine(request);
        Stream output = host.StandardOutput.BaseStream;
        int used = 0;
        while (true)
        {
            // Bound the encoded bytes before allocating the decoded string.
            // Reserve room for a possible CRLF after an exactly full payload.
            if (used == reply.Length) Array.Resize(ref reply, Math.Min(reply.Length * 2, MaxReplyBytes + 2));
            int count = output.Read(reply, used, reply.Length - used);
            if (count == 0) throw new EndOfStreamException("VNScriptHost closed before completing a response.");
            int newline = Array.IndexOf(reply, (byte)'\n', used, count);
            used += count;
            if (newline >= 0)
            {
                int length = newline > 0 && reply[newline - 1] == '\r' ? newline - 1 : newline;
                if (newline != used - 1 || length == 0 || length > MaxReplyBytes ||
                    reply.AsSpan(0, length).Contains((byte)'\r'))
                    throw new InvalidDataException("Invalid VNScriptHost response framing.");
                try { return Utf8.GetString(reply, 0, length); }
                catch (DecoderFallbackException ex) { throw new InvalidDataException("Invalid VNScriptHost UTF-8.", ex); }
            }
            if (used > MaxReplyBytes && !(used == MaxReplyBytes + 1 && reply[MaxReplyBytes] == '\r'))
                throw new InvalidDataException("VNScriptHost response exceeds 1 MiB.");
        }
    }

    void Stop(bool graceful)
    {
        if (closed) return;
        closed = true;
        try
        {
            if (graceful)
            {
                try { host.StandardInput.Close(); }
                catch (IOException) { }
                if (host.WaitForExit(250)) return;
            }
            // On timeout close the job before touching the blocked pipes.
            job.Dispose();
            host.WaitForExit(500);
        }
        finally
        {
            job.Dispose();
            host.StandardOutput.Dispose();
            if (!graceful) host.StandardInput.BaseStream.Dispose();
            host.Dispose();
        }
    }

    public void Dispose()
    {
        lock (gate) Stop(graceful: true);
    }

    // JOBOBJECT_EXTENDED_LIMIT_INFORMATION, including the basic limits and IO_COUNTERS.
    [StructLayout(LayoutKind.Sequential)]
    struct JobLimits
    {
        public long ProcessTime, JobTime;
        public uint LimitFlags;
        public nuint MinWorkingSet, MaxWorkingSet;
        public uint ActiveProcessLimit;
        public nuint Affinity;
        public uint Priority, SchedulingClass;
        public ulong Reads, Writes, Other, ReadBytes, WrittenBytes, OtherBytes;
        public nuint ProcessMemory, JobMemory, PeakProcessMemory, PeakJobMemory;
    }

    [DllImport("kernel32", SetLastError = true, ExactSpelling = true)]
    static extern SafeFileHandle CreateJobObjectW(nint attributes, nint name);
    [DllImport("kernel32", SetLastError = true)]
    static extern int SetInformationJobObject(SafeFileHandle job, int kind, ref JobLimits limits, int length);
    [DllImport("kernel32", SetLastError = true)]
    static extern int AssignProcessToJobObject(SafeFileHandle job, SafeProcessHandle process);
}
