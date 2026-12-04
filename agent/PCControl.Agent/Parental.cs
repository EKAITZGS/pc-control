using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text.Json;
using System.Text.Json.Nodes;


namespace PCControl.Agent;

/// <summary>
/// Parental control on the PC: a lock that re-locks Windows whenever someone unlocks it (only the phone lifts it)
/// and, when enabled, which app is in the foreground once a minute. The server decides; this only enforces and reports.
/// </summary>
public static class Parental
{
    public sealed record Policy(bool Lock, string? Reason, bool Tracking, string[] GamesExtra, string[] GamesIgnored, bool BlockGames = false,
        string? WebMode = null, string[]? WebBlock = null, string[]? WebAllow = null, bool Report = false)
    {
        public string WebKey => $"{WebMode}|{string.Join(',', WebBlock ?? [])}|{string.Join(',', WebAllow ?? [])}";
    }

    static readonly string PolicyFile = Path.Combine(Identity.Dir, "policy.json");
    static readonly Lock gate = new();
    static readonly Policy Empty = new(false, null, false, [], []); // before `current`: static fields initialize in order
    static Policy current = Load();

    public static Policy Current { get { lock (gate) return current; } }

    /// <summary>Applies the server's policy and keeps it on disk, so a lock survives reboots and offline time.</summary>
    public static void Apply(JsonNode? p)
    {
        if (p is null) return;
        string[] list(string k) => p[k] is JsonArray a ? [.. a.Select(x => ((string?)x ?? "").ToLowerInvariant()).Where(x => x.Length is > 0 and <= 120).Take(100)] : [];
        var next = new Policy(p["lock"]?.GetValue<bool>() == true, (string?)p["reason"], p["tracking"]?.GetValue<bool>() == true,
            list("games_extra"), list("games_ignored"), p["block_games"]?.GetValue<bool>() == true,
            (string?)p["web_mode"] is "BLOCK" or "STUDY" ? (string?)p["web_mode"] : null, list("web_block"), list("web_allow"),
            p["report"]?.GetValue<bool>() == true);
        Policy prev;
        lock (gate) { prev = current; current = next; }
        try { File.WriteAllText(PolicyFile, JsonSerializer.Serialize(next)); } catch { /* still enforced in memory */ }
        if (prev.WebKey != next.WebKey)
        {
            WebFilter.Apply(next.WebMode, next.WebBlock ?? [], next.WebAllow ?? []);
            webChangedAt = DateTime.Now; // restart the browsers already open, so pages loaded before the change reload blocked
        }
    }

    // Also on service start with a filter on: a browser opened before an agent update may predate the policies.
    static DateTime webChangedAt = current.WebMode is null ? DateTime.MinValue : DateTime.Now;

    /// <summary>The browsers that obey WebFilter's policies, by process name. Fixed list: the helper only ever reopens these.</summary>
    public static readonly string[] RestartableBrowsers = ["chrome", "msedge", "brave", "firefox"];

    /// <summary>Restarts every filtered browser opened before the last website change: closes it like its X (killed if it
    /// ignores that), then reopens it in the user's session restoring its tabs, so a blocked site already open reloads blocked.
    /// A browser started after the change is left alone. Returns what it did (for the log), or null when there was nothing.</summary>
    public static async Task<string?> RestartOldBrowsersAsync()
    {
        if (webChangedAt == DateTime.MinValue) return null;
        var changed = webChangedAt;
        var session = UserSession.ActiveSessionId;
        var log = new List<string>();
        foreach (var name in RestartableBrowsers)
        {
            var old = Process.GetProcessesByName(name).Where(p =>
            {
                try { return p.SessionId == session && p.StartTime < changed; } catch { return false; }
            }).ToList();
            if (old.Count == 0) continue;
            var hadWindow = false;
            foreach (var p in old)
                using (p)
                    try
                    {
                        var r = await Apps.CloseAsync(p.Id, force: false); // child processes have no window: they exit with the main one
                        if ((string?)r["reason"] == "NO_WINDOW") continue;
                        hadWindow = true;
                        if ((string?)r["reason"] == "STILL_RUNNING") await Apps.CloseAsync(p.Id, force: true);
                    }
                    catch (Exception ex) { log.Add($"{name}:{ex.Message}"); }
            // Edge/Chrome can keep a windowless background process with the old pages: end what is left of the old ones.
            await Task.Delay(1500);
            foreach (var p in Process.GetProcessesByName(name))
                using (p)
                    try { if (p.SessionId == session && p.StartTime < changed) p.Kill(); } catch { /* already gone */ }
            if (!hadWindow) continue; // only a background process: nothing the user was looking at
            try { UserSession.Run($"reopen {name}", TimeSpan.FromSeconds(10)); log.Add($"{name}:reopened"); }
            catch (Exception ex) { log.Add($"{name}:reopen failed {ex.Message}"); }
        }
        if (webChangedAt == changed) webChangedAt = DateTime.MinValue; // a newer change during the restart runs again next tick
        return log.Count == 0 ? null : $"Browsers opened before the website change restarted: {string.Join(' ', log)}";
    }

    /// <summary>Helper side (runs as the signed-in user): starts one of the fixed browsers again, restoring its last session.</summary>
    public static string Reopen(string name)
    {
        if (!RestartableBrowsers.Contains(name)) return "UNKNOWN";
        var exe = name + ".exe";
        string? path = null;
        foreach (var root in new[] { Microsoft.Win32.Registry.CurrentUser, Microsoft.Win32.Registry.LocalMachine })
        {
            using var k = root.OpenSubKey($@"SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\{exe}");
            if (k?.GetValue(null) is string v && File.Exists(v.Trim('"'))) { path = v.Trim('"'); break; }
        }
        if (path is null) return "NOT_FOUND";
        // Chromium browsers reopen the tabs that were open; Firefox offers "Restore previous session" itself.
        Process.Start(new ProcessStartInfo(path, name == "firefox" ? "" : "--restore-last-session") { UseShellExecute = false })?.Dispose();
        return "OK";
    }

    static Policy Load()
    {
        try { return JsonSerializer.Deserialize<Policy>(File.ReadAllText(PolicyFile)) ?? Empty; } catch { return Empty; }
    }

    // ---------- service side ----------

    /// <summary>Every second while locked: if the session got unlocked, lock it again. Returns true when it had to (an unlock attempt).</summary>
    public static bool EnforceLock()
    {
        if (!Current.Lock || !UserSession.IsUnlocked()) return false;
        try { UserSession.Run("lock", TimeSpan.FromSeconds(5)); } catch { /* nobody signed in */ }
        return true;
    }

    /// <summary>The app in the foreground right now, or nulls when locked / nobody is signed in.</summary>
    public static JsonObject Activity()
    {
        var none = new JsonObject { ["app"] = null, ["exe"] = null, ["game"] = false };
        if (!UserSession.IsUnlocked()) return none;
        try
        {
            var json = UserSession.Run("foreground", TimeSpan.FromSeconds(5)).Trim();
            if (JsonNode.Parse(json.Length > 0 ? json : "{}") is not JsonObject o || o["exe"] is null) return none;
            var exe = ((string?)o["exe"] ?? "").ToLowerInvariant();
            var p = Current;
            if (p.GamesIgnored.Contains(exe)) o["game"] = false;
            else if (p.GamesExtra.Contains(exe)) o["game"] = true;
            return o;
        }
        catch { return none; }
    }

    /// <summary>Closes what is not allowed in the foreground (like its X; killed if it ignores that): a game while games are
    /// blocked, or a browser that ignores the website policies while websites are filtered. Returns the event and app name.</summary>
    public static async Task<(string Kind, string App)?> CloseBlockedAsync()
    {
        var p = Current;
        if (!p.BlockGames && p.WebMode is null) return null;
        var a = Activity();
        var kind = p.BlockGames && a["game"]?.GetValue<bool>() == true ? "GAME_BLOCKED"
            : p.WebMode is not null && (string?)a["browser"] == "other" ? "BROWSER_BLOCKED" : null;
        if (kind is null || a["pid"] is null) return null;
        var pid = (int)a["pid"]!;
        var r = await Apps.CloseAsync(pid, force: false);
        if (r["closed"]?.GetValue<bool>() != true) r = await Apps.CloseAsync(pid, force: true);
        return r["closed"]?.GetValue<bool>() == true ? (kind, (string?)a["app"] ?? "") : null;
    }

    // ---------- helper side (runs as the signed-in user) ----------

    public static void LockNow() => LockWorkStation();

    /// <summary>`foreground` → {"app","exe","game"}: name and exe of the foreground window's process; no window titles.</summary>
    public static string ForegroundJson()
    {
        var hwnd = GetForegroundWindow();
        if (hwnd == IntPtr.Zero) return "{}";
        GetWindowThreadProcessId(hwnd, out var pid);
        using var proc = Process.GetProcessById((int)pid);
        string? path = null, description = null;
        // Games behind anti-cheat (Fortnite, Rocket League…) refuse MainModule; the limited query still gives the exe path.
        path = ImagePath((int)pid);
        try { description = FileVersionInfo.GetVersionInfo(path ?? proc.MainModule!.FileName).FileDescription; } catch { /* unreadable */ }
        var exe = Path.GetFileName(path ?? proc.ProcessName + ".exe");
        if (exe.Equals("explorer.exe", StringComparison.OrdinalIgnoreCase) || exe.Equals("LockApp.exe", StringComparison.OrdinalIgnoreCase)) return "{}";
        var name = string.IsNullOrWhiteSpace(description) ? proc.ProcessName : description.Trim();
        return new JsonObject
        {
            ["app"] = name.Length > 120 ? name[..120] : name,
            ["exe"] = exe.Length > 120 ? exe[..120] : exe,
            ["game"] = IsGame(path),
            ["browser"] = BrowserKind(proc, path),
            ["pid"] = (int)pid,
        }.ToJsonString();
    }

    // Browsers that obey the policies WebFilter writes. Checked by publisher too, so a renamed exe does not pass.
    static readonly (string Exe, string Company)[] Filtered = [("chrome.exe", "Google"), ("msedge.exe", "Microsoft"), ("brave.exe", "Brave"), ("firefox.exe", "Mozilla")];
    static readonly string[] KnownBrowsers = ["opera.exe", "vivaldi.exe", "waterfox.exe", "librewolf.exe", "floorp.exe", "zen.exe",
        "palemoon.exe", "basilisk.exe", "seamonkey.exe", "thorium.exe", "chromium.exe", "iexplore.exe", "maxthon.exe", "slimjet.exe", "arc.exe", "duckduckgo.exe", "torch.exe", "srware iron.exe", "iron.exe"];

    /// <summary>"filtered" for Chrome/Edge/Brave/Firefox, "other" for any other browser, null when it is not a browser.
    /// Any browser = registered as a browser in Windows (also ones installed later), a known browser name, or an app that
    /// runs the Chromium or Firefox engine (catches portable ones).</summary>
    static string? BrowserKind(Process proc, string? path)
    {
        var exe = Path.GetFileName(path ?? "").ToLowerInvariant();
        if (exe.Length == 0 || exe == "thunderbird.exe") return null;
        var company = "";
        try { company = FileVersionInfo.GetVersionInfo(path!).CompanyName ?? ""; } catch { /* unreadable: treated as unknown */ }
        if (Filtered.Any(f => f.Exe == exe && company.Contains(f.Company, StringComparison.OrdinalIgnoreCase))) return "filtered";
        if (KnownBrowsers.Contains(exe) || RegisteredBrowsers().Contains(path!.ToLowerInvariant())) return "other";
        try
        {
            foreach (ProcessModule m in proc.Modules)
                if (m.ModuleName.ToLowerInvariant() is "chrome.dll" or "msedge.dll" or "xul.dll") return "other";
        }
        catch { /* elevated process: can't look inside */ }
        return null;
    }

    /// <summary>Exe paths of the browsers registered in Windows (Settings → Default apps), machine-wide and for this user.</summary>
    static HashSet<string> RegisteredBrowsers()
    {
        var set = new HashSet<string>();
        foreach (var root in new[] { Microsoft.Win32.Registry.LocalMachine, Microsoft.Win32.Registry.CurrentUser })
        {
            using var clients = root.OpenSubKey(@"SOFTWARE\Clients\StartMenuInternet");
            foreach (var name in clients?.GetSubKeyNames() ?? [])
            {
                using var cmd = clients!.OpenSubKey(name + @"\shell\open\command");
                var v = (cmd?.GetValue(null) as string ?? "").Trim();
                var exePath = v.StartsWith('"') ? v[1..Math.Max(1, v.IndexOf('"', 1))] : v.Split(' ')[0];
                if (exePath.Length > 0) set.Add(exePath.ToLowerInvariant());
            }
        }
        return set;
    }

    // Folders where the big stores install games.
    static readonly string[] GameFolders = [@"\steamapps\common\", @"\epic games\", @"\ea games\", @"\electronic arts\", @"\ubisoft game launcher\games\",
        @"\riot games\", @"\xboxgames\", @"\gog galaxy\games\", @"\battle.net\", @"\rockstar games\", @"\windowsapps\microsoft.minecraft"];
    // Never games, even full screen: launchers, browsers, players, office and tools (blocking games closes the game, so a
    // false positive here would close the browser or a video).
    static readonly string[] NotGames = ["steam.exe", "steamwebhelper.exe", "epicgameslauncher.exe", "eadesktop.exe", "ubisoftconnect.exe",
        "riotclientservices.exe", "epicwebhelper.exe", "steamservice.exe", "steamerrorreporter.exe","chrome.exe", "msedge.exe", "firefox.exe", "opera.exe", "brave.exe", "vivaldi.exe", "vlc.exe",
        "mpc-hc64.exe", "wmplayer.exe", "powerpnt.exe", "obs64.exe", "discord.exe", "spotify.exe", "applicationframehost.exe", "explorer.exe"];

    /// <summary>Two signals: installed in a game store folder, or a full-screen 3D app that is not a browser/player.
    /// Anything else can be marked as a game by hand from the phone.</summary>
    static bool IsGame(string? path)
    {
        var p = (path ?? "").ToLowerInvariant();
        if (NotGames.Contains(Path.GetFileName(p))) return false;
        if (GameFolders.Any(p.Contains)) return true;
        if (p.Length > 0 && (HasGameFiles(p) || LibraryFolders().Any(d => p.StartsWith(d)))) return true;
        return SHQueryUserNotificationState(out var state) == 0 && state == 3; // QUNS_RUNNING_D3D_FULL_SCREEN
    }

    // Files only games ship (Epic install marker, anti-cheat, Unity, Steam/Epic SDKs): catches a game on any drive and in any folder.
    static readonly string[] GameMarkers = [".egstore", "easyanticheat", "battleye", "unityplayer.dll", "gameassembly.dll",
        "steam_api64.dll", "steam_api.dll", "steam_appid.txt", "eossdk-win64-shipping.dll"];

    /// <summary>A game marker next to the exe or up to four folders above it (Unreal games keep the exe in Binaries\Win64).</summary>
    public static bool HasGameFiles(string exePath)
    {
        var dir = Path.GetDirectoryName(exePath);
        for (int i = 0; i < 5 && dir is not null && Path.GetDirectoryName(dir) is not null; i++, dir = Path.GetDirectoryName(dir))
            if (GameMarkers.Any(m => Path.Exists(Path.Combine(dir, m)))) return true;
        return false;
    }

    /// <summary>Where Epic and Steam really install games (they can be on another drive), lower case with a trailing \.</summary>
    static List<string> LibraryFolders()
    {
        var dirs = new List<string>();
        try // Epic: one JSON manifest per installed game
        {
            var manifests = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData), @"Epic\EpicGamesLauncher\Data\Manifests");
            foreach (var f in Directory.EnumerateFiles(manifests, "*.item").Take(500))
                try { if (JsonNode.Parse(File.ReadAllText(f))?["InstallLocation"] is JsonValue v && (string?)v is { Length: > 3 } loc) dirs.Add(loc); } catch { /* broken manifest */ }
        }
        catch { /* Epic not installed */ }
        try // Steam: every library listed in libraryfolders.vdf
        {
            using var k = Microsoft.Win32.Registry.CurrentUser.OpenSubKey(@"Software\Valve\Steam");
            if (k?.GetValue("SteamPath") is string steam)
            {
                var vdf = Path.Combine(steam, "steamapps", "libraryfolders.vdf");
                foreach (System.Text.RegularExpressions.Match m in System.Text.RegularExpressions.Regex.Matches(File.ReadAllText(vdf), "\"path\"\\s+\"([^\"]+)\""))
                    dirs.Add(Path.Combine(m.Groups[1].Value.Replace(@"\\", @"\"), "steamapps", "common"));
            }
        }
        catch { /* Steam not installed */ }
        return [.. dirs.Select(d => d.TrimEnd('\\', '/').ToLowerInvariant() + @"\").Where(d => d.Length > 4)];
    }

    /// <summary>Full exe path with PROCESS_QUERY_LIMITED_INFORMATION, which also works for protected (anti-cheat) processes.</summary>
    static string? ImagePath(int pid)
    {
        var h = OpenProcess(0x1000, false, pid);
        if (h == IntPtr.Zero) return null;
        try
        {
            var sb = new System.Text.StringBuilder(1024); var len = sb.Capacity;
            return QueryFullProcessImageName(h, 0, sb, ref len) ? sb.ToString() : null;
        }
        finally { CloseHandle(h); }
    }
    [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr OpenProcess(uint access, bool inherit, int pid);
    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)] static extern bool QueryFullProcessImageName(IntPtr h, int flags, System.Text.StringBuilder name, ref int size);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);

    [DllImport("user32.dll")] static extern bool LockWorkStation();
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
    [DllImport("shell32.dll")] static extern int SHQueryUserNotificationState(out int state);
}
