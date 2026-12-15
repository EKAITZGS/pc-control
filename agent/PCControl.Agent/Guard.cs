using System.Diagnostics;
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

    static string InstallDir => Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "PCControl");

    /// <summary>Every minute as SYSTEM: re-enables the service if someone disabled it, and starts it if it is stopped.</summary>
    public static void Watchdog() =>
        Run("schtasks.exe", $"/create /tn \"{WatchdogTask}\" /ru SYSTEM /rl HIGHEST /sc minute /mo 1 /tr \"cmd.exe /c sc.exe config {ServiceName} start= delayed-auto & sc.exe start {ServiceName}\" /f");

    /// <summary>Run by the linked service (SYSTEM) at start and whenever a piece is missing.</summary>
    public static void Protect()
    {
        Watchdog();
        Run("sc.exe", $"config {ServiceName} start= delayed-auto");
        // Killed in Task Manager → SCM relaunches it fast (abrupt exit counts as a failure). Short, flat delays so it comes
        // right back even on repeated kills; a 60 s reset window keeps a genuinely broken exe from hammering restarts all day.
        Run("sc.exe", $"failure {ServiceName} reset= 60 actions= restart/1000/restart/1000/restart/2000");
        Run("sc.exe", $"sdset {ServiceName} {ServiceSddl}");
        LockFiles();
        Firewall();
    }

    static string ExePath => Path.Combine(InstallDir, "PCControl.Agent.exe");

    /// <summary>Keep the agent able to reach the server. An administrator's quickest way to cut it off is an outbound
    /// Block rule (what muted one PC); so wipe every firewall rule for our exe and leave a single Allow. Called at start,
    /// whenever a piece is missing, and once a minute from the guard loop. A determined admin has other routes (hosts,
    /// DNS, taking ownership); this closes the easy one.</summary>
    public static void Firewall()
    {
        Run("netsh.exe", $"advfirewall firewall delete rule name=all dir=out program=\"{ExePath}\"");
        Run("netsh.exe", $"advfirewall firewall add rule name=\"PC CONTROL Agent\" dir=out program=\"{ExePath}\" action=allow enable=yes profile=any");
    }

    /// <summary>Lock the program folder so only SYSTEM may change it: an administrator can no longer rename or delete the
    /// exe, the easy way to break the service (and what left one PC on an orphaned service). Taking ownership still works;
    /// see the class note on determined admins. Our own updater runs as SYSTEM, so it keeps full control.</summary>
    static void LockFiles()
    {
        // Drop inherited rights, then grant: SYSTEM (S-1-5-18) full; Administrators (S-1-5-32-544) and
        // Authenticated Users (S-1-5-11) read+execute only. (OI)(CI) so new files under it inherit the same.
        Run("icacls.exe", $"\"{InstallDir}\" /inheritance:r " +
            "/grant:r *S-1-5-18:(OI)(CI)F /grant:r *S-1-5-32-544:(OI)(CI)RX /grant:r *S-1-5-11:(OI)(CI)RX");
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
        Run("icacls.exe", $"\"{InstallDir}\" /reset /T /C"); // back to inherited rights so an administrator can uninstall it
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
