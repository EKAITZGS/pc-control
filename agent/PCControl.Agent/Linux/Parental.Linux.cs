using System.Diagnostics;
using System.Text.Json.Nodes;
using PCControl.Agent.Linux;

namespace PCControl.Agent;

/// <summary>Linux helper side of Parental (runs as the signed-in user).</summary>
public static partial class Parental
{
    /// <summary>`lock` helper; the service locks through logind (UserSession.Lock), this is only for a manual test.</summary>
    public static void LockNow() => Sys.Run("xdg-screensaver", "lock");

    static readonly Dictionary<string, string[]> BrowserCommands = new()
    {
        ["chrome"] = ["google-chrome", "google-chrome-stable"],
        ["msedge"] = ["microsoft-edge", "microsoft-edge-stable"],
        ["brave"] = ["brave-browser", "brave-browser-stable", "brave"],
        ["firefox"] = ["firefox"],
    };

    /// <summary>Starts one of the fixed browsers again, restoring its last session.</summary>
    public static string Reopen(string name)
    {
        if (!RestartableBrowsers.Contains(name)) return "UNKNOWN";
        if (BrowserCommands[name].Select(Sys.Which).FirstOrDefault(p => p is not null) is not { } path) return "NOT_FOUND";
        // Chromium browsers reopen the tabs that were open; Firefox offers "Restore previous session" itself.
        Sys.Detach(path, name == "firefox" ? [] : ["--restore-last-session"]);
        return "OK";
    }

    /// <summary>`foreground` → {"app","exe","game","browser","pid"} of the active window's process; no window titles. "{}" without X11.</summary>
    public static string ForegroundJson()
    {
        using var x = X11.Open();
        // The desktop (icons), panels and docks are not apps: like explorer.exe on Windows, nothing is in front.
        if (x?.Active() is not { } w || !x.AppWindows().Contains(w) || x.Pid(w) is not { } pid) return "{}";
        var path = Sys.ExePath(pid);
        using var proc = Process.GetProcessById(pid);
        var exe = Path.GetFileName(path ?? proc.ProcessName);
        if (Apps.IsDesktopShell(proc.ProcessName)) return "{}";
        var menu = Desktop.Apps();
        var name = Desktop.ForExe(menu, exe)?.Name ?? proc.ProcessName;
        return new JsonObject
        {
            ["app"] = name.Length > 120 ? name[..120] : name,
            ["exe"] = exe.Length > 120 ? exe[..120] : exe,
            ["game"] = IsGame(path),
            ["browser"] = BrowserKind(path, pid, menu),
            ["pid"] = pid,
        }.ToJsonString();
    }

    // Browsers that obey the policies WebFilter writes, by install folder (a copied or renamed binary elsewhere does not pass).
    static readonly string[] FilteredDirs = ["/opt/google/chrome/", "/opt/microsoft/msedge/", "/opt/brave.com/brave/", "/usr/lib/firefox/",
        "/usr/lib64/firefox/", "/usr/lib/firefox-esr/", "/snap/firefox/", "/usr/lib/chromium/", "/usr/lib/chromium-browser/", "/snap/chromium/"];
    static readonly string[] KnownBrowsers = ["opera", "vivaldi-bin", "chromium", "chrome", "firefox", "firefox-bin", "librewolf", "waterfox",
        "floorp", "zen", "zen-bin", "epiphany", "falkon", "midori", "qutebrowser", "konqueror", "palemoon", "seamonkey", "thorium", "brave", "msedge", "tor", "torbrowser"];

    /// <summary>"filtered" for Chrome/Edge/Brave/Firefox/Chromium from their packages, "other" for any other browser (listed as one
    /// in the apps menu, a known name, or running Firefox's engine), null when it is not a browser.</summary>
    static string? BrowserKind(string? path, int pid, List<Desktop.Entry> menu)
    {
        var exe = Path.GetFileName(path ?? "");
        if (exe.Length == 0 || exe == "thunderbird") return null;
        if (FilteredDirs.Any(d => path!.StartsWith(d))) return "filtered";
        if (KnownBrowsers.Contains(exe) || menu.Any(a => a.Exe == exe && a.Categories.Contains("WebBrowser"))) return "other";
        try { if (File.ReadLines($"/proc/{pid}/maps").Any(l => l.EndsWith("/libxul.so"))) return "other"; } catch { /* exited */ }
        return null;
    }

    // Where Steam (also Proton for Windows games), Heroic, Lutris, itch and Bottles install games.
    static readonly string[] GameFolders = ["/steamapps/common/", "/games/heroic/", "/heroic/", "/lutris/", "/itch/apps/", "/bottles/", "/.wine/drive_c/program files"];
    static readonly string[] NotGames = ["steam", "steamwebhelper", "heroic", "lutris", "chrome", "msedge", "firefox", "brave", "opera", "vivaldi-bin",
        "vlc", "mpv", "totem", "celluloid", "obs", "discord", "Discord", "spotify"];
    static readonly string[] GameMarkers = [".egstore", "EasyAntiCheat", "BattlEye", "UnityPlayer.so", "GameAssembly.so", "libsteam_api.so",
        "steam_appid.txt", "libEOSSDK-Linux-Shipping.so", "UnityPlayer.dll", "steam_api64.dll"];

    /// <summary>Installed in a game store's folder, or a game file next to it. Anything else can be marked as a game from the phone.</summary>
    static bool IsGame(string? path)
    {
        if (path is null || NotGames.Contains(Path.GetFileName(path))) return false;
        if (GameFolders.Any(f => path.Contains(f, StringComparison.OrdinalIgnoreCase))) return true;
        var dir = Path.GetDirectoryName(path);
        for (int i = 0; i < 5 && dir is not null && dir != "/" && !dir.StartsWith("/usr"); i++, dir = Path.GetDirectoryName(dir))
            if (GameMarkers.Any(m => Path.Exists(Path.Combine(dir, m)))) return true;
        return false;
    }
}
