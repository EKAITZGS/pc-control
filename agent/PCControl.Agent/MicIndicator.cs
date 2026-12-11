using System.Runtime.InteropServices;

namespace PCControl.Agent;

/// <summary>
/// While the microphone is being streamed, a red banner at the top of the PC's screen says so, so no one near the
/// computer is recorded without knowing. It runs in the user's session (inside the live helper). Topmost, click-through
/// and never focused, and it re-asserts topmost every second so a fullscreen app cannot bury it. It lives as long as the
/// helper process does: when the mic is turned off the service kills the helper and the banner goes with it.
/// </summary>
public static unsafe class MicIndicator
{
    const string Text = "  ●  Micrófono en directo — este equipo está transmitiendo el sonido del micrófono  ";

    /// <summary>Fire-and-forget: shows the banner on its own UI thread. Never returns an error (the mic still streams).</summary>
    public static void Show()
    {
        var t = new Thread(() => { try { Run(); } catch { /* no desktop, or GDI failed: the stream goes on without the banner */ } })
        { IsBackground = true, Name = "mic-banner" };
        t.SetApartmentState(ApartmentState.STA);
        t.Start();
    }

    static void Run()
    {
        var wndProc = new WndProc(Proc);
        _proc = wndProc; // keep the delegate alive for the window's lifetime
        var cls = new WNDCLASS
        {
            lpfnWndProc = Marshal.GetFunctionPointerForDelegate(wndProc),
            hInstance = GetModuleHandle(null),
            lpszClassName = "PCControlMicBanner",
            hbrBackground = IntPtr.Zero,
        };
        RegisterClass(ref cls);

        int sw = GetSystemMetrics(0);
        const int w = 560, h = 40;
        // WS_EX: TOPMOST | TOOLWINDOW (no taskbar button) | NOACTIVATE (never steals focus) | LAYERED (alpha) | TRANSPARENT (click-through)
        var hwnd = CreateWindowEx(0x8 | 0x80 | 0x8000000 | 0x80000 | 0x20, cls.lpszClassName, "", unchecked((int)0x80000000) /*WS_POPUP*/,
            (sw - w) / 2, 10, w, h, IntPtr.Zero, IntPtr.Zero, cls.hInstance, IntPtr.Zero);
        if (hwnd == IntPtr.Zero) return;
        SetLayeredWindowAttributes(hwnd, 0, 235, 2 /*LWA_ALPHA*/);
        ShowWindow(hwnd, 8 /*SW_SHOWNA: show without activating*/);
        SetTimer(hwnd, 1, 1000, IntPtr.Zero); // keep it on top of any fullscreen app

        while (GetMessage(out var msg, IntPtr.Zero, 0, 0) > 0) { TranslateMessage(ref msg); DispatchMessage(ref msg); }
    }

    static WndProc? _proc;

    static IntPtr Proc(IntPtr hwnd, uint msg, IntPtr wParam, IntPtr lParam)
    {
        switch (msg)
        {
            case 0x000F: // WM_PAINT
                Paint(hwnd);
                return IntPtr.Zero;
            case 0x0113: // WM_TIMER: re-assert topmost (SWP_NOMOVE|NOSIZE|NOACTIVATE)
                SetWindowPos(hwnd, new IntPtr(-1) /*HWND_TOPMOST*/, 0, 0, 0, 0, 0x1 | 0x2 | 0x10);
                return IntPtr.Zero;
            case 0x0002: // WM_DESTROY
                PostQuitMessage(0);
                return IntPtr.Zero;
        }
        return DefWindowProc(hwnd, msg, wParam, lParam);
    }

    static void Paint(IntPtr hwnd)
    {
        var dc = BeginPaint(hwnd, out var ps);
        GetClientRect(hwnd, out var rc);
        var bg = CreateSolidBrush(0x00282CDC); // BGR: a strong red
        FillRect(dc, ref rc, bg);
        DeleteObject(bg);
        var font = CreateFont(-20, 0, 0, 0, 700 /*bold*/, 0, 0, 0, 1 /*DEFAULT_CHARSET*/, 0, 0, 5 /*CLEARTYPE*/, 0, "Segoe UI");
        var oldFont = SelectObject(dc, font);
        SetBkMode(dc, 1 /*TRANSPARENT*/);
        SetTextColor(dc, 0x00FFFFFF);
        DrawText(dc, Text, -1, ref rc, 0x1 /*DT_CENTER*/ | 0x4 /*DT_VCENTER*/ | 0x20 /*DT_SINGLELINE*/);
        SelectObject(dc, oldFont);
        DeleteObject(font);
        EndPaint(hwnd, ref ps);
    }

    delegate IntPtr WndProc(IntPtr hwnd, uint msg, IntPtr wParam, IntPtr lParam);

    [StructLayout(LayoutKind.Sequential)]
    struct WNDCLASS { public uint style; public IntPtr lpfnWndProc; public int cbClsExtra, cbWndExtra; public IntPtr hInstance, hIcon, hCursor, hbrBackground; [MarshalAs(UnmanagedType.LPWStr)] public string? lpszMenuName; [MarshalAs(UnmanagedType.LPWStr)] public string lpszClassName; }
    [StructLayout(LayoutKind.Sequential)]
    struct MSG { public IntPtr hwnd; public uint message; public IntPtr wParam, lParam; public uint time; public int ptX, ptY; }
    [StructLayout(LayoutKind.Sequential)]
    struct RECT { public int left, top, right, bottom; }
    [StructLayout(LayoutKind.Sequential)]
    struct PAINTSTRUCT { public IntPtr hdc; public int fErase; public RECT rcPaint; public int fRestore, fIncUpdate; public long r1, r2, r3, r4; }

    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern ushort RegisterClass(ref WNDCLASS c);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr CreateWindowEx(int exStyle, string cls, string name, int style, int x, int y, int w, int h, IntPtr parent, IntPtr menu, IntPtr inst, IntPtr p);
    [DllImport("user32.dll")] static extern bool SetLayeredWindowAttributes(IntPtr hwnd, uint key, byte alpha, int flags);
    [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr hwnd, int cmd);
    [DllImport("user32.dll")] static extern IntPtr SetTimer(IntPtr hwnd, IntPtr id, uint ms, IntPtr proc);
    [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr hwnd, IntPtr after, int x, int y, int w, int h, uint flags);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetMessage(out MSG msg, IntPtr hwnd, uint min, uint max);
    [DllImport("user32.dll")] static extern bool TranslateMessage(ref MSG msg);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr DispatchMessage(ref MSG msg);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr DefWindowProc(IntPtr hwnd, uint msg, IntPtr wParam, IntPtr lParam);
    [DllImport("user32.dll")] static extern void PostQuitMessage(int code);
    [DllImport("user32.dll")] static extern IntPtr BeginPaint(IntPtr hwnd, out PAINTSTRUCT ps);
    [DllImport("user32.dll")] static extern bool EndPaint(IntPtr hwnd, ref PAINTSTRUCT ps);
    [DllImport("user32.dll")] static extern bool GetClientRect(IntPtr hwnd, out RECT rc);
    [DllImport("user32.dll")] static extern int FillRect(IntPtr dc, ref RECT rc, IntPtr brush);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int DrawText(IntPtr dc, string text, int len, ref RECT rc, uint format);
    [DllImport("user32.dll")] static extern int GetSystemMetrics(int i);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern IntPtr GetModuleHandle(string? name);
    [DllImport("gdi32.dll")] static extern IntPtr CreateSolidBrush(uint color);
    [DllImport("gdi32.dll")] static extern IntPtr SelectObject(IntPtr dc, IntPtr obj);
    [DllImport("gdi32.dll")] static extern bool DeleteObject(IntPtr obj);
    [DllImport("gdi32.dll")] static extern int SetBkMode(IntPtr dc, int mode);
    [DllImport("gdi32.dll")] static extern uint SetTextColor(IntPtr dc, uint color);
    [DllImport("gdi32.dll", CharSet = CharSet.Unicode)] static extern IntPtr CreateFont(int h, int w, int esc, int orient, int weight, uint italic, uint underline, uint strike, uint charset, uint outPrec, uint clipPrec, uint quality, uint pitch, string face);
}
