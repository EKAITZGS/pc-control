using System.Diagnostics;
using System.Security.Cryptography;
using System.Text.Json.Nodes;

namespace PCControl.Agent;

/// <summary>Installs newer agents by itself: checks this project's latest GitHub release every few hours.
/// Only from the fixed repository over HTTPS, only a higher version, and only when the file matches the SHA-256 GitHub publishes.
/// The downloaded exe then runs the same "install" an administrator would run by hand (stop service, copy, start).</summary>
static class Updater
{
    const string Repo = "EKAITZGS/pc-control";
    public static readonly string Asset = OperatingSystem.IsWindows() ? "PCControl.Agent.exe" : "PCControl.Agent-linux-x64";
    /// <summary>Set just before our own installer stops the service, so that stop is not reported as someone switching it off.</summary>
    public static volatile bool Installing;

    public static async Task LoopAsync(ILogger log, CancellationToken stop)
    {
        try
        {
            await Task.Delay(TimeSpan.FromMinutes(2), stop);
            while (true)
            {
                try { await CheckAsync(log, stop); }
                catch (Exception ex) when (ex is not OperationCanceledException) { log.LogWarning("Update check failed: {Message}", ex.Message); }
                await Task.Delay(TimeSpan.FromMinutes(30 + Random.Shared.Next(30)), stop); // spread a classroom's PCs
            }
        }
        catch (OperationCanceledException) { }
    }

    static readonly SemaphoreSlim Gate = new(1, 1); // the timer and the app's button never download at the same time

    /// <summary>UPDATE_AGENT (the app's button): answers at once with what GitHub has; a newer one installs in the background.</summary>
    public static async Task<JsonObject> NowAsync(ILogger log)
    {
        var current = Version.Parse(Machine.AgentVersion);
        var seen = await PeekAsync(CancellationToken.None);
        var newer = seen is null || seen > current; // page unreadable: let the full check decide
        if (newer) _ = Task.Run(async () =>
        {
            try { await CheckAsync(log, CancellationToken.None); }
            catch (Exception ex) { log.LogWarning("Update check failed: {Message}", ex.Message); }
        });
        return new JsonObject { ["current"] = current.ToString(3), ["latest"] = seen?.ToString(3), ["updating"] = newer };
    }

    /// <summary>The API allows 60 calls/hour per IP, and a school's PCs share one: the plain web page's redirect names the tag.</summary>
    static async Task<Version?> PeekAsync(CancellationToken ct)
    {
        using var peek = new HttpClient(new HttpClientHandler { AllowAutoRedirect = false }) { Timeout = TimeSpan.FromSeconds(30) };
        using var r = await peek.GetAsync($"https://github.com/{Repo}/releases/latest", ct);
        var tag = r.Headers.Location?.OriginalString.Split('/').LastOrDefault() ?? "";
        return Version.TryParse(tag.TrimStart('v'), out var v) ? v : null;
    }

    static async Task CheckAsync(ILogger log, CancellationToken ct)
    {
        if (!await Gate.WaitAsync(0, ct)) return;
        try { await CheckLockedAsync(log, ct); } finally { Gate.Release(); }
    }

    static async Task CheckLockedAsync(ILogger log, CancellationToken ct)
    {
        var current = Version.Parse(Machine.AgentVersion);
        if (await PeekAsync(ct) is { } seen && seen <= current) return;
        using var http = new HttpClient { Timeout = TimeSpan.FromMinutes(5) };
        http.DefaultRequestHeaders.UserAgent.ParseAdd("PCControl-Agent");
        var rel = JsonNode.Parse(await http.GetStringAsync($"https://api.github.com/repos/{Repo}/releases/latest", ct))!;
        if (!Version.TryParse(((string?)rel["tag_name"] ?? "").TrimStart('v'), out var latest) || latest <= current) return;

        var asset = rel["assets"]?.AsArray().FirstOrDefault(a => (string?)a?["name"] == Asset);
        var url = (string?)asset?["browser_download_url"];
        var digest = (string?)asset?["digest"];
        if (url is null || !url.StartsWith($"https://github.com/{Repo}/releases/download/") || digest is null || !digest.StartsWith("sha256:")) return;
        var bytes = await http.GetByteArrayAsync(url, ct);
        if (!Convert.ToHexString(SHA256.HashData(bytes)).Equals(digest[7..], StringComparison.OrdinalIgnoreCase))
        {
            log.LogWarning("Update {Version} discarded: file does not match its published SHA-256", latest);
            return;
        }

        var dir = Path.Combine(Identity.Dir, "update"); // inherits the SYSTEM/Administrators-only permissions: a student can't swap the file
        Directory.CreateDirectory(dir);
        var exe = Path.Combine(dir, Asset);
        await File.WriteAllBytesAsync(exe, bytes, ct);
        if (!OperatingSystem.IsWindows()) File.SetUnixFileMode(exe, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);
        // A release tagged higher than the exe inside it would reinstall every few hours: check the file itself.
        if (!Version.TryParse(FileVersion(exe), out var fileVersion) || new Version(fileVersion.Major, fileVersion.Minor, fileVersion.Build) <= current)
        {
            log.LogWarning("Update {Version} discarded: the exe inside is version {File}", latest, fileVersion);
            return;
        }
        log.LogInformation("Updating {Current} -> {Version}", current, latest);
        // Separate process: it stops this service, replaces the installed exe and starts the service again.
        Installing = true;
        Service.RunInstaller(exe);
    }

    /// <summary>Windows reads the version resource; a Linux binary has none, so it is asked (`version`). Already SHA-checked.</summary>
    static string? FileVersion(string exe)
    {
        if (OperatingSystem.IsWindows()) return FileVersionInfo.GetVersionInfo(exe).FileVersion;
        using var p = Process.Start(new ProcessStartInfo(exe, "version") { UseShellExecute = false, RedirectStandardOutput = true })!;
        var v = p.StandardOutput.ReadToEnd().Trim();
        return p.WaitForExit(30_000) ? v : null;
    }
}
