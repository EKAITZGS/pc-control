using System.Diagnostics;
using System.Text.Json.Nodes;

namespace PCControl.Agent;

/// <summary>Linux: view-only screenshot of the X11 screen, taken and JPEG-encoded by ffmpeg. Nothing here sends input to the PC.</summary>
public static class ScreenCapture
{
    const int MaxBytes = 180_000; // base64 (+33 %) must fit the 256 KB protocol message

    /// <summary>Helper mode (`PCControl.Agent screen`, as the user) → {"image": base64 JPEG, "width", "height"}.</summary>
    public static string CaptureJson()
    {
        var display = Environment.GetEnvironmentVariable("DISPLAY") is { Length: > 0 } d ? d : throw new InvalidOperationException("NO_X11_DISPLAY");
        byte[] bytes = [];
        foreach (var (maxW, q) in new[] { (1600, 5), (1280, 8), (1024, 12) }) // ffmpeg's JPEG scale: lower = better
        {
            bytes = Ffmpeg(["-nostdin", "-loglevel", "error", "-f", "x11grab", "-draw_mouse", "0", "-i", display, "-frames:v", "1",
                "-vf", $"scale=trunc(min({maxW}\\,iw)/2)*2:-2", "-q:v", q.ToString(), "-f", "mjpeg", "pipe:1"]);
            if (bytes.Length <= MaxBytes) break;
        }
        if (bytes.Length == 0) throw new InvalidOperationException("SCREEN_UNAVAILABLE");
        if (bytes.Length > MaxBytes) throw new InvalidOperationException("SCREEN_TOO_LARGE");
        var (w, h) = JpegSize(bytes) ?? throw new InvalidOperationException("SCREEN_UNAVAILABLE");
        return new JsonObject { ["image"] = Convert.ToBase64String(bytes), ["width"] = w, ["height"] = h }.ToJsonString();
    }

    static byte[] Ffmpeg(string[] args)
    {
        using var p = Process.Start(new ProcessStartInfo("ffmpeg", args) { UseShellExecute = false, RedirectStandardOutput = true, RedirectStandardError = true })
            ?? throw new InvalidOperationException("FFMPEG_MISSING");
        using var ms = new MemoryStream();
        var copy = p.StandardOutput.BaseStream.CopyToAsync(ms);
        var err = p.StandardError.ReadToEndAsync();
        if (!p.WaitForExit(10_000)) { p.Kill(); return []; }
        copy.Wait(2000);
        if (p.ExitCode != 0) Console.Error.WriteLine(err.Result);
        return p.ExitCode == 0 ? ms.ToArray() : [];
    }

    /// <summary>Width and height from a JPEG's frame header (SOF0/SOF2).</summary>
    public static (int W, int H)? JpegSize(byte[] j)
    {
        for (int i = 2; i + 9 < j.Length;)
        {
            if (j[i] != 0xFF) return null;
            var marker = j[i + 1];
            if (marker is 0xC0 or 0xC1 or 0xC2) return ((j[i + 7] << 8) | j[i + 8], (j[i + 5] << 8) | j[i + 6]);
            i += 2 + ((j[i + 2] << 8) | j[i + 3]);
        }
        return null;
    }

    /// <summary>Service side.</summary>
    public static JsonObject Take()
    {
        var json = UserSession.Run("screen", TimeSpan.FromSeconds(15)).Trim();
        // Empty output = the helper could not read the screen (locked, login screen, or a Wayland-only desktop).
        if (json.Length == 0) throw new InvalidOperationException("SCREEN_UNAVAILABLE");
        return JsonNode.Parse(json)!.AsObject();
    }
}
