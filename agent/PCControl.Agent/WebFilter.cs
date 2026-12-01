using System.Text.RegularExpressions;
using Microsoft.Win32;

namespace PCControl.Agent;

/// <summary>
/// Blocks websites with the browsers' own enterprise policies (what schools and companies use), written by the service
/// as SYSTEM so a standard Windows account cannot undo them. Chrome, Edge and Brave pick changes up within seconds;
/// Firefox reads its policies when it starts. Only these subkeys are ever touched.
/// </summary>
public static partial class WebFilter
{
    static readonly string[] Chromium = [@"SOFTWARE\Policies\Google\Chrome", @"SOFTWARE\Policies\Microsoft\Edge", @"SOFTWARE\Policies\BraveSoftware\Brave"];
    const string Firefox = @"SOFTWARE\Policies\Mozilla\Firefox\WebsiteFilter";

    // Same rule as the server: a plain domain ("twitch.tv"), which also covers its subdomains.
    [GeneratedRegex(@"^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$")] private static partial Regex Host();

    /// <summary>mode null = no filter; "BLOCK" = block the list; "STUDY" = block everything except the allow list.</summary>
    public static void Apply(string? mode, string[] block, string[] allow)
    {
        block = [.. block.Where(d => Host().IsMatch(d)).Take(100)];
        allow = [.. allow.Where(d => Host().IsMatch(d)).Take(100)];
        string[] blocked = mode == "BLOCK" ? block : mode == "STUDY" ? ["*"] : [], allowed = mode == "STUDY" ? allow : [];
        foreach (var b in Chromium) { Write(b + @"\URLBlocklist", blocked); Write(b + @"\URLAllowlist", allowed); }
        // Firefox uses match patterns; "*.twitch.tv" also matches twitch.tv itself.
        Write(Firefox + @"\Block", mode == "STUDY" ? ["<all_urls>"] : [.. blocked.Select(d => $"*://*.{d}/*")]);
        Write(Firefox + @"\Exceptions", [.. allowed.Select(d => $"*://*.{d}/*")]);
        if (mode is null) Registry.LocalMachine.DeleteSubKeyTree(Firefox, false);
    }

    /// <summary>Replaces a policy list ("1", "2", … values); an empty list removes the key, so nothing is left behind.</summary>
    static void Write(string key, string[] values)
    {
        Registry.LocalMachine.DeleteSubKeyTree(key, false);
        if (values.Length == 0) return;
        using var k = Registry.LocalMachine.CreateSubKey(key);
        for (var i = 0; i < values.Length; i++) k.SetValue((i + 1).ToString(), values[i], RegistryValueKind.String);
    }
}
