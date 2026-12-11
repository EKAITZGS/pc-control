using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.Json.Nodes;

namespace PCControl.Agent;

/// <summary>SHOW_MESSAGE: a plain-text window on the PC's screen (thanks, a reminder…). The person just closes it.</summary>
public static class Message
{
    const string Title = "Mensaje"; // neutral on purpose: the owner chose not to name the app; never styled as a system warning
    public const int Max = 500; // same limit as the server

    /// <summary>Service side. Text already checked by the server; checked again here.</summary>
    public static JsonObject Show(string text)
    {
        text = text.Trim();
        if (text.Length is 0 or > Max) throw new InvalidOperationException("INVALID_PARAMS");
#if WINDOWS
        // Windows shows it on the user's desktop for us (as a message box), no helper needed. bWait=false: return at once.
        var session = UserSession.ActiveSessionId;
        if (session == 0xFFFFFFFF) throw new UserSession.NoUserException();
        const int MB_ICONINFORMATION = 0x40, MB_SETFOREGROUND = 0x10000, MB_TOPMOST = 0x40000;
        if (!WTSSendMessageW(IntPtr.Zero, session, Title, Title.Length * 2, text, text.Length * 2,
                MB_ICONINFORMATION | MB_SETFOREGROUND | MB_TOPMOST, 0, out _, false))
            throw new Win32Exception(Marshal.GetLastWin32Error(), "WTSSendMessage");
#else
        // Hex keeps it one plain argument, whatever the text contains.
        if (UserSession.Run($"message {Convert.ToHexString(Encoding.UTF8.GetBytes(text))}", TimeSpan.FromSeconds(15)).Trim() != "1")
            throw new InvalidOperationException("MESSAGE_FAILED");
#endif
        return new JsonObject { ["shown"] = true };
    }

#if WINDOWS
    [DllImport("wtsapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern bool WTSSendMessageW(IntPtr server, uint session, string title, int titleBytes, string message, int messageBytes,
        int style, int timeoutSeconds, out int response, bool wait);
#else
    /// <summary>Helper (`message &lt;hex&gt;`, as the user): the first dialog tool this desktop has → "1", or "0" if none.</summary>
    public static string Helper(string hex)
    {
        string text;
        try { text = Encoding.UTF8.GetString(Convert.FromHexString(hex)).Trim(); } catch (FormatException) { return "0"; }
        if (text.Length is 0 or > Max) return "0";
        // GNOME/Cinnamon/MATE/Xfce have zenity, KDE kdialog; xmessage is in plain X11; a notification as a last resort.
        if (Linux.Sys.Which("zenity") is { } z) Linux.Sys.Detach(z, "--info", "--no-markup", "--title", Title, "--text", text);
        else if (Linux.Sys.Which("kdialog") is { } k) Linux.Sys.Detach(k, "--title", Title, "--msgbox", text);
        else if (Linux.Sys.Which("xmessage") is { } x) Linux.Sys.Detach(x, "-center", "-title", Title, text);
        else if (Linux.Sys.Which("notify-send") is { } n) Linux.Sys.Detach(n, "-u", "critical", Title, text);
        else return "0";
        return "1";
    }
#endif
}
