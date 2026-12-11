using System.Diagnostics;
using PCControl.Agent.Linux;
using static PCControl.Agent.Guard;

namespace PCControl.Agent;

/// <summary>Linux: the agent as a systemd service in /opt/pccontrol (Service.cs is the Windows side).</summary>
public static class Service
{
    public const string InstallDir = "/opt/pccontrol";
    public const string InstalledExe = InstallDir + "/PCControl.Agent";
    public const string Usage = "sudo " + InstalledExe;

    /// <summary>systemd sets INVOCATION_ID for the processes of a unit; a terminal has none.</summary>
    public static bool IsService => Environment.GetEnvironmentVariable("INVOCATION_ID") is not null && Environment.ProcessPath == InstalledExe;

    /// <summary>No UAC prompt to raise from a terminal: say how to run it.</summary>
    public static string? Elevate(string api) => $"Hacen falta permisos de administrador. Ejecútalo así:\n  sudo \"{Environment.ProcessPath}\"";

    /// <returns>true when the service already existed (update in place: identity in /var/lib/pccontrol is kept).</returns>
    public static bool Install()
    {
        bool upgrading = File.Exists(UnitPath);
        if (upgrading) StopService();
        Directory.CreateDirectory(InstallDir);
        if (Environment.ProcessPath != InstalledExe)
        {
            Sys.Run("chattr", "-i", InstalledExe);
            File.Copy(Environment.ProcessPath!, InstalledExe + ".new", overwrite: true); // rename: the old file may still be running
            File.SetUnixFileMode(InstalledExe + ".new", (UnixFileMode)0b111_101_101); // 755
            File.Move(InstalledExe + ".new", InstalledExe, overwrite: true);
        }
        File.WriteAllText(UnitPath, Unit(locked: false)); // a linked service locks it again itself (Guard.Protect)
        Sys.Run("systemctl", "daemon-reload");
        Sys.Run("systemctl", "enable", $"{ServiceName}.service");
        Dependencies();
        if (Identity.LoadConfig() is not null) Sys.Run("systemctl", "start", $"{ServiceName}.service");
        return upgrading;
    }

    public static void Uninstall()
    {
        Release();
        Sys.Run("systemctl", "disable", "--now", $"{ServiceName}.service");
        File.Delete(UnitPath);
        Sys.Run("systemctl", "daemon-reload");
        Identity.Delete();
        Guard.Immutable(false);
        try { if (Directory.Exists(InstallDir)) Directory.Delete(InstallDir, recursive: true); }
        catch (Exception ex) { Console.Error.WriteLine($"Could not remove {InstallDir}: {ex.Message}"); }
    }

    public static void Status() => Console.WriteLine(Sys.Run("systemctl", "status", "--no-pager", $"{ServiceName}.service").Out);

    public static string? Start()
    {
        var (code, _) = Sys.Run("systemctl", "start", $"{ServiceName}.service");
        return code == 0 ? null : $"El servicio no ha arrancado (systemctl start: {code}). Mira: journalctl -u {ServiceName}";
    }

    /// <summary>The downloaded copy is not needed once installed (a running program can be deleted on Linux).</summary>
    public static void DeleteDownloadOnExit()
    {
        var self = Environment.ProcessPath!;
        if (self != InstalledExe) try { File.Delete(self); } catch { /* only tidiness */ }
    }

    /// <summary>The updater's installer, as its own transient unit: a child of the service would die when the service stops.</summary>
    public static void RunInstaller(string exe) =>
        Process.Start(new ProcessStartInfo("systemd-run", ["--quiet", "--collect", $"--unit=pccontrol-update-{DateTime.UtcNow:yyyyMMddHHmmss}", exe, "install"])
            { UseShellExecute = false })?.Dispose();

    public static void RestartIfInstalled()
    {
        if (!File.Exists(UnitPath)) return;
        StopService();
        Sys.Run("systemctl", "enable", $"{ServiceName}.service");
        Sys.Run("systemctl", "start", $"{ServiceName}.service");
    }

    // Only root from systemd (the updater) or an unlinked install gets this far; the watchdog would restart it mid-copy.
    static void StopService()
    {
        Immutable(false);
        Sys.Run("systemctl", "stop", $"{WatchdogTask}.timer");
        File.WriteAllText(UnitPath, Unit(locked: false));
        Sys.Run("systemctl", "daemon-reload");
        Sys.Run("systemctl", "stop", $"{ServiceName}.service");
    }

    /// <summary>
    /// What the screen features need: ffmpeg (screenshots and live video), and an X11 desktop. GNOME on Wayland lets no
    /// program see the screen without asking each time, so where the X11 session is installed, GDM is set to use it.
    /// Best effort: everything else works without them.
    /// </summary>
    static void Dependencies()
    {
        if (Sys.Which("ffmpeg") is null)
        {
            Console.WriteLine("Instalando ffmpeg (para ver la pantalla)…");
            foreach (var (tool, args) in new (string, string[])[] {
                ("apt-get", ["install", "-y", "ffmpeg"]), ("dnf", ["install", "-y", "ffmpeg"]), ("zypper", ["--non-interactive", "install", "ffmpeg"]), ("pacman", ["-S", "--noconfirm", "ffmpeg"]) })
                if (Sys.Which(tool) is { } t) { Sys.Run(t, args, 600_000); break; }
        }
        var conf = new[] { "/etc/gdm3/custom.conf", "/etc/gdm3/daemon.conf", "/etc/gdm/custom.conf" }.FirstOrDefault(File.Exists);
        var xorgSession = Directory.Exists("/usr/share/xsessions") && Directory.EnumerateFiles("/usr/share/xsessions", "*.desktop").Any();
        if (conf is null || !xorgSession) return;
        var text = File.ReadAllText(conf);
        if (DisableWayland(text) is not { } updated) return;
        File.WriteAllText(conf, updated);
        Console.WriteLine("Este escritorio usará X11 desde el próximo inicio de sesión: es lo que permite ver la pantalla desde la app.");
    }

    /// <summary>GDM config with WaylandEnable=false under [daemon], or null when it already is.</summary>
    public static string? DisableWayland(string text)
    {
        var lines = text.Replace("\r", "").Split('\n').ToList();
        if (lines.Any(l => l.Trim().Replace(" ", "") == "WaylandEnable=false")) return null;
        var i = lines.FindIndex(l => l.TrimStart().TrimStart('#').Trim().Replace(" ", "") == "WaylandEnable=false");
        if (i >= 0) lines[i] = "WaylandEnable=false";
        else
        {
            var d = lines.FindIndex(l => l.Trim() == "[daemon]");
            if (d < 0) { lines.Add("[daemon]"); d = lines.Count - 1; }
            lines.Insert(d + 1, "WaylandEnable=false");
        }
        return string.Join('\n', lines);
    }
}
