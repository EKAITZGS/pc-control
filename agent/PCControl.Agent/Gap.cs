using System.Runtime.InteropServices;

namespace PCControl.Agent;

/// <summary>
/// Time the PC was awake while this agent was not connected (killed, disabled, network blocked), told to the server on reconnect.
/// Two clocks, no wall time (changing the clock must not hide a gap): one counts since boot including sleep, the other
/// excludes sleep and hibernation, so sleep and fast-startup shutdowns never count as a gap.
/// </summary>
public static class Gap
{
    public readonly record struct Mark(long Tick, long Awake);

#if WINDOWS
    [DllImport("kernel32.dll")] static extern bool QueryUnbiasedInterruptTime(out ulong time);

    public static Mark Now()
    {
        QueryUnbiasedInterruptTime(out var t);
        return new(Environment.TickCount64 / 1000, (long)(t / 10_000_000));
    }
#else
    // Linux: CLOCK_BOOTTIME counts suspend, CLOCK_MONOTONIC does not.
    [StructLayout(LayoutKind.Sequential)] struct Timespec { public long Sec, Nsec; }
    [DllImport("libc")] static extern int clock_gettime(int clock, out Timespec t);

    public static Mark Now()
    {
        clock_gettime(7 /*CLOCK_BOOTTIME*/, out var boot);
        clock_gettime(1 /*CLOCK_MONOTONIC*/, out var mono);
        return new(boot.Sec, mono.Sec);
    }
#endif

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
        var n = Now();
        Is(n.Tick >= n.Awake && n.Awake > 0, "clocks: time since boot includes the awake time");
        Console.WriteLine("Gap self-test OK");
    }
}
