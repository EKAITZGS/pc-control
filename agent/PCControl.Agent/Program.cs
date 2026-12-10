using System.ComponentModel;
using System.Diagnostics;
using System.Security.Principal;
using System.Text;
using Microsoft.Extensions.Hosting.WindowsServices;
using PCControl.Agent;

// PCControl.Agent.exe (double click)            → setup: ask for admin rights, install, ask for the pairing code
// PCControl.Agent.exe pair <CODE> [--api <URL>] → create identity and link this PC to an account
// PCControl.Agent.exe install | uninstall | status | run (console, for debugging)
// The Windows service starts the exe without arguments and goes straight to "run".
const string ServiceName = "PCControlAgent";
// Service permissions: SYSTEM and Administrators control it; any other signed-in user (a student's standard account)
// may only see it. Without this a standard user cannot stop, change or delete it either; this pins it down explicitly.
// Administrators may see and start it but not stop, disable or delete it from Services: it stays on whoever signs in.
// Only `uninstall` (and our own install/update) widens the permissions first (AdminSddl), then stops it.
const string ServiceSddl = "D:(A;;CCLCSWLOCRRC;;;AU)(A;;CCDCLCSWRPWPDTLOCRSDRCWDWO;;;SY)(A;;CCLCSWRPLOCRRCWD;;;BA)";
const string AdminSddl = "D:(A;;CCLCSWLOCRRC;;;AU)(A;;CCDCLCSWRPWPDTLOCRSDRCWDWO;;;SY)(A;;CCDCLCSWRPWPDTLOCRSDRCWDWO;;;BA)";
// Every 5 min as SYSTEM: starts the service again if anything stopped it.
const string WatchdogTask = "PCControl Watchdog";
const string DefaultApi = "https://pc-control-api.ekaitzmartinezm.workers.dev";

var apiArg = args.SkipWhile(a => a != "--api").Skip(1).FirstOrDefault();
var api = apiArg ?? DefaultApi;

switch (args.FirstOrDefault()?.ToLowerInvariant() ?? (WindowsServiceHelpers.IsWindowsService() ? "run" : "setup"))
{
    case "setup":
        return await SetupAsync(api);

    case "pair":
        RequireAdmin();
        if (args.Length < 2) return Fail("Usage: PCControl.Agent.exe pair <CODE> [--api <URL>]");
        var cfg = await Identity.PairAsync(api, args[1]);
        Console.WriteLine($"Paired. Device id: {cfg.DeviceId}");
        RestartIfInstalled();
        return 0;

    // Helper mode: launched by the service inside the signed-in user's session (see UserSession). Fixed arguments only.
    case "apps":
        Console.Write(Apps.ListJson());
        return 0;
    case "screen":
        try { Console.Write(ScreenCapture.CaptureJson()); return 0; }
        catch { return 1; } // empty output tells the service the screen could not be read
    case "live": // H.264 frames on stdout until killed; "live <n>" stops after n frames (local test)
        return LiveVideo.RunHelper(args.Length > 1 && int.TryParse(args[1], out var n) && n > 0 ? n : int.MaxValue);
    case "lock":
        Parental.LockNow();
        return 0;
    case "foreground":
        Console.Write(Parental.ForegroundJson());
        return 0;
    case "shortcuts":
        Console.Write(StartMenu.ListJson());
        return 0;
    case "launch":
        if (args.Length < 2 || !System.Text.RegularExpressions.Regex.IsMatch(args[1], "^[0-9a-f]{16}$")) return Fail("Usage: launch <id>");
        Console.Write(StartMenu.Launch(args[1]));
        return 0;
    case "openurl": // a link checked again by OpenUrl.Helper, hex-encoded so it is one plain argument
        if (args.Length < 3) return Fail("Usage: openurl <default|chrome|firefox|msedge> <hex>");
        Console.Write(OpenUrl.Helper(args[1], args[2]));
        return 0;
    case "reopen": // only a browser from Parental's fixed list, never a path
        if (args.Length < 2 || !Parental.RestartableBrowsers.Contains(args[1])) return Fail("Usage: reopen <chrome|msedge|brave|firefox>");
        Console.Write(Parental.Reopen(args[1]));
        return 0;
    case "close":
        if (args.Length < 2 || !int.TryParse(args[1], out var closePid) || closePid <= 4) return Fail("Usage: close <pid>");
        Console.Write(Apps.PostClose(closePid));
        return 0;

    case "install":
        RequireAdmin();
        if (Install()) Console.WriteLine($"Updated to {Machine.AgentVersion}.");
        else if (Identity.LoadConfig() is null) Console.WriteLine("Installed. Now run: PCControl.Agent.exe pair <CODE>");
        return 0;

    case "uninstall":
        RequireAdmin();
        Sc($"/delete /tn \"{WatchdogTask}\" /f", ignoreErrors: true, tool: "schtasks.exe");
        Sc($"sdset {ServiceName} {AdminSddl}", ignoreErrors: true);
        Sc($"stop {ServiceName}", ignoreErrors: true);
        Sc($"delete {ServiceName}", ignoreErrors: true);
        Identity.Delete(); // removes the private key and config
        Thread.Sleep(2000); // let the service process exit before deleting its exe
        var dir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "PCControl");
        try { if (Directory.Exists(dir)) Directory.Delete(dir, recursive: true); }
        catch (Exception ex) { Console.Error.WriteLine($"Could not remove {dir}: {ex.Message}"); }
        Console.WriteLine("Uninstalled and identity deleted.");
        return 0;

    case "status":
        var c = Identity.LoadConfig();
        Console.WriteLine(c is null ? "Not paired." : $"Paired as {c.DeviceId} -> {c.ApiBase}");
        Sc($"query {ServiceName}", ignoreErrors: true);
        return 0;

    case "run":
        var builder = Host.CreateApplicationBuilder(args.Skip(1).ToArray());
        builder.Services.AddWindowsService(o => o.ServiceName = ServiceName); // no-op when run from a console
        if (WindowsServiceHelpers.IsWindowsService()) builder.Services.AddSingleton<Microsoft.Extensions.Hosting.IHostLifetime, StopWatcher>(); // tells a manual stop from a shutdown
        builder.Services.AddHostedService<AgentWorker>();
        await builder.Build().RunAsync();
        return 0;

    default:
        return Fail("Commands: setup | pair <CODE> [--api <URL>] | install | uninstall | status | run");
}

static int Fail(string msg) { Console.Error.WriteLine(msg); return 1; }

static bool IsAdmin() => new WindowsPrincipal(WindowsIdentity.GetCurrent()).IsInRole(WindowsBuiltInRole.Administrator);

static void RequireAdmin()
{
    if (IsAdmin()) return;
    Console.Error.WriteLine("Run this from an administrator terminal.");
    Environment.Exit(1);
}

// Double-click flow. The window closes when the process exits, so every ending waits for Enter.
static async Task<int> SetupAsync(string api)
{
    Console.OutputEncoding = Encoding.UTF8;
    if (!IsAdmin())
    {
        // No requireAdministrator manifest: the "apps"/"close" helpers must run as the normal user.
        try
        {
            Process.Start(new ProcessStartInfo(Environment.ProcessPath!, $"setup --api \"{api}\"") { UseShellExecute = true, Verb = "runas" });
            return 0;
        }
        catch (Win32Exception ex)
        {
            return Pause($"Hacen falta permisos de administrador para instalar ({ex.Message}). Vuelve a abrirlo y pulsa «Sí».", 1);
        }
    }
    try
    {
        Console.WriteLine($"PC CONTROL {Machine.AgentVersion}\n\nInstalando…");
        Install();
        var paired = Identity.LoadConfig() is not null;
        Console.WriteLine("Instalado.\n");

        // Unpaired PC: show a QR. The user scans it with the app and the code arrives here without typing anything.
        using var cts = new CancellationTokenSource();
        var never = new TaskCompletionSource<string?>().Task;
        var scan = never;
        if (!paired && await QrPairing.StartAsync(api) is { } qr)
        {
            Console.WriteLine("Abre la app en tu móvil → Añadir ordenador → Escanear QR, y apunta a este código:\n");
            Console.WriteLine(QrPairing.Render(QrPairing.Link(api, qr)));
            Console.WriteLine($"(Caduca a los 10 minutos.) O escribe el código a mano.\n");
            scan = QrPairing.WaitForCodeAsync(api, qr, cts.Token);
        }
        Task<string?>? read = null; // one pending read at a time: a second one would swallow the next line
        while (true)
        {
            Console.Write(paired
                ? "Este PC ya está vinculado. Pulsa Enter para salir, o escribe un código nuevo para volver a vincularlo: "
                : "Escribe el código de la app (Añadir → Generar código) y pulsa Enter: ");
            read ??= Task.Run(Console.ReadLine);
            string? code;
            if (await Task.WhenAny(read, scan) == scan)
            {
                code = await scan;
                scan = never; // delivered or expired: keep waiting for typed input only
                if (code is null) continue;
                Console.WriteLine("\nCódigo recibido desde la app.");
            }
            else { code = (await read)?.Trim(); read = null; }
            if (string.IsNullOrEmpty(code))
            {
                if (paired) break;
                if (code is null) return 1; // input closed: nothing left to ask
                continue;
            }
            try
            {
                await Identity.PairAsync(api, code);
                RestartIfInstalled();
                Console.WriteLine("\nPC vinculado.");
                break;
            }
            catch (Exception ex) { Console.WriteLine($"\n{PairError(ex)}\n"); }
        }
        cts.Cancel();
        var started = Sc($"start {ServiceName}", ignoreErrors: true, quiet: true);
        if (started is not (0 or 1056)) // 1056 = already running
            return Pause($"El servicio no ha arrancado (error {started}). Reinicia el PC.", 1);
        Console.WriteLine("\nListo. El agente funciona en segundo plano; ya puedes cerrar esta ventana.\nPulsa Enter para salir.");
        DeleteDownloadOnExit();
        await (read ?? Task.Run(Console.ReadLine)); // reuse a pending read, if any, so Enter is not eaten twice
        return 0;
    }
    catch (Exception ex) { return Pause($"No se ha podido instalar: {ex.Message}", 1); }
}

static string PairError(Exception ex) => ex.Message switch
{
    var m when m.Contains("INVALID_CODE") || m.Contains("INVALID_REQUEST") =>
        "Código no válido. Caduca a los 10 minutos y solo sirve una vez: genera otro en la app.",
    var m when m.Contains("DEVICE_LIMIT") => "Has llegado al máximo de ordenadores de tu cuenta. Desvincula uno en la app.",
    var m when m.Contains("RATE_LIMITED") => "Demasiados intentos. Espera un minuto.",
    var m => $"No se ha podido vincular (¿hay conexión a Internet?): {m}",
};

static int Pause(string msg, int exitCode)
{
    Console.WriteLine($"\n{msg}\nPulsa Enter para salir.");
    Console.ReadLine();
    return exitCode;
}

/// <returns>true when the service already existed (update in place: identity in ProgramData is kept).</returns>
static bool Install()
{
    // Service runs from Program Files (admin-only writable), not from wherever the download landed.
    var installDir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "PCControl");
    var exe = Path.Combine(installDir, "PCControl.Agent.exe");
    Directory.CreateDirectory(installDir);
    bool upgrading = Sc($"query {ServiceName}", ignoreErrors: true, quiet: true) == 0;
    if (upgrading) StopService();
    if (!string.Equals(Environment.ProcessPath, exe, StringComparison.OrdinalIgnoreCase)) CopyWithRetry(Environment.ProcessPath!, exe);
    var binPath = $"binPath= \"\\\"{exe}\\\"\""; // stored with quotes: an unquoted "Program Files" path can be hijacked
    if (upgrading)
    {
        Sc($"config {ServiceName} {binPath}", quiet: true);
        Sc($"sdset {ServiceName} {ServiceSddl}", quiet: true); // installs from older versions get the protected permissions too
        Sc($"start {ServiceName}", ignoreErrors: true, quiet: true);
        Watchdog();
        return true;
    }
    Sc($"create {ServiceName} {binPath} start= delayed-auto DisplayName= \"PC CONTROL Agent\"", quiet: true);
    Sc($"sdset {ServiceName} {ServiceSddl}", quiet: true);
    Sc($"description {ServiceName} \"Remote power control and monitoring for PC CONTROL.\"", quiet: true);
    Sc($"failure {ServiceName} reset= 86400 actions= restart/5000/restart/30000/restart/60000", quiet: true);
    if (Identity.LoadConfig() is not null) Sc($"start {ServiceName}", quiet: true);
    Watchdog();
    return false;
}

static void Watchdog() =>
    Sc($"/create /tn \"{WatchdogTask}\" /ru SYSTEM /rl HIGHEST /sc minute /mo 5 /tr \"sc.exe start {ServiceName}\" /f", ignoreErrors: true, quiet: true, tool: "schtasks.exe");

// The downloaded copy in Downloads shows up in Windows search as an app; the service runs from Program Files.
// A running exe can't delete itself, so a hidden PowerShell waits for this window to close (Enter or X) and removes it.
static void DeleteDownloadOnExit()
{
    var self = Environment.ProcessPath!;
    var installed = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "PCControl", "PCControl.Agent.exe");
    if (string.Equals(self, installed, StringComparison.OrdinalIgnoreCase)) return;
    var cmd = $"Wait-Process -Id {Environment.ProcessId} -ErrorAction SilentlyContinue; Remove-Item -LiteralPath '{self.Replace("'", "''")}' -Force";
    try
    {
        Process.Start(new ProcessStartInfo("powershell.exe", $"-NoProfile -NonInteractive -WindowStyle Hidden -Command \"{cmd}\"")
            { UseShellExecute = false, CreateNoWindow = true })?.Dispose();
    }
    catch { /* only tidiness: the agent is installed either way */ }
}

static void StopService()
{
    Sc($"sdset {ServiceName} {AdminSddl}", ignoreErrors: true, quiet: true); // the protected permissions forbid stopping, even to admins
    Sc($"stop {ServiceName}", ignoreErrors: true, quiet: true);
    for (int i = 0; i < 40; i++) // wait up to 20 s for the process to release the exe
    {
        var psi = new ProcessStartInfo(Path.Combine(Environment.SystemDirectory, "sc.exe"), $"query {ServiceName}")
            { UseShellExecute = false, RedirectStandardOutput = true, CreateNoWindow = true };
        using var p = Process.Start(psi)!;
        var output = p.StandardOutput.ReadToEnd();
        p.WaitForExit();
        if (output.Contains("STOPPED") || output.Contains(": 1 ")) return; // state 1 = STOPPED in any UI language
        Thread.Sleep(500);
    }
}

static void CopyWithRetry(string from, string to)
{
    for (int i = 0; ; i++)
    {
        try { File.Copy(from, to, overwrite: true); return; }
        catch (IOException) when (i < 20) { Thread.Sleep(500); }
    }
}

// A running service must reconnect with the new identity.
static void RestartIfInstalled()
{
    if (Sc($"query {ServiceName}", ignoreErrors: true, quiet: true) != 0) return;
    StopService();
    Sc($"start {ServiceName}", ignoreErrors: true, quiet: true);
    Sc($"sdset {ServiceName} {ServiceSddl}", ignoreErrors: true, quiet: true);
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
