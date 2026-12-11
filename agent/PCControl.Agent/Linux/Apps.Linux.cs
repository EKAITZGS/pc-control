using System.Diagnostics;
using System.Text.Json.Nodes;
using PCControl.Agent.Linux;

namespace PCControl.Agent;

/// <summary>Linux helper side of Apps: open apps = processes that own a taskbar window (X11). Without X11 (Wayland),
/// this user's programs that have an entry in the apps menu, which is what a taskbar would show.</summary>
public static partial class Apps
{
    /// <summary>`PCControl.Agent apps` → JSON array printed to stdout.</summary>
    public static string ListJson()
    {
        var menu = Desktop.Apps();
        var byPid = new Dictionary<int, string>();
        using (var x = X11.Open())
        {
            if (x is not null)
            {
                foreach (var w in x.AppWindows())
                    if (x.Pid(w) is { } pid && pid != Environment.ProcessId && !byPid.ContainsKey(pid)) byPid[pid] = x.Title(w);
            }
            else
                foreach (var p in MenuProcesses(menu)) byPid[p.Pid] = p.Name;
        }
        var list = new JsonArray();
        foreach (var (pid, title) in byPid)
        {
            try
            {
                using var p = Process.GetProcessById(pid);
                if (Protected.Contains(p.ProcessName)) continue;
                var exe = Path.GetFileName(Sys.ExePath(pid) ?? p.ProcessName);
                var entry = Desktop.ForExe(menu, exe);
                list.Add(new JsonObject
                {
                    ["pid"] = pid, ["name"] = p.ProcessName, ["title"] = title,
                    ["description"] = entry?.Name,
                    ["memory_bytes"] = p.WorkingSet64,
                    ["icon"] = Desktop.IconPng(entry?.Icon),
                });
            }
            catch { /* exited meanwhile */ }
        }
        return list.ToJsonString();
    }

    public static bool IsDesktopShell(string processName) => Protected.Contains(processName) || NoForce.Contains(processName);

    /// <summary>The first process of each menu app this user runs (its parent is not the same program).</summary>
    static IEnumerable<(int Pid, string Name)> MenuProcesses(List<Desktop.Entry> menu)
    {
        var uid = Sys.Uid(Environment.ProcessId);
        var exes = new Dictionary<int, string>();
        foreach (var dir in Directory.EnumerateDirectories("/proc"))
            if (int.TryParse(Path.GetFileName(dir), out var pid) && pid != Environment.ProcessId && Sys.Uid(pid) == uid && Sys.ExePath(pid) is { } path)
                exes[pid] = Path.GetFileName(path);
        foreach (var (pid, exe) in exes)
        {
            if (Desktop.ForExe(menu, exe) is not { } app) continue;
            if (Parent(pid) is { } parent && exes.GetValueOrDefault(parent) == exe) continue;
            yield return (pid, app.Name);
        }
    }

    static int? Parent(int pid)
    {
        try
        {
            var stat = File.ReadAllText($"/proc/{pid}/stat");
            return int.Parse(stat[(stat.LastIndexOf(')') + 2)..].Split(' ')[1]); // "pid (comm) state ppid …"; comm may contain spaces
        }
        catch { return null; }
    }

    /// <summary>`PCControl.Agent close &lt;pid&gt;` → asks that process's windows to close (like clicking X); without X11, SIGTERM.</summary>
    public static int PostClose(int pid)
    {
        using var x = X11.Open();
        if (x is null)
        {
            try { Process.GetProcessById(pid).Dispose(); } catch { return 0; }
            return Sys.Run("kill", "-TERM", pid.ToString()).Code == 0 ? 1 : 0;
        }
        var posted = 0;
        foreach (var w in x.AppWindows().ToList())
            if (x.Pid(w) == pid) { x.Close(w); posted++; }
        return posted;
    }
}
