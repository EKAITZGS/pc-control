using System.Diagnostics;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text.Json.Nodes;
using Microsoft.Win32;

namespace PCControl.Agent;

/// <summary>Real hardware readings and the whitelisted power operations. Unknown values are null, never invented.</summary>
public static partial class Machine
{
    public static string AgentVersion => Assembly.GetExecutingAssembly().GetName().Version?.ToString(3) ?? "0.0.0";

    public static string OsName()
    {
        using var k = Registry.LocalMachine.OpenSubKey(@"SOFTWARE\Microsoft\Windows NT\CurrentVersion");
        var build = Environment.OSVersion.Version.Build;
        var product = build >= 22000 ? "Windows 11" : "Windows 10"; // ProductName in the registry still says "Windows 10" on 11
        var edition = (k?.GetValue("EditionID") as string) ?? "";
        var display = (k?.GetValue("DisplayVersion") as string) ?? "";
        return $"{product} {edition} {display} (build {build})".Replace("  ", " ").Trim();
    }

    public static JsonObject SystemInfo()
    {
        using var cpu = Registry.LocalMachine.OpenSubKey(@"HARDWARE\DESCRIPTION\System\CentralProcessor\0");
        return new JsonObject
        {
            ["hostname"] = Environment.MachineName,
            ["os"] = OsName(),
            ["cpu_model"] = (cpu?.GetValue("ProcessorNameString") as string)?.Trim(),
            ["cpu_cores"] = Environment.ProcessorCount,
            ["agent_version"] = AgentVersion,
            ["sleep_supported"] = IsPwrSuspendAllowed(),
        };
    }

    public static async Task<JsonObject> MetricsAsync()
    {
        var mem = new MEMORYSTATUSEX { dwLength = (uint)Marshal.SizeOf<MEMORYSTATUSEX>() };
        bool memOk = GlobalMemoryStatusEx(ref mem);
        var disks = new JsonArray();
        foreach (var d in DriveInfo.GetDrives().Where(d => d.DriveType == DriveType.Fixed && d.IsReady))
            disks.Add(new JsonObject { ["name"] = d.Name, ["total_bytes"] = d.TotalSize, ["free_bytes"] = d.AvailableFreeSpace });
        var temps = Sensors.Read();
        return new JsonObject
        {
            ["cpu_percent"] = await CpuPercentAsync(),
            ["ram_used_bytes"] = memOk ? (long)(mem.ullTotalPhys - mem.ullAvailPhys) : null,
            ["ram_total_bytes"] = memOk ? (long)mem.ullTotalPhys : null,
            ["temperature_c"] = temps.Cpu,
            ["gpu_temperature_c"] = temps.Gpu,
            ["uptime_seconds"] = Environment.TickCount64 / 1000,
            ["disks"] = disks,
        };
    }

    static (long idle, long kernel, long user)? lastCpu;
    static long lastCpuAt;

    /// <summary>Average CPU use since the previous reading (≈ the whole minute between samples), so load spikes
    /// between samples are not missed. The first call measures 500 ms.</summary>
    static async Task<double?> CpuPercentAsync()
    {
        var prev = Environment.TickCount64 - lastCpuAt > 90_000 ? null : lastCpu; // after a quiet spell, measure now
        if (prev is null)
        {
            if (!GetSystemTimes(out var a, out var b, out var c)) return null;
            prev = (a, b, c);
            await Task.Delay(500);
        }
        var (i1, k1, u1) = prev.Value;
        if (!GetSystemTimes(out var i2, out var k2, out var u2)) return null;
        lastCpu = (i2, k2, u2);
        lastCpuAt = Environment.TickCount64;
        double idle = i2 - i1, total = (k2 - k1) + (u2 - u1); // kernel time includes idle time
        return total <= 0 ? null : Math.Round(Math.Clamp((total - idle) / total * 100, 0, 100), 1);
    }

    // ---------- power (normal, non-forced: apps can still veto, no data loss forced) ----------
    public static void Shutdown() => RunShutdownExe("/s /t 0 /d p:0:0");
    public static void Restart() => RunShutdownExe("/r /t 0 /d p:0:0");

    public static void Sleep()
    {
        if (!IsPwrSuspendAllowed()) throw new InvalidOperationException("SLEEP_NOT_SUPPORTED");
        if (!SetSuspendState(false, false, false)) throw new InvalidOperationException($"SLEEP_FAILED ({Marshal.GetLastWin32Error()})");
    }

    // Fixed arguments only. `/t 0` on purpose: any /t > 0 makes shutdown.exe imply /f (forced close).
    static void RunShutdownExe(string args)
    {
        var exe = Path.Combine(Environment.SystemDirectory, "shutdown.exe");
        using var p = Process.Start(new ProcessStartInfo(exe, args) { UseShellExecute = false, CreateNoWindow = true })
            ?? throw new InvalidOperationException("SHUTDOWN_START_FAILED");
        p.WaitForExit(10_000);
        if (p.ExitCode != 0) throw new InvalidOperationException($"SHUTDOWN_EXIT_{p.ExitCode}");
    }

    [StructLayout(LayoutKind.Sequential)]
    struct MEMORYSTATUSEX
    {
        public uint dwLength, dwMemoryLoad;
        public ulong ullTotalPhys, ullAvailPhys, ullTotalPageFile, ullAvailPageFile, ullTotalVirtual, ullAvailVirtual, ullAvailExtendedVirtual;
    }

    [LibraryImport("kernel32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static partial bool GlobalMemoryStatusEx(ref MEMORYSTATUSEX m);

    [LibraryImport("kernel32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static partial bool GetSystemTimes(out long idle, out long kernel, out long user);

    [LibraryImport("powrprof.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static partial bool SetSuspendState([MarshalAs(UnmanagedType.Bool)] bool hibernate,
        [MarshalAs(UnmanagedType.Bool)] bool force, [MarshalAs(UnmanagedType.Bool)] bool disableWakeEvent);

    [LibraryImport("powrprof.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static partial bool IsPwrSuspendAllowed();
}
