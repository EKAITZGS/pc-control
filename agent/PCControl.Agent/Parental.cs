using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.Win32;

namespace PCControl.Agent;

/// <summary>
/// Parental control on the PC: a lock that re-locks Windows whenever someone unlocks it (only the phone lifts it)
/// and, when enabled, which app is in the foreground once a minute. The server decides; this only enforces and reports.
/// </summary>
public static class Parental
{
    public sealed record Policy(bool Lock, string? Reason, bool Tracking, string[] GamesExtra, string[] GamesIgnored);

    static readonly string PolicyFile = Path.Combine(Identity.Dir, "policy.json");
    static readonly Lock gate = new();
    static Policy current = Load();

    public static Policy Current { get { lock (gate) return current; } }

    /// <summary>Applies the server's policy and keeps it on disk, so a lock survives reboots and offline time.</summary>
    public static void Apply(JsonNode? p)
    {
        if (p is null) return;
        string[] list(string k) => p[k] is JsonArray a ? [.. a.Select(x => ((string?)x ?? "").ToLowerInvariant()).Where(x => x.Length is > 0 and <= 120).Take(50)] : [];
        var next = new Policy(p["lock"]?.GetValue<bool>() == true, (string?)p["reason"], p["tracking"]?.GetValue<bool>() == true,
            list("games_extra"), list("games_ignored"));
        lock (gate) current = next;
        try { File.WriteAllText(PolicyFile, JsonSerializer.Serialize(next)); } catch { /* still enforced in memory */ }
    }

    static Policy Load()
    {
        try { return JsonSerializer.Deserialize<Policy>(File.ReadAllText(PolicyFile)) ?? Empty; } catch { return Empty; }
    }
    static readonly Policy Empty = new(false, null, false, [], []);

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
        try { path = proc.MainModule?.FileName; description = proc.MainModule?.FileVersionInfo.FileDescription; } catch { /* elevated */ }
        var exe = Path.GetFileName(path ?? proc.ProcessName + ".exe");
        if (exe.Equals("explorer.exe", StringComparison.OrdinalIgnoreCase) || exe.Equals("LockApp.exe", StringComparison.OrdinalIgnoreCase)) return "{}";
        var name = string.IsNullOrWhiteSpace(description) ? proc.ProcessName : description.Trim();
        return new JsonObject
        {
            ["app"] = name.Length > 120 ? name[..120] : name,
            ["exe"] = exe.Length > 120 ? exe[..120] : exe,
            ["game"] = IsGame(path),
        }.ToJsonString();
    }

    // Folders where the big stores install games.
    static readonly string[] GameFolders = [@"\steamapps\common\", @"\epic games\", @"\ea games\", @"\electronic arts\", @"\ubisoft game launcher\games\",
        @"\riot games\", @"\xboxgames\", @"\gog galaxy\games\", @"\battle.net\", @"\rockstar games\", @"\windowsapps\microsoft.minecraft"];
    static readonly string[] Launchers = ["steam.exe", "steamwebhelper.exe", "epicgameslauncher.exe", "eadesktop.exe", "ubisoftconnect.exe", "riotclientservices.exe"];

    /// <summary>Three signals: installed in a game store folder, Steam says a game is running, or a full-screen 3D app.</summary>
    static bool IsGame(string? path)
    {
        var p = (path ?? "").ToLowerInvariant();
        if (Launchers.Contains(Path.GetFileName(p))) return false;
        if (GameFolders.Any(p.Contains)) return true;
        if (Registry.GetValue(@"HKEY_CURRENT_USER\Software\Valve\Steam", "RunningAppID", 0) is int appId && appId != 0) return true;
        return SHQueryUserNotificationState(out var state) == 0 && state == 3; // QUNS_RUNNING_D3D_FULL_SCREEN
    }

    [DllImport("user32.dll")] static extern bool LockWorkStation();
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
    [DllImport("shell32.dll")] static extern int SHQueryUserNotificationState(out int state);
}
