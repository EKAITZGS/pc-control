using System.Diagnostics;
using System.Runtime.InteropServices;
using Microsoft.Win32;

namespace PCControl.Agent;

/// <summary>
/// Keeps the service hard to switch off while this PC is linked. Nothing stops a determined administrator on their own PC,
/// so the goal is: no two-command way to do it, the pieces restore each other, and any gap is reported (see Gap).
/// </summary>
public static class Guard
{
    public const string ServiceName = "PCControlAgent";
    public const string WatchdogTask = "PCControl Watchdog";
    // Linked: SYSTEM controls it; Administrators may only see and start it. No stop, no config, no WRITE_DAC
    // (so `sc sdset` cannot hand the rights back). Only SYSTEM (our updater, or the agent once unlinked) widens it.
    public const string ServiceSddl = "D:(A;;CCLCSWLOCRRC;;;AU)(A;;CCDCLCSWRPWPDTLOCRSDRCWDWO;;;SY)(A;;CCLCSWRPLOCRRC;;;BA)";
    // Not linked (fresh install, or unlinked from the app): administrators may update or uninstall it.
    public const string AdminSddl = "D:(A;;CCLCSWLOCRRC;;;AU)(A;;CCDCLCSWRPWPDTLOCRSDRCWDWO;;;SY)(A;;CCDCLCSWRPWPDTLOCRSDRCWDWO;;;BA)";

    /// <summary>Every minute as SYSTEM: re-enables the service if someone disabled it, and starts it if it is stopped.</summary>
    public static void Watchdog() =>
        Run("schtasks.exe", $"/create /tn \"{WatchdogTask}\" /ru SYSTEM /rl HIGHEST /sc minute /mo 1 /tr \"cmd.exe /c sc.exe config {ServiceName} start= delayed-auto & sc.exe start {ServiceName}\" /f");

    /// <summary>Run by the linked service (SYSTEM) at start and whenever a piece is missing.</summary>
    public static void Protect()
    {
        Watchdog();
        Run("sc.exe", $"config {ServiceName} start= delayed-auto");
        Run("sc.exe", $"failure {ServiceName} reset= 86400 actions= restart/5000/restart/30000/restart/60000");
        Run("sc.exe", $"sdset {ServiceName} {ServiceSddl}");
    }

    /// <summary>Cheap registry check (no process spawned): the watchdog task exists and the service is still automatic.</summary>
    public static bool Intact()
    {
        using var task = Registry.LocalMachine.OpenSubKey($@"SOFTWARE\Microsoft\Windows NT\CurrentVersion\Schedule\TaskCache\Tree\{WatchdogTask}");
        using var svc = Registry.LocalMachine.OpenSubKey($@"SYSTEM\CurrentControlSet\Services\{ServiceName}");
        return task is not null && svc?.GetValue("Start") is 2;
    }

    /// <summary>Unlinked from the app: hand control back to administrators so they can uninstall or pair it again.</summary>
    public static void Release()
    {
        Run("schtasks.exe", $"/delete /tn \"{WatchdogTask}\" /f");
        Run("sc.exe", $"sdset {ServiceName} {AdminSddl}");
        Run("sc.exe", $"config {ServiceName} start= demand");
    }

    public static bool IsSystem => System.Security.Principal.WindowsIdentity.GetCurrent().IsSystem;

    static void Run(string tool, string args)
    {
        try
        {
            using var p = Process.Start(new ProcessStartInfo(Path.Combine(Environment.SystemDirectory, tool), args)
                { UseShellExecute = false, RedirectStandardOutput = true, RedirectStandardError = true, CreateNoWindow = true })!;
            p.StandardOutput.ReadToEnd();
            p.WaitForExit(10_000);
        }
        catch { /* best effort: the next check tries again */ }
    }
}

/// <summary>
/// Time the PC was awake while this agent was not connected (killed, disabled, network blocked), told to the server on reconnect.
/// Two clocks, no wall time (changing the clock must not hide a gap): TickCount64 counts since boot including sleep,
/// the unbiased interrupt time excludes sleep and hibernation, so sleep and fast-startup shutdowns never count as a gap.
/// </summary>
public static class Gap
{
    public readonly record struct Mark(long Tick, long Awake);

    [DllImport("kernel32.dll")] static extern bool QueryUnbiasedInterruptTime(out ulong time);

    public static Mark Now()
    {
        QueryUnbiasedInterruptTime(out var t);
        return new(Environment.TickCount64 / 1000, (long)(t / 10_000_000));
    }

    static string Connected => Path.Combine(Identity.Dir, "connected");
    static string Alive => Path.Combine(Identity.Dir, "alive");

    /// <summary>
    /// Minutes awake since the last connected moment; down = this process was not running for part of it
    /// (it started over 2 min after the last sign of life). Null: nothing to report.
    /// </summary>
    public static (int Minutes, bool Down)? Between(Mark? last, Mark? alive, Mark now, long startedAwake)
    {
        if (last is not { } l || now.Tick < l.Tick || now.Awake < l.Awake) return null; // rebooted since: a shutdown is not a gap
        var secs = now.Awake - l.Awake;
        var lastLife = alive is { } a && a.Tick >= l.Tick && a.Tick <= now.Tick && a.Awake <= now.Awake ? Math.Max(a.Awake, l.Awake) : l.Awake;
        var down = startedAwake - lastLife > 120;
        // A stopped agent counts after 3 min; a running one cut off from the network after 10 (Wi-Fi blips are common).
        return secs >= (down ? 180 : 600) ? ((int)(secs / 60), down) : null;
    }

    /// <param name="startedAwake">Now().Awake when this process started.</param>
    public static (int Minutes, bool Down)? Check(long startedAwake) => Between(Read(Connected), Read(Alive), Now(), startedAwake);

    /// <summary>Called while connected (at most every 30 s).</summary>
    public static void Save() => Write(Connected);

    /// <summary>Called every minute while the process runs, connected or not.</summary>
    public static void StillAlive() => Write(Alive);

    static Mark? Read(string path)
    {
        try { var p = File.ReadAllText(path).Split(' '); return new(long.Parse(p[0]), long.Parse(p[1])); } catch { return null; }
    }

    static void Write(string path)
    {
        var n = Now();
        try { File.WriteAllText(path, $"{n.Tick} {n.Awake}"); } catch { /* next time */ }
    }

    /// <summary>`PCControl.Agent.exe selftest`: the gap rules, without a PC to tamper with.</summary>
    public static void SelfTest()
    {
        static void Is(bool ok, string what) { if (!ok) throw new Exception($"Gap self-test failed: {what}"); }
        var last = new Mark(1000, 900);
        Is(Between(null, null, new(2000, 1900), 0) is null, "no record: nothing");
        Is(Between(last, null, new(200, 150), 100) is null, "rebooted: nothing");
        Is(Between(last, null, new(9000, 1000), 0) is null, "slept 2 h, awake 100 s: nothing");
        Is(Between(last, null, new(1400, 1300), 1200) == (6, true), "killed for 6 min with the PC on");
        Is(Between(last, new(1100, 1000), new(1400, 1300), 1200) == (6, true), "killed 1 min after losing the link");
        Is(Between(last, null, new(1400, 1300), 0) is null, "running, offline 6 min: under 10");
        Is(Between(last, null, new(1800, 1700), 0) == (13, false), "running, offline 13 min");
        Is(Between(last, new(1750, 1650), new(1800, 1700), 1690) == (13, false), "restarted itself while offline: not down");
        Console.WriteLine("Gap self-test OK");
    }
}
