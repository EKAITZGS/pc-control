using System.Diagnostics;
using System.Text;
using System.Text.Json.Nodes;

namespace PCControl.Agent;

/// <summary>OPEN_URL: an http(s) link in the signed-in user's browser. Checked again here, whatever the server says.</summary>
public static class OpenUrl
{
    public static readonly HashSet<string> Browsers = ["default", "chrome", "firefox", "msedge"];

    /// <summary>The canonical link, or null: http/https only, no user:password, at most 2048 chars.</summary>
    public static string? Check(string? url) =>
        url is { Length: <= 2048 } && Uri.TryCreate(url, UriKind.Absolute, out var u) && (u.Scheme == "https" || u.Scheme == "http") && u.UserInfo.Length == 0
            ? u.AbsoluteUri : null; // AbsoluteUri escapes spaces and quotes, so it is one safe argument

    // ---------- service side: the link travels hex-encoded, so no character of it can break the command line ----------

    public static JsonObject Open(string url, string browser)
    {
        if (Check(url) is not { } ok || !Browsers.Contains(browser)) throw new InvalidOperationException("INVALID_PARAMS");
        var r = UserSession.Run($"openurl {browser} {Convert.ToHexString(Encoding.UTF8.GetBytes(ok))}", TimeSpan.FromSeconds(15)).Trim();
        if (r != "1") throw new InvalidOperationException(browser == "default" ? "OPEN_FAILED" : "BROWSER_NOT_FOUND");
        return new JsonObject { ["opened"] = true };
    }

    // ---------- helper side (`openurl <browser> <hex>`, runs as the user) → "1" opened, "0" failed ----------

    public static string Helper(string browser, string hex)
    {
        string? url;
        try { url = Check(Encoding.UTF8.GetString(Convert.FromHexString(hex))); } catch (FormatException) { return "0"; }
        if (url is null || !Browsers.Contains(browser)) return "0";
        try
        {
#if WINDOWS
            // "chrome.exe" etc. are found through Windows' App Paths; the default browser through the http(s) handler.
            var psi = browser == "default" ? new ProcessStartInfo(url) { UseShellExecute = true }
                : new ProcessStartInfo($"{browser}.exe", $"\"{url}\"") { UseShellExecute = true };
#else
            // The default browser through xdg-open; the others by their usual command names.
            var cmd = browser == "default" ? "xdg-open" : LinuxCommands[browser].FirstOrDefault(c => Linux.Sys.Which(c) is not null);
            if (cmd is null) return "0";
            Environment.CurrentDirectory = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile); // not the agent's folder
            Linux.Sys.Detach(cmd, url);
            return "1";
#endif
#if WINDOWS
            psi.WorkingDirectory = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile); // not the agent's folder
            Process.Start(psi)?.Dispose();
            return "1";
#endif
        }
        catch (System.ComponentModel.Win32Exception e) { Console.Error.WriteLine(e.Message); return "0"; } // that browser is not installed
    }

    static readonly Dictionary<string, string[]> LinuxCommands = new()
    {
        ["chrome"] = ["google-chrome", "google-chrome-stable"],
        ["firefox"] = ["firefox"],
        ["msedge"] = ["microsoft-edge", "microsoft-edge-stable"],
    };
}
