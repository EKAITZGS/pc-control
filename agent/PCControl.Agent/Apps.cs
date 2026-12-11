using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;

namespace PCControl.Agent;

/// <summary>Open applications = processes that own a visible, titled, top-level window (what the taskbar shows).</summary>
public static partial class Apps
{
#if WINDOWS
    // Never closable remotely: core Windows processes and the agent itself.
    static readonly HashSet<string> Protected = new(StringComparer.OrdinalIgnoreCase)
    {
        "System", "Idle", "smss", "csrss", "wininit", "winlogon", "services", "lsass", "svchost", "dwm", "fontdrvhost",
        "LogonUI", "sihost", "ctfmon", "RuntimeBroker", "TextInputHost", "ShellExperienceHost", "StartMenuExperienceHost",
        "SearchHost", "LockApp", "PCControl.Agent",
    };
    // Closing their windows is fine, killing them is not (explorer = taskbar/desktop; the frame host holds every Store app).
    static readonly HashSet<string> NoForce = new(StringComparer.OrdinalIgnoreCase) { "explorer", "ApplicationFrameHost" };
#else
    // Linux: the desktop itself (display server, shell/panel, session, sound) and the agent. Process names are cut at 15 characters.
    static readonly HashSet<string> Protected = new(StringComparer.OrdinalIgnoreCase)
    {
        "systemd", "Xorg", "Xwayland", "dbus-daemon", "pipewire", "wireplumber", "pulseaudio", "gnome-shell", "gnome-session-b",
        "cinnamon", "cinnamon-sessio", "plasmashell", "kwin_x11", "kwin_wayland", "ksmserver", "xfwm4", "xfce4-panel",
        "xfce4-session", "xfdesktop", "mate-panel", "mate-session", "marco", "budgie-panel", "budgie-wm", "lxsession",
        "gnome-screensav", "cinnamon-screen", "PCControl.Agent", "ffmpeg",
    };
    static readonly HashSet<string> NoForce = new(StringComparer.OrdinalIgnoreCase) { "nemo-desktop", "caja" }; // they draw the desktop
#endif

#if WINDOWS
    // ---------- runs inside the user's session (helper mode) ----------

    /// <summary>`PCControl.Agent.exe apps` → JSON array printed to stdout.</summary>
    public static string ListJson()
    {
        var self = Environment.ProcessId;
        var byPid = new Dictionary<int, string>();
        EnumWindows((hwnd, _) =>
        {
            if (!IsCandidate(hwnd, out var title)) return true;
            GetWindowThreadProcessId(hwnd, out var pid);
            if (pid != self && !byPid.ContainsKey((int)pid)) byPid[(int)pid] = title;
            return true;
        }, IntPtr.Zero);

        var list = new JsonArray();
        foreach (var (pid, title) in byPid)
        {
            try
            {
                using var p = Process.GetProcessById(pid);
                if (Protected.Contains(p.ProcessName)) continue;
                string? description = null, icon = null;
                try
                {
                    var file = p.MainModule?.FileName;
                    description = p.MainModule?.FileVersionInfo.FileDescription;
                    if (file is not null) icon = IconPng(file);
                }
                catch { /* elevated or 32/64-bit mismatch */ }
                list.Add(new JsonObject
                {
                    ["pid"] = pid, ["name"] = p.ProcessName, ["title"] = title,
                    ["description"] = string.IsNullOrWhiteSpace(description) ? null : description.Trim(),
                    ["memory_bytes"] = p.WorkingSet64,
                    ["icon"] = icon,
                });
            }
            catch { /* exited meanwhile */ }
        }
        return list.ToJsonString();
    }

    /// <summary>The exe's 32×32 icon as base64 PNG (≈1–3 KB), or null.</summary>
    public static string? IconPng(string exe)
    {
        try
        {
            using var ico = System.Drawing.Icon.ExtractAssociatedIcon(exe);
            if (ico is null) return null;
            using var bmp = ico.ToBitmap();
            using var ms = new MemoryStream();
            bmp.Save(ms, System.Drawing.Imaging.ImageFormat.Png);
            return Convert.ToBase64String(ms.ToArray());
        }
        catch { return null; }
    }

    /// <summary>`PCControl.Agent.exe close &lt;pid&gt;` → posts WM_CLOSE to that process's windows (like clicking X).</summary>
    public static int PostClose(int pid)
    {
        int posted = 0;
        EnumWindows((hwnd, lParam) =>
        {
            GetWindowThreadProcessId(hwnd, out var owner);
            if (owner == pid && IsCandidate(hwnd, out _) && PostMessage(hwnd, 0x0010 /*WM_CLOSE*/, IntPtr.Zero, IntPtr.Zero)) posted++;
            return true;
        }, IntPtr.Zero);
        return posted;
    }

    static bool IsCandidate(IntPtr hwnd, out string title)
    {
        title = "";
        if (!IsWindowVisible(hwnd) || GetWindow(hwnd, 4 /*GW_OWNER*/) != IntPtr.Zero) return false;
        if ((GetWindowLongPtr(hwnd, -20 /*GWL_EXSTYLE*/).ToInt64() & 0x80 /*WS_EX_TOOLWINDOW*/) != 0) return false;
        if (DwmGetWindowAttribute(hwnd, 14 /*DWMWA_CLOAKED*/, out int cloaked, sizeof(int)) == 0 && cloaked != 0) return false; // hidden Store apps
        var sb = new StringBuilder(512);
        if (GetWindowText(hwnd, sb, sb.Capacity) == 0) return false;
        title = sb.ToString();
        return title != "Program Manager";
    }
#endif

    // ---------- runs in the service ----------

    public static JsonObject List()
    {
        var json = UserSession.Run("apps", TimeSpan.FromSeconds(10));
        return new JsonObject { ["apps"] = JsonNode.Parse(json.Trim() is { Length: > 0 } s ? s : "[]") };
    }

    public static async Task<JsonObject> CloseAsync(int pid, bool force)
    {
        Process p;
        try { p = Process.GetProcessById(pid); } catch (ArgumentException) { return new JsonObject { ["closed"] = true, ["already_closed"] = true }; }
        using (p)
        {
            // Only apps of the person at the screen; never system processes, never other sessions.
            if (!UserSession.IsOurs(p) || Protected.Contains(p.ProcessName)) throw new InvalidOperationException("APP_PROTECTED");
            if (force && NoForce.Contains(p.ProcessName)) throw new InvalidOperationException("APP_PROTECTED");
            var name = p.ProcessName;

            if (force) p.Kill();
            else
            {
                var posted = UserSession.Run($"close {pid}", TimeSpan.FromSeconds(10)).Trim();
                if (posted == "0") return new JsonObject { ["closed"] = false, ["name"] = name, ["reason"] = "NO_WINDOW" };
            }
            using var wait = new CancellationTokenSource(TimeSpan.FromSeconds(force ? 5 : 8));
            try { await p.WaitForExitAsync(wait.Token); }
            catch (OperationCanceledException) { return new JsonObject { ["closed"] = false, ["name"] = name, ["reason"] = "STILL_RUNNING" }; }
            return new JsonObject { ["closed"] = true, ["name"] = name };
        }
    }

#if WINDOWS
    delegate bool EnumWindowsProc(IntPtr hwnd, IntPtr lParam);
    [DllImport("user32.dll")] static extern bool EnumWindows(EnumWindowsProc cb, IntPtr lParam);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hwnd);
    [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr hwnd, uint cmd);
    [DllImport("user32.dll")] static extern IntPtr GetWindowLongPtr(IntPtr hwnd, int index);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr hwnd, StringBuilder text, int max);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
    [DllImport("user32.dll")] static extern bool PostMessage(IntPtr hwnd, uint msg, IntPtr w, IntPtr l);
    [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr hwnd, int attr, out int value, int size);
#endif
}
