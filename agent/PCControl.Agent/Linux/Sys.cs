using System.Diagnostics;

namespace PCControl.Agent.Linux;

/// <summary>Small Linux helpers: find a command, run one with fixed arguments (never through a shell), read /proc.</summary>
public static class Sys
{
    public const string DefaultPath = "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:/snap/bin";

    public static string? Which(string cmd)
    {
        foreach (var dir in (Environment.GetEnvironmentVariable("PATH") ?? DefaultPath).Split(':').Concat(DefaultPath.Split(':')))
            if (dir.Length > 0 && File.Exists(Path.Combine(dir, cmd))) return Path.Combine(dir, cmd);
        return null;
    }

    /// <summary>Exit code and stdout; -1 when the command is missing or ran past the timeout (then it is killed).</summary>
    public static (int Code, string Out) Run(string file, IEnumerable<string> args, int timeoutMs = 15_000)
    {
        var psi = new ProcessStartInfo(file) { UseShellExecute = false, RedirectStandardOutput = true, RedirectStandardError = true };
        foreach (var a in args) psi.ArgumentList.Add(a);
        try
        {
            using var p = Process.Start(psi)!;
            var output = p.StandardOutput.ReadToEndAsync();
            _ = p.StandardError.ReadToEndAsync();
            if (!p.WaitForExit(timeoutMs)) { try { p.Kill(true); } catch { /* gone */ } return (-1, ""); }
            return (p.ExitCode, output.Result);
        }
        catch (System.ComponentModel.Win32Exception) { return (-1, ""); }
    }

    public static (int Code, string Out) Run(string file, params string[] args) => Run(file, (IEnumerable<string>)args);

    /// <summary>Starts a program the user keeps (an app, a browser) without waiting. Its standard streams go to /dev/null: an app
    /// that kept the helper's stdout would make the service wait for it to close. The arguments are "$@", never parsed by sh.</summary>
    public static void Detach(string file, params string[] args)
    {
        var psi = new ProcessStartInfo("/bin/sh") { UseShellExecute = false };
        foreach (var a in (string[])["-c", "exec \"$@\" </dev/null >/dev/null 2>&1", "sh", file, .. args]) psi.ArgumentList.Add(a);
        Process.Start(psi)?.Dispose();
    }

    /// <summary>The real uid a process runs as, from /proc/PID/status.</summary>
    public static int? Uid(int pid)
    {
        try
        {
            foreach (var line in File.ReadLines($"/proc/{pid}/status"))
                if (line.StartsWith("Uid:")) return int.Parse(line.Split('\t', StringSplitOptions.RemoveEmptyEntries)[1]);
        }
        catch { /* exited */ }
        return null;
    }

    /// <summary>Full path of a process's program (only for our own processes or as root).</summary>
    public static string? ExePath(int pid)
    {
        try { return new FileInfo($"/proc/{pid}/exe").LinkTarget?.Replace(" (deleted)", ""); } catch { return null; }
    }

    /// <summary>KEY=VALUE lines (os-release, `loginctl show-*`) as a dictionary; quotes removed.</summary>
    public static Dictionary<string, string> KeyValues(string text)
    {
        var d = new Dictionary<string, string>();
        foreach (var line in text.Split('\n'))
        {
            var i = line.IndexOf('=');
            if (i > 0) d[line[..i].Trim()] = line[(i + 1)..].Trim().Trim('"');
        }
        return d;
    }
}
