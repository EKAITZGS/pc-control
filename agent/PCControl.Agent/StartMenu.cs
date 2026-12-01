using System.Diagnostics;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json.Nodes;

namespace PCControl.Agent;

/// <summary>
/// Opening apps = only the shortcuts already in the Start menu. The phone sends an id from the list,
/// the helper re-reads the Start menu and opens the shortcut whose id matches; never a path or command from the Internet.
/// </summary>
public static class StartMenu
{
    // Uninstallers, readmes and web links are not apps.
    static readonly string[] Skip = ["uninstall", "desinstalar", "readme", "léame", "help", "ayuda", "website", "sitio web"];
    // Windows admin/system folders: not something to open from the phone.
    static readonly string[] SkipFolders = ["Administrative Tools", "Windows Tools", "System Tools", "Accessibility", "Windows PowerShell",
        "Herramientas administrativas", "Herramientas de Windows", "Herramientas del sistema", "Accesibilidad"];

    static IEnumerable<string> Shortcuts()
    {
        var roots = new[]
        {
            Environment.GetFolderPath(Environment.SpecialFolder.CommonPrograms),
            Environment.GetFolderPath(Environment.SpecialFolder.Programs),
        };
        return roots.Where(Directory.Exists)
            .SelectMany(r => Directory.EnumerateFiles(r, "*.lnk", new EnumerationOptions { RecurseSubdirectories = true, IgnoreInaccessible = true }))
            .Where(p => !Skip.Any(s => Path.GetFileNameWithoutExtension(p).Contains(s, StringComparison.OrdinalIgnoreCase)))
            .Where(p => !SkipFolders.Any(f => p.Contains($@"\{f}\", StringComparison.OrdinalIgnoreCase)));
    }

    public static string Id(string path) => Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(path.ToLowerInvariant())))[..16];

    /// <summary>Helper mode (`shortcuts`) → [{id, name, icon}], one per name, sorted.</summary>
    public static string ListJson()
    {
        var list = new JsonArray();
        foreach (var g in Shortcuts().GroupBy(p => Path.GetFileNameWithoutExtension(p), StringComparer.OrdinalIgnoreCase).OrderBy(g => g.Key, StringComparer.CurrentCultureIgnoreCase))
        {
            var path = g.First();
            list.Add(new JsonObject { ["id"] = Id(path), ["name"] = g.Key, ["icon"] = Apps.IconPng(path) });
        }
        return list.ToJsonString();
    }

    /// <summary>Helper mode (`launch &lt;id&gt;`) → "1" if opened, "0" if no shortcut has that id.</summary>
    public static string Launch(string id)
    {
        var path = Shortcuts().FirstOrDefault(p => Id(p) == id);
        if (path is null) return "0";
        Process.Start(new ProcessStartInfo(path) { UseShellExecute = true })?.Dispose();
        return "1";
    }

    // ---------- service side ----------

    public static JsonObject List()
    {
        var json = UserSession.Run("shortcuts", TimeSpan.FromSeconds(20)).Trim();
        return new JsonObject { ["apps"] = JsonNode.Parse(json.Length > 0 ? json : "[]") };
    }

    public static JsonObject Open(string id)
    {
        if (UserSession.Run($"launch {id}", TimeSpan.FromSeconds(15)).Trim() != "1") throw new InvalidOperationException("APP_NOT_FOUND");
        return new JsonObject { ["opened"] = true };
    }
}
