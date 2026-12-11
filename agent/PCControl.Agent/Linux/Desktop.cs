namespace PCControl.Agent.Linux;

/// <summary>The apps menu of any Linux desktop: the .desktop files of the freedesktop.org standard, and their icons.
/// Helper side (runs as the user, so their own ~/.local apps count too).</summary>
public static class Desktop
{
    public sealed record Entry(string Path, string Name, string? Exe, string? Icon, string? WmClass, string[] Categories);

    static IEnumerable<string> DataDirs()
    {
        var home = Environment.GetEnvironmentVariable("HOME");
        if (home is { Length: > 0 }) yield return System.IO.Path.Combine(home, ".local/share");
        foreach (var d in (Environment.GetEnvironmentVariable("XDG_DATA_DIRS") is { Length: > 0 } x ? x : "/usr/local/share:/usr/share").Split(':'))
            yield return d;
        yield return "/var/lib/flatpak/exports/share";
        yield return "/var/lib/snapd/desktop";
    }

    /// <summary>Visible apps, the first file of each desktop id winning (a user's copy hides the system one, as menus do).</summary>
    public static List<Entry> Apps()
    {
        var byId = new Dictionary<string, Entry?>();
        foreach (var dir in DataDirs().Distinct().Select(d => System.IO.Path.Combine(d, "applications")).Where(Directory.Exists))
            foreach (var f in Directory.EnumerateFiles(dir, "*.desktop", new EnumerationOptions { RecurseSubdirectories = true, IgnoreInaccessible = true }))
            {
                var id = System.IO.Path.GetRelativePath(dir, f).Replace('/', '-');
                if (byId.ContainsKey(id)) continue;
                try { byId[id] = Parse(f, File.ReadAllText(f)); } catch { byId[id] = null; }
            }
        return [.. byId.Values.OfType<Entry>()];
    }

    /// <summary>A shown application entry, or null (hidden, a link, a terminal-only tool, a settings panel).</summary>
    public static Entry? Parse(string path, string text)
    {
        var lang = (Environment.GetEnvironmentVariable("LANG") ?? "").Split('_', '.')[0];
        var keys = new Dictionary<string, string>();
        var inMain = false;
        foreach (var raw in text.Split('\n'))
        {
            var line = raw.Trim();
            if (line.StartsWith('[')) { inMain = line == "[Desktop Entry]"; continue; }
            var i = line.IndexOf('=');
            if (inMain && i > 0 && !line.StartsWith('#')) keys.TryAdd(line[..i].Trim(), line[(i + 1)..].Trim());
        }
        string? get(string k) => keys.TryGetValue(k, out var v) && v.Length > 0 ? v : null;
        if (get("Type") != "Application" || get("NoDisplay") == "true" || get("Hidden") == "true" || get("Terminal") == "true") return null;
        var categories = (get("Categories") ?? "").Split(';', StringSplitOptions.RemoveEmptyEntries);
        if (categories.Contains("Settings") && !categories.Contains("Utility")) return null;
        var name = get($"Name[{lang}]") ?? get("Name");
        if (name is null) return null;
        return new(path, name, ExeOf(get("Exec")), get("Icon"), get("StartupWMClass"), categories);
    }

    /// <summary>The program an Exec line runs, by file name ("env A=b /usr/bin/foo %U" → "foo"); null for flatpak/snap wrappers.</summary>
    public static string? ExeOf(string? exec)
    {
        if (exec is null) return null;
        var parts = exec.Split(' ', StringSplitOptions.RemoveEmptyEntries).Select(p => p.Trim('"')).ToList();
        while (parts.Count > 0 && (parts[0] == "env" || parts[0].Contains('='))) parts.RemoveAt(0);
        if (parts.Count == 0) return null;
        var exe = System.IO.Path.GetFileName(parts[0]);
        return exe is "flatpak" or "snap" ? null : exe;
    }

    static readonly string[] Sizes = ["32x32", "48x48", "24x24", "64x64", "96x96", "128x128"];
    const int MaxIconBytes = 12_000; // the whole list must fit one 256 KB message

    /// <summary>A small PNG of the icon as base64, or null (only SVG, too big, or not found).</summary>
    public static string? IconPng(string? icon)
    {
        if (icon is null) return null;
        try
        {
            if (icon.StartsWith('/')) return Small(icon);
            var bases = DataDirs().Distinct().Select(d => System.IO.Path.Combine(d, "icons")).Where(Directory.Exists).ToList();
            foreach (var size in Sizes)
                foreach (var b in bases)
                    foreach (var theme in Directory.EnumerateDirectories(b).OrderBy(t => !t.EndsWith("/hicolor")))
                        if (Small(System.IO.Path.Combine(theme, size, "apps", icon + ".png")) is { } png) return png;
            return Small($"/usr/share/pixmaps/{icon}.png");
        }
        catch { return null; }
    }

    static string? Small(string png)
    {
        var f = new FileInfo(png);
        return f.Exists && f.Extension == ".png" && f.Length <= MaxIconBytes ? Convert.ToBase64String(File.ReadAllBytes(png)) : null;
    }

    /// <summary>The menu entry for a running program (by its file name or window class), for a friendly name and icon.</summary>
    public static Entry? ForExe(List<Entry> apps, string exe, string? wmClass = null) =>
        apps.FirstOrDefault(a => a.Exe == exe) ?? apps.FirstOrDefault(a => wmClass is not null && string.Equals(a.WmClass, wmClass, StringComparison.OrdinalIgnoreCase));
}
