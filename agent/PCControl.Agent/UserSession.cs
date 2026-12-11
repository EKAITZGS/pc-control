using System.ComponentModel;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using Microsoft.Win32.SafeHandles;

namespace PCControl.Agent;

/// <summary>
/// The service runs in session 0 and cannot see the user's windows. This runs this same exe with fixed
/// arguments inside the signed-in user's session (as that user) and returns what it prints.
/// </summary>
public static class UserSession
{
    public sealed class NoUserException() : Exception("NO_USER_SESSION");

    public static uint ActiveSessionId => WTSGetActiveConsoleSessionId();

    /// <summary>A process of the person at the screen (not a system process, not another session).</summary>
    public static bool IsOurs(Process p) => p.SessionId == ActiveSessionId;

    /// <summary>Locks the screen of the signed-in user.</summary>
    public static void Lock() => Run("lock", TimeSpan.FromSeconds(5));

    /// <summary>true when someone is signed in at the screen and the session is not locked.</summary>
    public static bool IsUnlocked()
    {
        uint session = WTSGetActiveConsoleSessionId();
        if (session == 0xFFFFFFFF || !WTSQuerySessionInformation(IntPtr.Zero, session, 25 /*WTSSessionInfoEx*/, out var buf, out _)) return false;
        try
        {
            // WTSINFOEXW { DWORD Level; WTSINFOEX_LEVEL1_W Data (8-aligned) { ULONG SessionId; int SessionState; LONG SessionFlags; ... } }
            if (Marshal.ReadInt32(buf, 0) != 1) return false;
            return Marshal.ReadInt32(buf, 12) == 0 /*WTSActive*/ && Marshal.ReadInt32(buf, 16) == 1 /*WTS_SESSIONSTATE_UNLOCK*/;
        }
        finally { WTSFreeMemory(buf); }
    }

    public static string Run(string args, TimeSpan timeout)
    {
        var exe = Environment.ProcessPath!;
        uint session = WTSGetActiveConsoleSessionId();
        if (session == 0xFFFFFFFF) throw new NoUserException();

        if (!WTSQueryUserToken(session, out var userToken))
        {
            int e = Marshal.GetLastWin32Error();
            if (e == 1314) return RunHere(exe, args, timeout); // not SYSTEM (console/debug run): we already are the user
            if (e == 1008) throw new NoUserException();        // ERROR_NO_TOKEN: nobody signed in
            throw new Win32Exception(e, "WTSQueryUserToken");
        }

        IntPtr env = IntPtr.Zero, readPipe = IntPtr.Zero, writePipe = IntPtr.Zero;
        var pi = new PROCESS_INFORMATION();
        try
        {
            if (!CreateEnvironmentBlock(out env, userToken, false)) env = IntPtr.Zero;
            var sa = new SECURITY_ATTRIBUTES { nLength = Marshal.SizeOf<SECURITY_ATTRIBUTES>(), bInheritHandle = true };
            if (!CreatePipe(out readPipe, out writePipe, ref sa, 0)) throw new Win32Exception(Marshal.GetLastWin32Error(), "CreatePipe");
            SetHandleInformation(readPipe, 1 /*HANDLE_FLAG_INHERIT*/, 0); // only the write end goes to the child

            var si = new STARTUPINFO
            {
                cb = Marshal.SizeOf<STARTUPINFO>(), lpDesktop = @"winsta0\default",
                dwFlags = 0x100 /*STARTF_USESTDHANDLES*/, hStdOutput = writePipe, hStdError = writePipe,
            };
            var cmd = new StringBuilder($"\"{exe}\" {args}");
            const uint flags = 0x08000000 /*CREATE_NO_WINDOW*/ | 0x00000400 /*CREATE_UNICODE_ENVIRONMENT*/;
            if (!CreateProcessAsUser(userToken, exe, cmd, IntPtr.Zero, IntPtr.Zero, true, flags, env, null, ref si, out pi))
                throw new Win32Exception(Marshal.GetLastWin32Error(), "CreateProcessAsUser");
            CloseHandle(writePipe); writePipe = IntPtr.Zero; // so the read ends when the child exits

            using var stream = new FileStream(new SafeFileHandle(readPipe, ownsHandle: true), FileAccess.Read);
            readPipe = IntPtr.Zero;
            var readTask = new StreamReader(stream, Encoding.UTF8).ReadToEndAsync();
            if (WaitForSingleObject(pi.hProcess, (uint)timeout.TotalMilliseconds) != 0)
            {
                TerminateProcess(pi.hProcess, 1);
                throw new TimeoutException("Helper timed out");
            }
            return readTask.Wait(TimeSpan.FromSeconds(2)) ? readTask.Result : "";
        }
        finally
        {
            if (pi.hProcess != IntPtr.Zero) CloseHandle(pi.hProcess);
            if (pi.hThread != IntPtr.Zero) CloseHandle(pi.hThread);
            if (writePipe != IntPtr.Zero) CloseHandle(writePipe);
            if (readPipe != IntPtr.Zero) CloseHandle(readPipe);
            if (env != IntPtr.Zero) DestroyEnvironmentBlock(env);
            CloseHandle(userToken);
        }
    }

    /// <summary>A long-running helper (live screen): its stdout as a stream; Dispose kills it.</summary>
    public sealed class Streaming(Stream output, Action kill) : IDisposable
    {
        public Stream Output { get; } = output;
        public void Dispose() { try { kill(); } catch { /* already gone */ } Output.Dispose(); }
    }

    public static Streaming Start(string args)
    {
        var exe = Environment.ProcessPath!;
        uint session = WTSGetActiveConsoleSessionId();
        if (session == 0xFFFFFFFF) throw new NoUserException();
        if (!WTSQueryUserToken(session, out var userToken))
        {
            int e = Marshal.GetLastWin32Error();
            if (e == 1314) // not SYSTEM (console/debug run): we already are the user
            {
                var p = Process.Start(new ProcessStartInfo(exe, args) { UseShellExecute = false, RedirectStandardOutput = true, CreateNoWindow = true })!;
                return new Streaming(p.StandardOutput.BaseStream, () => { p.Kill(); p.Dispose(); });
            }
            if (e == 1008) throw new NoUserException();
            throw new Win32Exception(e, "WTSQueryUserToken");
        }
        IntPtr env = IntPtr.Zero, readPipe = IntPtr.Zero, writePipe = IntPtr.Zero;
        var pi = new PROCESS_INFORMATION();
        try
        {
            if (!CreateEnvironmentBlock(out env, userToken, false)) env = IntPtr.Zero;
            var sa = new SECURITY_ATTRIBUTES { nLength = Marshal.SizeOf<SECURITY_ATTRIBUTES>(), bInheritHandle = true };
            if (!CreatePipe(out readPipe, out writePipe, ref sa, 1 << 20)) throw new Win32Exception(Marshal.GetLastWin32Error(), "CreatePipe");
            SetHandleInformation(readPipe, 1, 0);
            var si = new STARTUPINFO { cb = Marshal.SizeOf<STARTUPINFO>(), lpDesktop = @"winsta0\default", dwFlags = 0x100, hStdOutput = writePipe };
            const uint flags = 0x08000000 | 0x00000400;
            if (!CreateProcessAsUser(userToken, exe, new StringBuilder($"\"{exe}\" {args}"), IntPtr.Zero, IntPtr.Zero, true, flags, env, null, ref si, out pi))
                throw new Win32Exception(Marshal.GetLastWin32Error(), "CreateProcessAsUser");
            CloseHandle(writePipe); writePipe = IntPtr.Zero;
            CloseHandle(pi.hThread); pi.hThread = IntPtr.Zero;
            var stream = new FileStream(new SafeFileHandle(readPipe, ownsHandle: true), FileAccess.Read, 1 << 16);
            readPipe = IntPtr.Zero;
            var hProcess = pi.hProcess; pi.hProcess = IntPtr.Zero;
            return new Streaming(stream, () => { TerminateProcess(hProcess, 0); CloseHandle(hProcess); });
        }
        finally
        {
            if (pi.hProcess != IntPtr.Zero) CloseHandle(pi.hProcess);
            if (writePipe != IntPtr.Zero) CloseHandle(writePipe);
            if (readPipe != IntPtr.Zero) CloseHandle(readPipe);
            if (env != IntPtr.Zero) DestroyEnvironmentBlock(env);
            CloseHandle(userToken);
        }
    }

    /// <summary>A long-running helper the service writes to (remote control): its stdin as a stream; Dispose kills it.</summary>
    public sealed class Interactive(Stream input, Action kill) : IDisposable
    {
        public void Write(string s) { var b = Encoding.UTF8.GetBytes(s); input.Write(b, 0, b.Length); input.Flush(); }
        public void Dispose() { try { kill(); } catch { /* already gone */ } try { input.Dispose(); } catch { /* already gone */ } }
    }

    /// <summary>Start a helper in the user's session with its stdin redirected back to us (events we feed it).</summary>
    public static Interactive StartInteractive(string args)
    {
        var exe = Environment.ProcessPath!;
        uint session = WTSGetActiveConsoleSessionId();
        if (session == 0xFFFFFFFF) throw new NoUserException();
        if (!WTSQueryUserToken(session, out var userToken))
        {
            int e = Marshal.GetLastWin32Error();
            if (e == 1314) // not SYSTEM (console/debug run): we already are the user
            {
                var p = Process.Start(new ProcessStartInfo(exe, args) { UseShellExecute = false, RedirectStandardInput = true, CreateNoWindow = true })!;
                return new Interactive(p.StandardInput.BaseStream, () => { p.Kill(); p.Dispose(); });
            }
            if (e == 1008) throw new NoUserException();
            throw new Win32Exception(e, "WTSQueryUserToken");
        }
        IntPtr env = IntPtr.Zero, readPipe = IntPtr.Zero, writePipe = IntPtr.Zero;
        var pi = new PROCESS_INFORMATION();
        try
        {
            if (!CreateEnvironmentBlock(out env, userToken, false)) env = IntPtr.Zero;
            var sa = new SECURITY_ATTRIBUTES { nLength = Marshal.SizeOf<SECURITY_ATTRIBUTES>(), bInheritHandle = true };
            if (!CreatePipe(out readPipe, out writePipe, ref sa, 1 << 16)) throw new Win32Exception(Marshal.GetLastWin32Error(), "CreatePipe");
            SetHandleInformation(writePipe, 1, 0); // only the read end goes to the child
            var si = new STARTUPINFO { cb = Marshal.SizeOf<STARTUPINFO>(), lpDesktop = @"winsta0\default", dwFlags = 0x100, hStdInput = readPipe };
            const uint flags = 0x08000000 | 0x00000400;
            if (!CreateProcessAsUser(userToken, exe, new StringBuilder($"\"{exe}\" {args}"), IntPtr.Zero, IntPtr.Zero, true, flags, env, null, ref si, out pi))
                throw new Win32Exception(Marshal.GetLastWin32Error(), "CreateProcessAsUser");
            CloseHandle(readPipe); readPipe = IntPtr.Zero;
            CloseHandle(pi.hThread); pi.hThread = IntPtr.Zero;
            var stream = new FileStream(new SafeFileHandle(writePipe, ownsHandle: true), FileAccess.Write);
            writePipe = IntPtr.Zero;
            var hProcess = pi.hProcess; pi.hProcess = IntPtr.Zero;
            return new Interactive(stream, () => { TerminateProcess(hProcess, 0); CloseHandle(hProcess); });
        }
        finally
        {
            if (pi.hProcess != IntPtr.Zero) CloseHandle(pi.hProcess);
            if (pi.hThread != IntPtr.Zero) CloseHandle(pi.hThread);
            if (readPipe != IntPtr.Zero) CloseHandle(readPipe);
            if (writePipe != IntPtr.Zero) CloseHandle(writePipe);
            if (env != IntPtr.Zero) DestroyEnvironmentBlock(env);
            CloseHandle(userToken);
        }
    }

    static string RunHere(string exe, string args, TimeSpan timeout)
    {
        using var p = Process.Start(new ProcessStartInfo(exe, args) { UseShellExecute = false, RedirectStandardOutput = true, CreateNoWindow = true })!;
        var output = p.StandardOutput.ReadToEndAsync();
        if (!p.WaitForExit(timeout)) { p.Kill(); throw new TimeoutException("Helper timed out"); }
        return output.Result;
    }

    [StructLayout(LayoutKind.Sequential)] struct SECURITY_ATTRIBUTES { public int nLength; public IntPtr lpSecurityDescriptor; public bool bInheritHandle; }
    [StructLayout(LayoutKind.Sequential)] struct PROCESS_INFORMATION { public IntPtr hProcess, hThread; public int dwProcessId, dwThreadId; }
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct STARTUPINFO
    {
        public int cb; public string? lpReserved, lpDesktop, lpTitle;
        public int dwX, dwY, dwXSize, dwYSize, dwXCountChars, dwYCountChars, dwFillAttribute, dwFlags;
        public short wShowWindow, cbReserved2; public IntPtr lpReserved2, hStdInput, hStdOutput, hStdError;
    }

    [DllImport("kernel32.dll")] static extern uint WTSGetActiveConsoleSessionId();
    [DllImport("wtsapi32.dll", SetLastError = true)] static extern bool WTSQuerySessionInformation(IntPtr server, uint session, int infoClass, out IntPtr buffer, out int bytes);
    [DllImport("wtsapi32.dll")] static extern void WTSFreeMemory(IntPtr memory);
    [DllImport("wtsapi32.dll", SetLastError = true)] static extern bool WTSQueryUserToken(uint session, out IntPtr token);
    [DllImport("userenv.dll", SetLastError = true)] static extern bool CreateEnvironmentBlock(out IntPtr env, IntPtr token, bool inherit);
    [DllImport("userenv.dll")] static extern bool DestroyEnvironmentBlock(IntPtr env);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool CreatePipe(out IntPtr read, out IntPtr write, ref SECURITY_ATTRIBUTES sa, int size);
    [DllImport("kernel32.dll")] static extern bool SetHandleInformation(IntPtr h, int mask, int flags);
    [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern bool CreateProcessAsUser(IntPtr token, string app, StringBuilder cmd, IntPtr pa, IntPtr ta, bool inherit, uint flags,
        IntPtr env, string? dir, ref STARTUPINFO si, out PROCESS_INFORMATION pi);
    [DllImport("kernel32.dll")] static extern uint WaitForSingleObject(IntPtr h, uint ms);
    [DllImport("kernel32.dll")] static extern bool TerminateProcess(IntPtr h, uint code);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
}
