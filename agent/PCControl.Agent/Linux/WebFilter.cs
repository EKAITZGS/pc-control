using System.Text.Json.Nodes;
using System.Text.RegularExpressions;

namespace PCControl.Agent;

/// <summary>
/// Linux: blocks websites with the browsers' own enterprise policies, as on Windows: JSON files under /etc that only root
/// can change. Chrome, Edge, Brave and Chromium pick changes up within seconds; Firefox reads its policies when it starts.
/// Only our own file is written in the Chromium folders; in Firefox's shared policies.json only WebsiteFilter is touched.
/// </summary>
public static partial class WebFilter
{
    static readonly string[] Chromium = ["/etc/opt/chrome/policies/managed", "/etc/opt/edge/policies/managed", "/etc/brave/policies/managed",
        "/etc/chromium/policies/managed", "/etc/chromium-browser/policies/managed"];
    const string OurFile = "pccontrol.json", Firefox = "/etc/firefox/policies/policies.json";

    // Same rule as the server: a plain domain ("twitch.tv"), which also covers its subdomains.
    [GeneratedRegex(@"^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$")] private static partial Regex Host();

    /// <summary>mode null = no filter; "BLOCK" = block the list; "STUDY" = block everything except the allow list.</summary>
    public static void Apply(string? mode, string[] block, string[] allow)
    {
        block = [.. block.Where(d => Host().IsMatch(d)).Take(100)];
        allow = [.. allow.Where(d => Host().IsMatch(d)).Take(100)];
        string[] blocked = mode == "BLOCK" ? block : mode == "STUDY" ? ["*"] : [], allowed = mode == "STUDY" ? allow : [];
        foreach (var dir in Chromium)
        {
            var file = Path.Combine(dir, OurFile);
            if (mode is null) { File.Delete(file); continue; }
            Directory.CreateDirectory(dir); // also for a browser installed later
            File.WriteAllText(file, new JsonObject { ["URLBlocklist"] = List(blocked), ["URLAllowlist"] = List(allowed) }.ToJsonString());
        }
        Directory.CreateDirectory(Path.GetDirectoryName(Firefox)!);
        File.WriteAllText(Firefox, FirefoxPolicies(File.Exists(Firefox) ? File.ReadAllText(Firefox) : null, mode, blocked, allowed)
            ?? throw new InvalidOperationException("Firefox policies.json is not valid JSON"));
    }

    /// <summary>The policies.json text with our WebsiteFilter set (or removed when mode is null); null if the existing file is broken.</summary>
    public static string? FirefoxPolicies(string? existing, string? mode, string[] blocked, string[] allowed)
    {
        JsonObject root;
        try { root = existing is null ? [] : JsonNode.Parse(existing)?.AsObject() ?? []; } catch { return null; }
        var policies = root["policies"] as JsonObject ?? [];
        root["policies"] = policies;
        policies.Remove("WebsiteFilter");
        if (mode is not null) // match patterns; "*.twitch.tv" also matches twitch.tv itself
            policies["WebsiteFilter"] = new JsonObject
            {
                ["Block"] = List(mode == "STUDY" ? ["<all_urls>"] : [.. blocked.Select(d => $"*://*.{d}/*")]),
                ["Exceptions"] = List([.. allowed.Select(d => $"*://*.{d}/*")]),
            };
        return root.ToJsonString(new() { WriteIndented = true });
    }

    static JsonArray List(string[] values) => [.. values.Select(v => (JsonNode)v)];
}
