using System.ComponentModel;
using System.Diagnostics;
using Microsoft.Extensions.Hosting.WindowsServices;
using static PCControl.Agent.Guard;

namespace PCControl.Agent;

/// <summary>Windows: the agent as a service in Program Files (Linux/Service.cs is the systemd side).</summary>
public static class Service
{
    static string InstallDir => Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "PCControl");
    static string InstalledExe => Path.Combine(InstallDir, "PCControl.Agent.exe");

    public static bool IsService => WindowsServiceHelpers.IsWindowsService();
    public const string Usage = "PCControl.Agent.exe";

    /// <summary>Not elevated: start this exe again as administrator (UAC prompt). Returns an error to show, or null when relaunched.</summary>
    public static string? Elevate(string api)
    {
        try
        {
            // No requireAdministrator manifest: the "apps"/"close" helpers must run as the normal user.
            Process.Start(new ProcessStartInfo(Environment.ProcessPath!, $"setup --api \"{api}\"") { UseShellExecute = true, Verb = "runas" });
            return null;
        }
        catch (Win32Exception ex) { return $"Hacen falta permisos de administrador para instalar ({ex.Message}). Vuelve a abrirlo y pulsa «Sí»."; }
    }

    /// <returns>true when the service already existed (update in place: identity in ProgramData is kept).</returns>
    public static bool Install()
    {
        // Service runs from Program Files (admin-only writable), not from wherever the download landed.
        var exe = InstalledExe;
        Directory.CreateDirectory(InstallDir);
        bool upgrading = Sc($"query {ServiceName}", ignoreErrors: true, quiet: true) == 0;
        if (upgrading) StopService();
        var binPath = $"binPath= \"\\\"{exe}\\\"\""; // stored with quotes: an unquoted "Program Files" path can be hijacked
        try
        {
            if (!string.Equals(Environment.ProcessPath, exe, StringComparison.OrdinalIgnoreCase)) CopyWithRetry(Environment.ProcessPath!, exe);
        }
        finally
        {
            // Even when the copy failed, start the service again (the old exe): nothing else would, the watchdog task is gone.
            if (upgrading)
            {
                Sc($"config {ServiceName} {binPath}", ignoreErrors: true, quiet: true);
                Sc($"start {ServiceName}", ignoreErrors: true, quiet: true); // a linked service protects itself again (Guard.Protect)
            }
        }
        if (upgrading) return true;
        Sc($"create {ServiceName} {binPath} start= delayed-auto DisplayName= \"PC CONTROL Agent\"", quiet: true);
        Sc($"description {ServiceName} \"Remote power control and monitoring for PC CONTROL.\"", quiet: true);
        Sc($"failure {ServiceName} reset= 86400 actions= restart/5000/restart/30000/restart/60000", quiet: true);
        if (Identity.LoadConfig() is not null) Sc($"start {ServiceName}", quiet: true);
        return false;
    }

    public static void Uninstall()
    {
        Sc($"/delete /tn \"{WatchdogTask}\" /f", ignoreErrors: true, tool: "schtasks.exe");
        Sc($"sdset {ServiceName} {AdminSddl}", ignoreErrors: true);
        Sc($"stop {ServiceName}", ignoreErrors: true);
        Sc($"delete {ServiceName}", ignoreErrors: true);
        Identity.Delete(); // removes the private key and config
        Thread.Sleep(2000); // let the service process exit before deleting its exe
        try { if (Directory.Exists(InstallDir)) Directory.Delete(InstallDir, recursive: true); }
        catch (Exception ex) { Console.Error.WriteLine($"Could not remove {InstallDir}: {ex.Message}"); }
    }

    public static void Status() => Sc($"query {ServiceName}", ignoreErrors: true);

    /// <summary>After setup. Returns an error to show, or null when it is running.</summary>
    public static string? Start()
    {
        var started = Sc($"start {ServiceName}", ignoreErrors: true, quiet: true);
        return started is 0 or 1056 ? null : $"El servicio no ha arrancado (error {started}). Reinicia el PC."; // 1056 = already running
    }

    // The downloaded copy in Downloads shows up in Windows search as an app; the service runs from Program Files.
    // A running exe can't delete itself, so a hidden PowerShell waits for this window to close (Enter or X) and removes it.
    public static void DeleteDownloadOnExit()
    {
        var self = Environment.ProcessPath!;
        if (string.Equals(self, InstalledExe, StringComparison.OrdinalIgnoreCase)) return;
        var cmd = $"Wait-Process -Id {Environment.ProcessId} -ErrorAction SilentlyContinue; Remove-Item -LiteralPath '{self.Replace("'", "''")}' -Force";
        try
        {
            Process.Start(new ProcessStartInfo("powershell.exe", $"-NoProfile -NonInteractive -WindowStyle Hidden -Command \"{cmd}\"")
                { UseShellExecute = false, CreateNoWindow = true })?.Dispose();
        }
        catch { /* only tidiness: the agent is installed either way */ }
    }

    /// <summary>The updater's installer: a separate process, so it outlives the service it stops.</summary>
    public static void RunInstaller(string exe) =>
        Process.Start(new ProcessStartInfo(exe, "install") { UseShellExecute = false, CreateNoWindow = true });

    static void StopService()
    {
        // Only SYSTEM (the updater) or an unlinked install gets this far. The watchdog task stays: if this installer dies,
        // it starts the service again within a minute. Should it start the old exe mid-copy, the copy fails and the next check retries.
        Sc($"sdset {ServiceName} {AdminSddl}", ignoreErrors: true, quiet: true);
        Sc($"stop {ServiceName}", ignoreErrors: true, quiet: true);
        for (int i = 0; i < 40; i++) // wait up to 20 s for the process to release the exe
        {
            var psi = new ProcessStartInfo(Path.Combine(Environment.SystemDirectory, "sc.exe"), $"query {ServiceName}")
                { UseShellExecute = false, RedirectStandardOutput = true, CreateNoWindow = true };
            using var p = Process.Start(psi)!;
            var output = p.StandardOutput.ReadToEnd();
            p.WaitForExit();
            if (output.Contains("STOPPED") || output.Contains(": 1 ")) break; // state 1 = STOPPED in any UI language
            Thread.Sleep(500);
        }
        // A service stuck stopping, or a helper still open in the user's session (live screen…), keeps the exe locked: end them.
        foreach (var p in Process.GetProcessesByName("PCControl.Agent"))
            using (p)
                try
                {
                    if (p.Id != Environment.ProcessId && string.Equals(p.MainModule?.FileName, InstalledExe, StringComparison.OrdinalIgnoreCase))
                    { p.Kill(); p.WaitForExit(5000); }
                }
                catch { /* already gone */ }
    }

    static void CopyWithRetry(string from, string to)
    {
        // A running exe can't be overwritten but can be renamed: move it aside, so a process still exiting never blocks the update.
        foreach (var f in Directory.GetFiles(InstallDir, "*.old")) try { File.Delete(f); } catch { /* still running: next time */ }
        for (int i = 0; ; i++)
        {
            var aside = $"{to}.{Guid.NewGuid():N}.old";
            try
            {
                if (File.Exists(to)) File.Move(to, aside);
                try { File.Copy(from, to); return; }
                catch
                {
                    try { File.Delete(to); } catch { /* keep going: put the old one back if we can */ }
                    if (!File.Exists(to) && File.Exists(aside)) File.Move(aside, to); // never leave the service without an exe
                    throw;
                }
            }
            catch (Exception ex) when (ex is IOException or UnauthorizedAccessException && i < 20) { Thread.Sleep(500); }
            catch (Exception ex)
            {
                try { EventLog.WriteEntry("PCControl.Agent", $"Update copy failed: {ex.GetType().Name}: {ex.Message}", EventLogEntryType.Warning); } catch { }
                throw;
            }
        }
    }

    // A running service must reconnect with the new identity.
    public static void RestartIfInstalled()
    {
        if (Sc($"query {ServiceName}", ignoreErrors: true, quiet: true) != 0) return;
        StopService();
        Sc($"start {ServiceName}", ignoreErrors: true, quiet: true);
    }

    static int Sc(string arguments, bool ignoreErrors = false, bool quiet = false, string tool = "sc.exe")
    {
        var psi = new ProcessStartInfo(Path.Combine(Environment.SystemDirectory, tool), arguments)
            { UseShellExecute = false, RedirectStandardOutput = quiet, CreateNoWindow = true };
        using var p = Process.Start(psi)!;
        if (quiet) p.StandardOutput.ReadToEnd();
        p.WaitForExit();
        if (p.ExitCode != 0 && !ignoreErrors) throw new InvalidOperationException($"{tool} {arguments} failed ({p.ExitCode})");
        return p.ExitCode;
    }
}
