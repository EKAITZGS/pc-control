using PCControl.Agent.Linux;

namespace PCControl.Agent;

/// <summary>
/// Linux side of Guard. Root can always stop anything; as on Windows the goal is no quick way to do it, pieces that
/// restore each other, and a Gap report for any time it was off. While linked: systemd refuses `systemctl stop`
/// (RefuseManualStop), restarts it if killed (Restart=always), the unit and program are immutable (chattr +i, so no
/// edit, delete or `systemctl mask`), and a timer re-enables and starts it every minute.
/// </summary>
public static class Guard
{
    public const string ServiceName = "pccontrol-agent";
    public const string WatchdogTask = "pccontrol-watchdog";
    public const string UnitPath = "/etc/systemd/system/" + ServiceName + ".service";
    const string WatchdogService = "/etc/systemd/system/" + WatchdogTask + ".service", WatchdogTimer = "/etc/systemd/system/" + WatchdogTask + ".timer";

    /// <summary>The service unit. `locked` = linked: a manual stop is refused and even a clean exit restarts it
    /// (unlocked, the clean exit after an unlink stays stopped).</summary>
    public static string Unit(bool locked) => $"""
        [Unit]
        Description=PC CONTROL Agent
        After=network-online.target
        Wants=network-online.target
        StartLimitIntervalSec=0
        {(locked ? "RefuseManualStop=yes" : "")}

        [Service]
        ExecStart={Service.InstalledExe}
        Restart={(locked ? "always" : "on-failure")}
        RestartSec=5

        [Install]
        WantedBy=multi-user.target

        """;

    /// <summary>Run by the linked service (root) at start and whenever a piece is missing.</summary>
    public static void Protect()
    {
        Write(UnitPath, Unit(locked: true));
        Write(WatchdogService, $"""
            [Unit]
            Description=PC CONTROL watchdog

            [Service]
            Type=oneshot
            ExecStart=/bin/sh -c 'systemctl enable {ServiceName}.service; systemctl start {ServiceName}.service'

            """);
        Write(WatchdogTimer, """
            [Unit]
            Description=PC CONTROL watchdog every minute

            [Timer]
            OnBootSec=1min
            OnUnitActiveSec=1min

            [Install]
            WantedBy=timers.target

            """);
        Sys.Run("systemctl", "daemon-reload");
        Sys.Run("systemctl", "enable", $"{ServiceName}.service");
        Sys.Run("systemctl", "enable", "--now", $"{WatchdogTask}.timer");
        Immutable(true);
    }

    /// <summary>Cheap file check (no process spawned): the units are in place and both are enabled.</summary>
    public static bool Intact() =>
        File.Exists(WatchdogTimer) && File.Exists(UnitPath) && File.ReadAllText(UnitPath).Contains("RefuseManualStop=yes")
        && File.Exists($"/etc/systemd/system/multi-user.target.wants/{ServiceName}.service")
        && File.Exists($"/etc/systemd/system/timers.target.wants/{WatchdogTask}.timer");

    /// <summary>Unlinked from the app, or our own installer: administrators may stop, update or uninstall it again.</summary>
    public static void Release()
    {
        Immutable(false);
        Sys.Run("systemctl", "disable", "--now", $"{WatchdogTask}.timer");
        foreach (var f in new[] { WatchdogTimer, WatchdogService }) File.Delete(f);
        if (File.Exists(UnitPath)) File.WriteAllText(UnitPath, Unit(locked: false));
        Sys.Run("systemctl", "daemon-reload");
        Sys.Run("systemctl", "disable", $"{ServiceName}.service"); // like Windows' start= demand: pairing again enables it
    }

    /// <summary>No-op on Linux: Windows heals an outbound firewall block here each minute; the Linux side relies on the
    /// immutable units, systemd's restart, and the Gap alert. Add nftables/iptables healing here if it is ever needed.</summary>
    public static void Firewall() { }

    /// <summary>Started by systemd (our service or the updater's systemd-run), not by a person at a terminal.</summary>
    public static bool IsSystem => Environment.IsPrivilegedProcess && Environment.GetEnvironmentVariable("INVOCATION_ID") is not null;

    /// <summary>chattr ±i on the unit and the program; best effort (not every filesystem has it).</summary>
    public static void Immutable(bool on)
    {
        foreach (var f in new[] { UnitPath, Service.InstalledExe })
            if (File.Exists(f)) Sys.Run("chattr", on ? "+i" : "-i", f);
    }

    static void Write(string path, string text)
    {
        if (File.Exists(path) && File.ReadAllText(path) == text) return;
        if (path == UnitPath) Sys.Run("chattr", "-i", path);
        File.WriteAllText(path, text);
    }
}
