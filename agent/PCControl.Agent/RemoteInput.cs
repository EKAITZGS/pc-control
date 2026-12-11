using System.Text;
using System.Text.Json.Nodes;
#if WINDOWS
using System.Runtime.InteropServices;
#endif

namespace PCControl.Agent;

/// <summary>Remote control: injects the mouse/keyboard the operator sends over the live channel into the signed-in
/// user's session. SendInput only reaches the caller's desktop, so a helper runs as that user (like the screen helper)
/// and the service (SYSTEM) feeds it events over its stdin. The helper stops on its own after a short idle or when the
/// live connection drops. Coordinates are normalized 0..1 of the streamed frame, which is the whole primary monitor.</summary>
public static class RemoteInput
{
#if WINDOWS
    static readonly Lock Gate = new();
    static UserSession.Interactive? _helper;
    static Timer? _idle;

    /// <summary>Service side: feed a batch of events (a JSON array) to the control helper, starting it if needed.</summary>
    public static void Send(JsonArray events)
    {
        lock (Gate)
        {
            _helper ??= Open();
            if (_helper is null) return; // nobody signed in
            _idle!.Change(TimeSpan.FromSeconds(10), Timeout.InfiniteTimeSpan);
            var sb = new StringBuilder();
            foreach (var e in events) if (e is not null) sb.Append(e.ToJsonString()).Append('\n');
            try { _helper.Write(sb.ToString()); }
            catch { StopLocked(); } // helper gone (user logged off, or it died): the next batch restarts it
        }
    }

    static UserSession.Interactive? Open()
    {
        try
        {
            var h = UserSession.StartInteractive("control");
            _idle = new Timer(_ => Stop(), null, TimeSpan.FromSeconds(10), Timeout.InfiniteTimeSpan);
            return h;
        }
        catch (UserSession.NoUserException) { return null; }
    }

    public static void Stop() { lock (Gate) StopLocked(); }
    static void StopLocked() { _idle?.Dispose(); _idle = null; _helper?.Dispose(); _helper = null; }

    /// <summary>User-session side (`control`): one event per line from stdin, injected with SendInput.</summary>
    public static int RunHelper()
    {
        SetProcessDpiAwarenessContext(-4); // same real-pixel space as the screen capture
        for (string? line; (line = Console.In.ReadLine()) is not null;)
            try { Inject(JsonNode.Parse(line)!.AsObject()); } catch { /* skip one bad event, keep going */ }
        return 0;
    }

    static void Inject(JsonObject e)
    {
        switch ((string?)e["t"])
        {
            case "m": Mouse(0, Norm(e["x"]), Norm(e["y"]), 0); break;
            case "b":
                int b = (int?)e["b"] ?? 0; bool down = (bool?)e["down"] == true;
                uint f = b switch { 1 => down ? 0x0008u : 0x0010u, 2 => down ? 0x0020u : 0x0040u, _ => down ? 0x0002u : 0x0004u };
                Mouse(f, Norm(e["x"]), Norm(e["y"]), 0);
                break;
            case "w": Mouse(0x0800 /*WHEEL*/, -1, -1, (int?)e["d"] ?? 0); break;
            case "k": Key((ushort)((int?)e["vk"] ?? 0), (bool?)e["down"] == true); break;
            case "c": foreach (var ch in (string?)e["c"] ?? "") Unicode(ch); break;
        }
    }

    static double Norm(JsonNode? n) => n is null ? -1 : Math.Clamp((double)n, 0, 1);

    static void Mouse(uint flags, double x, double y, int data)
    {
        var inp = new INPUT { type = 0 /*MOUSE*/ };
        if (x >= 0) { flags |= 0x0001 /*MOVE*/ | 0x8000 /*ABSOLUTE*/; inp.u.mi.dx = (int)Math.Round(x * 65535); inp.u.mi.dy = (int)Math.Round(y * 65535); }
        inp.u.mi.dwFlags = flags; inp.u.mi.mouseData = (uint)data;
        SendInput(1, [inp], Marshal.SizeOf<INPUT>());
    }

    static void Key(ushort vk, bool down)
    {
        if (vk == 0) return;
        var inp = new INPUT { type = 1 /*KEYBOARD*/ };
        inp.u.ki.wVk = vk; inp.u.ki.dwFlags = down ? 0u : 0x0002 /*KEYUP*/;
        SendInput(1, [inp], Marshal.SizeOf<INPUT>());
    }

    static void Unicode(char ch)
    {
        foreach (var down in (bool[])[true, false])
        {
            var inp = new INPUT { type = 1 };
            inp.u.ki.wScan = ch; inp.u.ki.dwFlags = 0x0004 /*UNICODE*/ | (down ? 0u : 0x0002u);
            SendInput(1, [inp], Marshal.SizeOf<INPUT>());
        }
    }

    [StructLayout(LayoutKind.Sequential)] struct MOUSEINPUT { public int dx, dy; public uint mouseData, dwFlags, time; public IntPtr dwExtraInfo; }
    [StructLayout(LayoutKind.Sequential)] struct KEYBDINPUT { public ushort wVk, wScan; public uint dwFlags, time; public IntPtr dwExtraInfo; }
    [StructLayout(LayoutKind.Explicit)] struct InputUnion { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }
    [StructLayout(LayoutKind.Sequential)] struct INPUT { public uint type; public InputUnion u; }

    [DllImport("user32.dll", SetLastError = true)] static extern uint SendInput(uint n, INPUT[] inputs, int size);
    [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(nint value);
#else
    // Linux control is a follow-up; the live view still works. Keep the call site simple.
    public static void Send(JsonArray events) { }
    public static void Stop() { }
#endif
}
