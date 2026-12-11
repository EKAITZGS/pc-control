using System.Runtime.InteropServices;
using System.Text;

namespace PCControl.Agent.Linux;

/// <summary>
/// The few X11 window-manager properties the helpers need (EWMH: window list, owner pid, title, active window) and the
/// polite close request, through libX11 itself. Helper side only (runs as the user, with their DISPLAY).
/// null from Open() = no X11 display (a Wayland-only desktop or no desktop at all).
/// </summary>
public sealed class X11 : IDisposable
{
    readonly IntPtr display;
    readonly ulong root;

    X11(IntPtr display) { this.display = display; root = XDefaultRootWindow(display); }

    public static X11? Open()
    {
        if (Environment.GetEnvironmentVariable("DISPLAY") is not { Length: > 0 }) return null;
        try
        {
            XSetErrorHandler(IgnoreErrors); // the default handler exits the process on a window that just closed
            var d = XOpenDisplay(IntPtr.Zero);
            return d == IntPtr.Zero ? null : new X11(d);
        }
        catch (DllNotFoundException) { return null; }
    }

    /// <summary>Top-level app windows in stacking order, without panels, docks and the desktop.</summary>
    public IEnumerable<ulong> AppWindows()
    {
        foreach (var w in Longs(root, "_NET_CLIENT_LIST", 33 /*XA_WINDOW*/))
        {
            var types = Longs(w, "_NET_WM_WINDOW_TYPE", 4 /*XA_ATOM*/);
            if (types.Length > 0 && !types.Contains(Atom("_NET_WM_WINDOW_TYPE_NORMAL")) && !types.Contains(Atom("_NET_WM_WINDOW_TYPE_DIALOG"))) continue;
            if (Longs(w, "_NET_WM_STATE", 4).Contains(Atom("_NET_WM_STATE_SKIP_TASKBAR"))) continue;
            yield return w;
        }
    }

    public ulong? Active() => Longs(root, "_NET_ACTIVE_WINDOW", 33) is [var w, ..] && w != 0 ? w : null;

    public int? Pid(ulong w) => Longs(w, "_NET_WM_PID", 6 /*XA_CARDINAL*/) is [var p, ..] && p > 0 ? (int)p : null;

    public string Title(ulong w)
    {
        var t = Bytes(w, "_NET_WM_NAME", Atom("UTF8_STRING"));
        return t.Length > 0 ? Encoding.UTF8.GetString(t) : Encoding.Latin1.GetString(Bytes(w, "WM_NAME", 31 /*XA_STRING*/));
    }

    /// <summary>Asks the window manager to close it, like clicking its X (_NET_CLOSE_WINDOW).</summary>
    public unsafe void Close(ulong w)
    {
        var ev = stackalloc byte[192]; // XEvent; XClientMessageEvent on 64-bit Linux:
        new Span<byte>(ev, 192).Clear();
        *(int*)ev = 33;                                       // type = ClientMessage
        *(int*)(ev + 16) = 1;                                 // send_event
        *(IntPtr*)(ev + 24) = display;
        *(ulong*)(ev + 32) = w;                               // window
        *(ulong*)(ev + 40) = Atom("_NET_CLOSE_WINDOW");      // message_type
        *(int*)(ev + 48) = 32;                                // format
        *(long*)(ev + 64) = 2;                                // data.l[1]: source = pager (a user action)
        XSendEvent(display, root, 0, (1L << 20) | (1L << 19) /*SubstructureRedirect|Notify*/, ev);
        XFlush(display);
    }

    public void Dispose() => XCloseDisplay(display);

    readonly Dictionary<string, ulong> atoms = [];
    ulong Atom(string name) => atoms.TryGetValue(name, out var a) ? a : atoms[name] = XInternAtom(display, name, 0);

    ulong[] Longs(ulong w, string prop, ulong type)
    {
        if (XGetWindowProperty(display, w, Atom(prop), 0, 4096, 0, type, out _, out var format, out var n, out _, out var data) != 0 || data == IntPtr.Zero) return [];
        try
        {
            if (format != 32) return [];
            var r = new ulong[n];
            for (var i = 0; i < (int)n; i++) r[i] = (ulong)Marshal.ReadInt64(data, i * 8); // format 32 = C longs
            return r;
        }
        finally { XFree(data); }
    }

    byte[] Bytes(ulong w, string prop, ulong type)
    {
        if (XGetWindowProperty(display, w, Atom(prop), 0, 1024, 0, type, out _, out var format, out var n, out _, out var data) != 0 || data == IntPtr.Zero) return [];
        try
        {
            if (format != 8) return [];
            var r = new byte[n];
            Marshal.Copy(data, r, 0, (int)n);
            return r;
        }
        finally { XFree(data); }
    }

    delegate int ErrorHandler(IntPtr display, IntPtr error);
    static readonly ErrorHandler IgnoreErrors = (_, _) => 0; // static: must outlive every call into Xlib

    [DllImport("libX11.so.6")] static extern IntPtr XOpenDisplay(IntPtr name);
    [DllImport("libX11.so.6")] static extern int XCloseDisplay(IntPtr display);
    [DllImport("libX11.so.6")] static extern ulong XDefaultRootWindow(IntPtr display);
    [DllImport("libX11.so.6")] static extern ulong XInternAtom(IntPtr display, string name, int onlyIfExists);
    [DllImport("libX11.so.6")] static extern int XGetWindowProperty(IntPtr display, ulong w, ulong property, long offset, long length, int delete,
        ulong reqType, out ulong actualType, out int actualFormat, out ulong nitems, out ulong bytesAfter, out IntPtr prop);
    [DllImport("libX11.so.6")] static extern int XFree(IntPtr data);
    [DllImport("libX11.so.6")] static extern unsafe int XSendEvent(IntPtr display, ulong w, int propagate, long mask, byte* ev);
    [DllImport("libX11.so.6")] static extern int XFlush(IntPtr display);
    [DllImport("libX11.so.6")] static extern IntPtr XSetErrorHandler(ErrorHandler handler);
}
