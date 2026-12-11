using System.Text.Json.Nodes;

namespace PCControl.Agent.Linux;

/// <summary>`PCControl.Agent selftest` on Linux: the parsers, without a desktop to read.</summary>
public static class SelfTest
{
    static void Is(bool ok, string what) { if (!ok) throw new Exception($"Linux self-test failed: {what}"); }

    public static void Run()
    {
        // .desktop entries
        Environment.SetEnvironmentVariable("LANG", "es_ES.UTF-8");
        var e = Desktop.Parse("/x/firefox.desktop", "[Desktop Entry]\nType=Application\nName=Firefox Web Browser\nName[es]=Navegador Firefox\nExec=env MOZ_X=1 /usr/lib/firefox/firefox %u\nIcon=firefox\nCategories=Network;WebBrowser;\n[Desktop Action new]\nName=New window\n");
        Is(e is { Name: "Navegador Firefox", Exe: "firefox", Icon: "firefox" } && e.Categories.Contains("WebBrowser"), "desktop entry");
        Is(Desktop.Parse("/x/a.desktop", "[Desktop Entry]\nType=Application\nName=A\nNoDisplay=true\n") is null, "hidden entry");
        Is(Desktop.Parse("/x/a.desktop", "[Desktop Entry]\nType=Link\nName=A\n") is null, "link entry");
        Is(Desktop.ExeOf("flatpak run org.gimp.GIMP") is null && Desktop.ExeOf("/usr/bin/gimp-2.10 %U") == "gimp-2.10", "exec of wrappers");

        // GDM: Wayland off once, keeping the rest
        Is(Service.DisableWayland("[daemon]\n#WaylandEnable=false\n") == "[daemon]\nWaylandEnable=false\n", "uncomment WaylandEnable");
        Is(Service.DisableWayland("[daemon]\nAutomaticLogin=x\n") == "[daemon]\nWaylandEnable=false\nAutomaticLogin=x\n", "add under [daemon]");
        Is(Service.DisableWayland("[daemon]\nWaylandEnable=false\n") is null, "already off");

        // CPU and screenshot size
        Is(Machine.ParseStat("cpu  100 0 50 800 50 0 0 0 0 0") == (850, 1000), "/proc/stat");
        Is(ScreenCapture.JpegSize([0xFF, 0xD8, 0xFF, 0xE0, 0, 4, 0, 0, 0xFF, 0xC0, 0, 17, 8, 0x03, 0x84, 0x06, 0x40, 3]) == (1600, 900), "JPEG size");

        // H.264 access units split at each delimiter, which is dropped
        byte[] aud = [0, 0, 0, 1, 9, 0xF0], sps = [0, 0, 0, 1, 0x67, 1, 2], idr = [0, 0, 1, 0x65, 7, 7], p = [0, 0, 0, 1, 0x41, 5];
        var units = LiveVideo.AccessUnits(new MemoryStream([.. aud, .. sps, .. idr, .. aud, .. p, .. aud])).ToList();
        Is(units.Count == 2 && units[0].SequenceEqual([.. sps, .. idr]) && units[1].SequenceEqual(p) && LiveVideo.HasNal(units[0], 5), "access units");

        // Firefox policies: ours set and removed, the rest kept
        var on = WebFilter.FirefoxPolicies("{\"policies\":{\"DisableTelemetry\":true}}", "BLOCK", ["twitch.tv"], [])!;
        Is(JsonNode.Parse(on)!["policies"]!["WebsiteFilter"]!["Block"]![0]!.GetValue<string>() == "*://*.twitch.tv/*" && on.Contains("DisableTelemetry"), "firefox block");
        var off = WebFilter.FirefoxPolicies(on, null, [], [])!;
        Is(!off.Contains("WebsiteFilter") && off.Contains("DisableTelemetry"), "firefox off");
        Is(WebFilter.FirefoxPolicies("{broken", "BLOCK", [], []) is null, "broken policies.json untouched");
        Console.WriteLine("Linux self-test OK");
    }
}
