using System.Globalization;
using System.Reflection;
using System.Text.Json.Nodes;
using PCControl.Agent.Linux;

namespace PCControl.Agent;

/// <summary>Linux side of Machine: readings from /proc and /sys, power through systemd. Unknown values are null, never invented.</summary>
public static class Machine
{
    public static string AgentVersion => Assembly.GetExecutingAssembly().GetName().Version?.ToString(3) ?? "0.0.0";

    public static string OsName()
    {
        try { return Sys.KeyValues(File.ReadAllText("/etc/os-release")).GetValueOrDefault("PRETTY_NAME") ?? "Linux"; }
        catch { return "Linux"; }
    }

    public static JsonObject SystemInfo()
    {
        string? cpu = null;
        try { cpu = File.ReadLines("/proc/cpuinfo").FirstOrDefault(l => l.StartsWith("model name"))?.Split(':', 2)[1].Trim(); } catch { /* unreadable */ }
        return new JsonObject
        {
            ["hostname"] = Environment.MachineName,
            ["os"] = OsName(),
            ["cpu_model"] = cpu,
            ["cpu_cores"] = Environment.ProcessorCount,
            ["agent_version"] = AgentVersion,
            ["sleep_supported"] = SleepSupported(),
        };
    }

    static bool SleepSupported()
    {
        try { return File.ReadAllText("/sys/power/state").Split(' ', '\n').Contains("mem"); } catch { return false; }
    }

    // Real disks only: no snaps (squashfs), tmpfs, /boot/efi or the same btrfs volume mounted twice.
    static readonly HashSet<string> DiskFormats = ["ext2", "ext3", "ext4", "xfs", "btrfs", "f2fs", "zfs", "ntfs", "ntfs3", "fuseblk", "exfat", "bcachefs", "jfs", "reiserfs"];

    public static Task<JsonObject> MetricsAsync() => Task.Run(async () =>
    {
        var mem = MemInfo();
        var disks = new JsonArray();
        var seen = new HashSet<(long, long)>();
        foreach (var d in DriveInfo.GetDrives())
        {
            try
            {
                if (!d.IsReady || !DiskFormats.Contains(d.DriveFormat) || d.Name.StartsWith("/boot") || d.Name.StartsWith("/snap") || d.TotalSize == 0) continue;
                if (!seen.Add((d.TotalSize, d.AvailableFreeSpace))) continue;
                disks.Add(new JsonObject { ["name"] = d.Name, ["total_bytes"] = d.TotalSize, ["free_bytes"] = d.AvailableFreeSpace });
            }
            catch { /* unmounted meanwhile */ }
        }
        var temps = Sensors.Read();
        double? uptime = null;
        try { uptime = double.Parse(File.ReadAllText("/proc/uptime").Split(' ')[0], CultureInfo.InvariantCulture); } catch { /* unreadable */ }
        return new JsonObject
        {
            ["cpu_percent"] = await CpuPercentAsync(),
            ["ram_used_bytes"] = mem is { } m ? m.Total - m.Available : null,
            ["ram_total_bytes"] = mem?.Total,
            ["temperature_c"] = temps.Cpu,
            ["gpu_temperature_c"] = temps.Gpu,
            ["uptime_seconds"] = uptime is { } u ? (long)u : null,
            ["disks"] = disks,
        };
    });

    static (long Total, long Available)? MemInfo()
    {
        try
        {
            long kb(string key) => long.Parse(File.ReadLines("/proc/meminfo").First(l => l.StartsWith(key + ":")).Split(' ', StringSplitOptions.RemoveEmptyEntries)[1]) * 1024;
            return (kb("MemTotal"), kb("MemAvailable"));
        }
        catch { return null; }
    }

    static (long Idle, long Total)? lastCpu;
    static long lastCpuAt;

    /// <summary>Average CPU use since the previous reading, like Windows: the first call measures 500 ms.</summary>
    static async Task<double?> CpuPercentAsync()
    {
        var prev = Environment.TickCount64 - lastCpuAt > 90_000 ? null : lastCpu;
        if (prev is null)
        {
            prev = CpuTimes();
            if (prev is null) return null;
            await Task.Delay(500);
        }
        if (CpuTimes() is not { } now) return null;
        lastCpu = now;
        lastCpuAt = Environment.TickCount64;
        double idle = now.Idle - prev.Value.Idle, total = now.Total - prev.Value.Total;
        return total <= 0 ? null : Math.Round(Math.Clamp((total - idle) / total * 100, 0, 100), 1);
    }

    /// <summary>First line of /proc/stat: user nice system idle iowait irq softirq steal …; idle includes iowait.</summary>
    public static (long Idle, long Total)? ParseStat(string line)
    {
        var f = line.Split(' ', StringSplitOptions.RemoveEmptyEntries);
        if (f.Length < 5 || f[0] != "cpu") return null;
        var v = f.Skip(1).Take(8).Select(long.Parse).ToArray();
        return (v[3] + (v.Length > 4 ? v[4] : 0), v.Sum());
    }

    static (long Idle, long Total)? CpuTimes()
    {
        try { return ParseStat(File.ReadLines("/proc/stat").First()); } catch { return null; }
    }

    // ---------- power: systemd, not forced (block inhibitors still apply) ----------
    public static void Shutdown() => Power("poweroff");
    public static void Restart() => Power("reboot");

    public static void Sleep()
    {
        if (!SleepSupported()) throw new InvalidOperationException("SLEEP_NOT_SUPPORTED");
        Power("suspend");
    }

    static void Power(string verb)
    {
        var (code, _) = Sys.Run("systemctl", verb);
        if (code != 0) throw new InvalidOperationException($"SYSTEMCTL_{verb.ToUpperInvariant()}_{code}");
    }
}
