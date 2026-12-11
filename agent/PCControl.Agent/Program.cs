using System.Text;
using PCControl.Agent;
using static PCControl.Agent.Guard;

// PCControl.Agent.exe (double click; Linux: sudo ./PCControl.Agent) → setup: install, ask for the pairing code
// PCControl.Agent.exe pair <CODE> [--api <URL>] → create identity and link this PC to an account
// PCControl.Agent.exe install | uninstall | status | run (console, for debugging)
// The service (Windows service or systemd unit, see Service) starts it without arguments and goes straight to "run".
// Service permissions and the watchdog live in Guard: while linked only SYSTEM can stop, disable or reconfigure it.
// So a linked PC is reinstalled, re-paired or uninstalled only after unlinking it in the app (or by our own SYSTEM updater).
const string Linked = "Este PC está vinculado a una cuenta de PC CONTROL. Para reinstalarlo, quitarlo o vincularlo a otra cuenta, primero desvincúlalo desde la app (menú del ordenador → Desvincular).";
const string DefaultApi = "https://pc-control-api.ekaitzmartinezm.workers.dev";

var apiArg = args.SkipWhile(a => a != "--api").Skip(1).FirstOrDefault();
var api = apiArg ?? DefaultApi;

switch (args.FirstOrDefault()?.ToLowerInvariant() ?? (Service.IsService ? "run" : "setup"))
{
    case "setup":
        return await SetupAsync(api);

    case "pair":
        RequireAdmin();
        if (Identity.LoadConfig() is not null) return Fail(Linked);
        if (args.Length < 2) return Fail($"Usage: {Service.Usage} pair <CODE> [--api <URL>]");
        var cfg = await Identity.PairAsync(api, args[1]);
        Console.WriteLine($"Paired. Device id: {cfg.DeviceId}");
        Service.RestartIfInstalled();
        return 0;

    // Helper mode: launched by the service inside the signed-in user's session (see UserSession). Fixed arguments only.
    case "apps":
        Console.Write(Apps.ListJson());
        return 0;
    case "screen":
        try { Console.Write(ScreenCapture.CaptureJson()); return 0; }
        catch { return 1; } // empty output tells the service the screen could not be read
    case "live": // H.264 frames on stdout until killed; "live <n>" stops after n frames (local test)
        return LiveVideo.RunHelper(args.Length > 1 && int.TryParse(args[1], out var n) && n > 0 ? n : int.MaxValue, args.Contains("audio"), args.Contains("mic"));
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
#if WINDOWS
    case "control": // remote control: reads input events from stdin and injects them into this user's session
        return RemoteInput.RunHelper();
#else
    case "message": // SHOW_MESSAGE on Linux: text hex-encoded so it is one plain argument (Windows shows it from the service)
        if (args.Length < 2) return Fail("Usage: message <hex>");
        Console.Write(Message.Helper(args[1]));
        return 0;
#endif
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
        if (Identity.LoadConfig() is not null && !IsSystem) return Fail(Linked); // the updater runs this as SYSTEM
        if (Service.Install()) Console.WriteLine($"Updated to {Machine.AgentVersion}.");
        else if (Identity.LoadConfig() is null) Console.WriteLine($"Installed. Now run: {Service.Usage} pair <CODE>");
        return 0;

    case "uninstall":
        RequireAdmin();
        if (Identity.LoadConfig() is not null) return Fail(Linked);
        Service.Uninstall();
        Console.WriteLine("Uninstalled and identity deleted.");
        return 0;

    case "selftest":
        Gap.SelfTest();
#if !WINDOWS
        PCControl.Agent.Linux.SelfTest.Run();
#endif
        return 0;

    case "version": // read by the Linux updater (an ELF file has no version resource)
        Console.WriteLine(Machine.AgentVersion);
        return 0;

    case "status":
        var c = Identity.LoadConfig();
        Console.WriteLine(c is null ? "Not paired." : $"Paired as {c.DeviceId} -> {c.ApiBase}");
        Service.Status();
        return 0;

    case "run":
        var builder = Host.CreateApplicationBuilder(args.Skip(1).ToArray());
#if WINDOWS
        builder.Services.AddWindowsService(o => o.ServiceName = ServiceName); // no-op when run from a console
        if (Service.IsService) builder.Services.AddSingleton<Microsoft.Extensions.Hosting.IHostLifetime, StopWatcher>(); // tells a manual stop from a shutdown
#endif
        builder.Services.AddHostedService<AgentWorker>();
        await builder.Build().RunAsync();
        return 0;

    default:
        return Fail("Commands: setup | pair <CODE> [--api <URL>] | install | uninstall | status | run");
}

static int Fail(string msg) { Console.Error.WriteLine(msg); return 1; }

static bool IsAdmin() => Environment.IsPrivilegedProcess; // elevated administrator on Windows, root on Linux

static void RequireAdmin()
{
    if (IsAdmin()) return;
    Console.Error.WriteLine(OperatingSystem.IsWindows() ? "Run this from an administrator terminal." : $"Run it with sudo: sudo {Service.Usage} ...");
    Environment.Exit(1);
}

// Double-click flow. The window closes when the process exits, so every ending waits for Enter.
static async Task<int> SetupAsync(string api)
{
    Console.OutputEncoding = Encoding.UTF8;
    if (!IsAdmin()) return Service.Elevate(api) is { } why ? Pause(why, 1) : 0;
    try
    {
        Console.WriteLine($"PC CONTROL {Machine.AgentVersion}\n");
        if (Identity.LoadConfig() is not null) return Pause($"{Linked}\nSe actualiza solo; no hace falta instalarlo otra vez.", 0);
        Console.WriteLine("Instalando…");
        Service.Install();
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
                Service.RestartIfInstalled();
                Console.WriteLine("\nPC vinculado.");
                break;
            }
            catch (Exception ex) { Console.WriteLine($"\n{PairError(ex)}\n"); }
        }
        cts.Cancel();
        if (Service.Start() is { } notStarted) return Pause(notStarted, 1);
        Console.WriteLine("\nListo. El agente funciona en segundo plano; ya puedes cerrar esta ventana.\nPulsa Enter para salir.");
        Service.DeleteDownloadOnExit();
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
