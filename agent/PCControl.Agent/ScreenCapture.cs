using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;
using System.Text.Json.Nodes;

namespace PCControl.Agent;

/// <summary>View-only screenshot of the main monitor. Nothing here sends input to the PC.</summary>
public static class ScreenCapture
{
    const int MaxBytes = 180_000; // base64 (+33 %) must fit the 256 KB protocol message

    /// <summary>Helper mode (`PCControl.Agent.exe screen`, inside the user's session) → {"image": base64 JPEG, "width", "height"}.</summary>
    public static string CaptureJson()
    {
        SetProcessDpiAwarenessContext(-4); // PER_MONITOR_AWARE_V2: real pixels, not a 100 %-scaled crop
        int w = GetSystemMetrics(0 /*SM_CXSCREEN*/), h = GetSystemMetrics(1 /*SM_CYSCREEN*/);
        using var full = new Bitmap(w, h);
        using (var g = Graphics.FromImage(full)) g.CopyFromScreen(0, 0, 0, 0, full.Size); // throws on the lock screen

        var jpeg = ImageCodecInfo.GetImageEncoders().First(c => c.FormatID == ImageFormat.Jpeg.Guid);
        byte[] bytes = []; int sw = 0, sh = 0;
        foreach (var (maxW, quality) in new[] { (1600, 60L), (1280, 50L), (1024, 40L) })
        {
            var scale = Math.Min(1.0, (double)maxW / w);
            sw = (int)(w * scale); sh = (int)(h * scale);
            using var small = new Bitmap(sw, sh);
            using (var g = Graphics.FromImage(small)) { g.InterpolationMode = InterpolationMode.HighQualityBicubic; g.DrawImage(full, 0, 0, sw, sh); }
            using var ms = new MemoryStream();
            using var prm = new EncoderParameters(1);
            prm.Param[0] = new EncoderParameter(Encoder.Quality, quality);
            small.Save(ms, jpeg, prm);
            bytes = ms.ToArray();
            if (bytes.Length <= MaxBytes) break;
        }
        if (bytes.Length > MaxBytes) throw new InvalidOperationException("SCREEN_TOO_LARGE");
        return new JsonObject { ["image"] = Convert.ToBase64String(bytes), ["width"] = sw, ["height"] = sh }.ToJsonString();
    }

    /// <summary>Service side.</summary>
    public static JsonObject Take()
    {
        var json = UserSession.Run("screen", TimeSpan.FromSeconds(15)).Trim();
        // Empty output = the helper could not read the screen (locked PC, UAC prompt or no desktop).
        if (json.Length == 0) throw new InvalidOperationException("SCREEN_UNAVAILABLE");
        return JsonNode.Parse(json)!.AsObject();
    }

    [DllImport("user32.dll")] static extern int GetSystemMetrics(int index);
    [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(nint value);
}
