using System.Diagnostics;
using PCControl.Agent.Linux;

namespace PCControl.Agent;

/// <summary>
/// Linux side of UserSession: the service runs as root with no display. The person at the screen is logind's active session
/// on seat0; helpers run this same program as that user (setpriv), with the display variables of their desktop.
/// </summary>
public static class UserSession
{
    public sealed class NoUserException() : Exception("NO_USER_SESSION");

    public sealed record Session(string Id, int Uid, string User, bool Locked, Dictionary<string, string> Env);

    /// <summary>The graphical session in front of the screen, or null (nobody signed in, or the login screen).</summary>
    public static Session? Active()
    {
        var id = Sys.Run("loginctl", "show-seat", "seat0", "-p", "ActiveSession", "--value").Out.Trim();
        if (id.Length == 0) return null;
        var s = Sys.KeyValues(Sys.Run("loginctl", "show-session", id, "-p", "User", "-p", "Name", "-p", "Class", "-p", "Active", "-p", "LockedHint", "-p", "Type").Out);
        if (s.GetValueOrDefault("Class") != "user" || s.GetValueOrDefault("Active") != "yes" || !int.TryParse(s.GetValueOrDefault("User"), out var uid)) return null;
        return new(id, uid, s.GetValueOrDefault("Name") ?? "", s.GetValueOrDefault("LockedHint") == "yes", DesktopEnv(uid));
    }

    /// <summary>true when someone is signed in at the screen and the session is not locked.</summary>
    public static bool IsUnlocked() => Active() is { Locked: false };

    public static bool IsOurs(Process p) => Active() is { } s && Sys.Uid(p.Id) == s.Uid;

    /// <summary>Locks the screen through logind, which every desktop (GNOME, Cinnamon, MATE, KDE, Xfce) obeys.</summary>
    public static void Lock()
    {
        if (Active() is not { } s) throw new NoUserException();
        Sys.Run("loginctl", "lock-session", s.Id);
    }

    public static string Run(string args, TimeSpan timeout)
    {
        using var p = Process.Start(Helper(args, redirectError: true))!;
        var output = p.StandardOutput.ReadToEndAsync();
        _ = p.StandardError.ReadToEndAsync();
        if (!p.WaitForExit(timeout)) { try { p.Kill(true); } catch { /* gone */ } throw new TimeoutException("Helper timed out"); }
        return output.Result;
    }

    /// <summary>A long-running helper (live screen): its stdout as a stream; Dispose kills it.</summary>
    public sealed class Streaming(Stream output, Action kill) : IDisposable
    {
        public Stream Output { get; } = output;
        public void Dispose() { try { kill(); } catch { /* already gone */ } Output.Dispose(); }
    }

    public static Streaming Start(string args)
    {
        var p = Process.Start(Helper(args, redirectError: false))!;
        return new Streaming(p.StandardOutput.BaseStream, () => { p.Kill(true); p.Dispose(); });
    }

    // Fixed arguments only (the same words as Windows' command line, split on spaces).
    static ProcessStartInfo Helper(string args, bool redirectError)
    {
        var exe = Environment.ProcessPath!;
        ProcessStartInfo psi;
        if (!Environment.IsPrivilegedProcess) psi = new ProcessStartInfo(exe); // console/debug run: we already are the user
        else
        {
            var s = Active() ?? throw new NoUserException();
            psi = new ProcessStartInfo("setpriv");
            foreach (var a in new[] { $"--reuid={s.Uid}", $"--regid={Gid(s.Uid)}", "--init-groups", "--", exe }) psi.ArgumentList.Add(a);
            psi.Environment.Clear();
            foreach (var (k, v) in s.Env) psi.Environment[k] = v;
            psi.WorkingDirectory = s.Env.GetValueOrDefault("HOME", "/");
        }
        foreach (var a in args.Split(' ', StringSplitOptions.RemoveEmptyEntries)) psi.ArgumentList.Add(a);
        psi.UseShellExecute = false;
        psi.RedirectStandardOutput = true;
        psi.RedirectStandardError = redirectError;
        return psi;
    }

    static int Gid(int uid)
    {
        foreach (var line in File.ReadLines("/etc/passwd"))
        {
            var f = line.Split(':');
            if (f.Length > 3 && f[2] == uid.ToString()) return int.Parse(f[3]);
        }
        return uid;
    }

    static readonly string[] Keep = ["DISPLAY", "XAUTHORITY", "WAYLAND_DISPLAY", "DBUS_SESSION_BUS_ADDRESS", "XDG_RUNTIME_DIR",
        "XDG_CURRENT_DESKTOP", "XDG_SESSION_TYPE", "XDG_DATA_DIRS", "HOME", "USER", "LOGNAME", "LANG", "LANGUAGE"];
    static readonly string[] Shells = ["gnome-shell", "cinnamon", "plasmashell", "xfce4-session", "mate-session", "budgie-panel", "lxsession", "gnome-session-b"];
    static (int Uid, DateTime At, Dictionary<string, string> Env) cache;

    /// <summary>The variables a desktop app of this user runs with, copied from their desktop shell's process (root can read it).</summary>
    static Dictionary<string, string> DesktopEnv(int uid)
    {
        if (cache.Uid == uid && DateTime.UtcNow - cache.At < TimeSpan.FromMinutes(1) && cache.Env.Count > 0) return cache.Env;
        Dictionary<string, string>? best = null;
        foreach (var dir in Directory.EnumerateDirectories("/proc"))
        {
            if (!int.TryParse(Path.GetFileName(dir), out var pid) || Sys.Uid(pid) != uid) continue;
            Dictionary<string, string> env;
            try
            {
                env = File.ReadAllText($"{dir}/environ").Split('\0').Select(kv => kv.Split('=', 2)).Where(kv => kv.Length == 2 && Keep.Contains(kv[0]))
                    .GroupBy(kv => kv[0]).ToDictionary(g => g.Key, g => g.First()[1]);
            }
            catch { continue; }
            if (!env.ContainsKey("DISPLAY") && !env.ContainsKey("WAYLAND_DISPLAY")) continue;
            best = env;
            string comm = "";
            try { comm = File.ReadAllText($"{dir}/comm").Trim(); } catch { /* exited */ }
            if (Shells.Contains(comm)) break; // the desktop itself: the most complete set
        }
        best ??= new() { ["XDG_RUNTIME_DIR"] = $"/run/user/{uid}", ["DBUS_SESSION_BUS_ADDRESS"] = $"unix:path=/run/user/{uid}/bus" };
        best["PATH"] = Sys.DefaultPath;
        cache = (uid, DateTime.UtcNow, best);
        return best;
    }
}
