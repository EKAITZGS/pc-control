using System.Buffers.Binary;
using System.Diagnostics;

namespace PCControl.Agent;

/// <summary>
/// Linux: view-only live screen as H.264 from ffmpeg (x11grab + libx264), in the same framing as the Windows helper:
/// [u32 length LE][u8 flags: 1 = keyframe][Annex B access unit] on stdout until it is killed. LiveStream (shared) relays it.
/// </summary>
public static class LiveVideo
{
    const int Fps = 15, MaxWidth = 1280, KeyEvery = Fps * 2;

    public static int RunHelper(int frames = int.MaxValue, bool audio = false, bool mic = false) // shortcut: no sound/mic on Linux yet
    {
        var display = Environment.GetEnvironmentVariable("DISPLAY") is { Length: > 0 } d ? d : throw new InvalidOperationException("NO_X11_DISPLAY");
        // Baseline, no B-frames, SPS/PPS before every keyframe (repeat-headers) and an AUD before every frame to split on.
        string[] args = ["-nostdin", "-loglevel", "error", "-f", "x11grab", "-framerate", Fps.ToString(), "-draw_mouse", "1", "-i", display,
            "-vf", $"scale=trunc(min({MaxWidth}\\,iw)/16)*16:-2,format=yuv420p", "-c:v", "libx264", "-preset", "ultrafast", "-tune", "zerolatency",
            "-profile:v", "baseline", "-b:v", "1500k", "-maxrate", "1500k", "-bufsize", "1500k", "-g", KeyEvery.ToString(), "-sc_threshold", "0",
            "-x264-params", "aud=1:repeat-headers=1", "-f", "h264", "pipe:1"];
        using var p = Process.Start(new ProcessStartInfo("ffmpeg", args) { UseShellExecute = false, RedirectStandardOutput = true })
            ?? throw new InvalidOperationException("FFMPEG_MISSING");
        using var stdout = Console.OpenStandardOutput();
        var header = new byte[5];
        var sent = 0;
        try
        {
            foreach (var au in AccessUnits(p.StandardOutput.BaseStream))
            {
                BinaryPrimitives.WriteUInt32LittleEndian(header, (uint)au.Length);
                header[4] = (byte)(HasNal(au, 5) ? 1 : 0);
                stdout.Write(header); stdout.Write(au); stdout.Flush(); // fails once the service stops reading → exit
                if (++sent >= frames) break;
            }
        }
        finally { try { p.Kill(); } catch { /* already gone */ } }
        return 0;
    }

    /// <summary>Splits an Annex B stream into access units at each access unit delimiter (NAL 9: header + 1 byte), which is
    /// left out. A unit is emitted once the next delimiter arrives; the last, unfinished one when the stream ends is dropped.</summary>
    public static IEnumerable<byte[]> AccessUnits(Stream s)
    {
        var buf = new List<byte>(1 << 17);
        var chunk = new byte[1 << 16];
        int n;
        while ((n = s.Read(chunk)) > 0)
        {
            buf.AddRange(chunk.AsSpan(0, n));
            while (Aud(buf, 0) is var first && first >= 0 && Aud(buf, first + 4) is var next && next >= 0)
            {
                int start = first + 5, end = buf[next - 1] == 0 ? next - 1 : next; // after "00 00 01 09 xx"; before the next start code
                if (end > start) yield return buf.GetRange(start, end - start).ToArray();
                buf.RemoveRange(0, end);
            }
        }
    }

    /// <summary>Index of the next "00 00 01" that starts an access unit delimiter, or -1.</summary>
    static int Aud(List<byte> b, int from)
    {
        for (int i = from; i + 3 < b.Count; i++)
            if (b[i] == 0 && b[i + 1] == 0 && b[i + 2] == 1 && (b[i + 3] & 0x1F) == 9) return i;
        return -1;
    }

    /// <summary>Is there a NAL unit of this type (5 = IDR slice, 7 = SPS) after an Annex B start code?</summary>
    internal static bool HasNal(byte[] d, int type)
    {
        for (int i = 0; i + 3 < d.Length; i++)
            if (d[i] == 0 && d[i + 1] == 0 && d[i + 2] == 1 && (d[i + 3] & 0x1F) == type) return true;
        return false;
    }
}
