using System.Diagnostics;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json.Nodes;
using PCControl.Agent.Linux;

namespace PCControl.Agent;

/// <summary>
/// Linux side of StartMenu: opening apps = only the entries already in the desktop's apps menu. The phone sends an id
/// from the list, the helper re-reads the menu and opens the entry whose id matches; never a path or command from the Internet.
/// </summary>
public static class StartMenu
{
    static readonly string[] Skip = ["uninstall", "desinstalar", "readme", "léame", "help", "ayuda", "website", "sitio web"];
    const int IconBudget = 150_000; // base64 bytes of icons in one list; the rest go without

    static IEnumerable<Desktop.Entry> Shortcuts() =>
        Desktop.Apps().Where(a => !Skip.Any(s => a.Name.Contains(s, StringComparison.OrdinalIgnoreCase)));

    public static string Id(string path) => Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(path.ToLowerInvariant())))[..16];

    /// <summary>Helper mode (`shortcuts`) → [{id, name, icon}], one per name, sorted.</summary>
    public static string ListJson()
    {
        var list = new JsonArray();
        var budget = IconBudget;
        foreach (var g in Shortcuts().GroupBy(a => a.Name, StringComparer.OrdinalIgnoreCase).OrderBy(g => g.Key, StringComparer.CurrentCultureIgnoreCase))
        {
            var app = g.First();
            var icon = budget > 0 ? Desktop.IconPng(app.Icon) : null;
            budget -= icon?.Length ?? 0;
            list.Add(new JsonObject { ["id"] = Id(app.Path), ["name"] = g.Key, ["icon"] = icon });
        }
        return list.ToJsonString();
    }

    /// <summary>Helper mode (`launch &lt;id&gt;`) → "1" if opened, "0" if no entry has that id.</summary>
    public static string Launch(string id)
    {
        var app = Shortcuts().FirstOrDefault(a => Id(a.Path) == id);
        if (app is null) return "0";
        // gio (GLib, on every GTK desktop) runs the entry the way the menu does; gtk-launch takes its desktop id.
        if (Sys.Which("gio") is { } gio) Sys.Detach(gio, "launch", app.Path);
        else Sys.Detach("gtk-launch", Path.GetFileName(app.Path));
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
