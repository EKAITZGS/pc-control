using System.Diagnostics;
using System.Security.Principal;
using PCControl.Agent;

// PCControl.Agent.exe                         → run (as Windows service, or in a console for debugging)
// PCControl.Agent.exe pair <CODE> --api <URL> → create identity and link this PC to an account
// PCControl.Agent.exe install | uninstall | status
const string ServiceName = "PCControlAgent";

switch (args.FirstOrDefault()?.ToLowerInvariant())
{
    case "pair":
        RequireAdmin();
        var api = args.SkipWhile(a => a != "--api").Skip(1).FirstOrDefault();
        if (args.Length < 2 || api is null) return Fail("Usage: PCControl.Agent.exe pair <CODE> --api <URL>");
        var cfg = await Identity.PairAsync(api, args[1]);
        Console.WriteLine($"Paired. Device id: {cfg.DeviceId}");
        RestartIfInstalled();
        return 0;

    // Helper mode: launched by the service inside the signed-in user's session (see UserSession). Fixed arguments only.
    case "apps":
        Console.Write(Apps.ListJson());
        return 0;
    case "close":
        if (args.Length < 2 || !int.TryParse(args[1], out var closePid) || closePid <= 4) return Fail("Usage: close <pid>");
        Console.Write(Apps.PostClose(closePid));
        return 0;

    case "install":
        RequireAdmin();
        // Service runs from Program Files (admin-only writable), not from wherever the download landed.
        var installDir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "PCControl");
        var exe = Path.Combine(installDir, "PCControl.Agent.exe");
        Directory.CreateDirectory(installDir);
        bool upgrading = Sc($"query {ServiceName}", ignoreErrors: true, quiet: true) == 0;
        if (upgrading) StopService(); // update in place: identity in ProgramData is kept
        if (!string.Equals(Environment.ProcessPath, exe, StringComparison.OrdinalIgnoreCase)) CopyWithRetry(Environment.ProcessPath!, exe);
        if (upgrading)
        {
            Sc($"start {ServiceName}", ignoreErrors: true);
            Console.WriteLine($"Updated to {Machine.AgentVersion}.");
            return 0;
        }
        Sc($"create {ServiceName} binPath= \"{exe}\" start= delayed-auto DisplayName= \"PC CONTROL Agent\"");
        Sc($"description {ServiceName} \"Remote power control and monitoring for PC CONTROL.\"");
        Sc($"failure {ServiceName} reset= 86400 actions= restart/5000/restart/30000/restart/60000");
        if (Identity.LoadConfig() is not null) Sc($"start {ServiceName}");
        else Console.WriteLine("Installed. Now run: PCControl.Agent.exe pair <CODE> --api <URL>");
        return 0;

    case "uninstall":
        RequireAdmin();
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

    case null:
        var builder = Host.CreateApplicationBuilder(args);
        builder.Services.AddWindowsService(o => o.ServiceName = ServiceName); // no-op when run from a console
        builder.Services.AddHostedService<AgentWorker>();
        await builder.Build().RunAsync();
        return 0;

    default:
        return Fail("Commands: pair <CODE> --api <URL> | install | uninstall | status");
}

static int Fail(string msg) { Console.Error.WriteLine(msg); return 1; }

static void RequireAdmin()
{
    if (new WindowsPrincipal(WindowsIdentity.GetCurrent()).IsInRole(WindowsBuiltInRole.Administrator)) return;
    Console.Error.WriteLine("Run this from an administrator terminal.");
    Environment.Exit(1);
}

static void StopService()
{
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
    Sc($"stop {ServiceName}", ignoreErrors: true, quiet: true);
    Thread.Sleep(2000);
    Sc($"start {ServiceName}", ignoreErrors: true);
}

static int Sc(string arguments, bool ignoreErrors = false, bool quiet = false)
{
    var psi = new ProcessStartInfo(Path.Combine(Environment.SystemDirectory, "sc.exe"), arguments)
        { UseShellExecute = false, RedirectStandardOutput = quiet, CreateNoWindow = true };
    using var p = Process.Start(psi)!;
    if (quiet) p.StandardOutput.ReadToEnd();
    p.WaitForExit();
    if (p.ExitCode != 0 && !ignoreErrors) throw new InvalidOperationException($"sc.exe {arguments} failed ({p.ExitCode})");
    return p.ExitCode;
}
