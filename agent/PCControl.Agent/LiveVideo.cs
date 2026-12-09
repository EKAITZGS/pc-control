using System.Buffers.Binary;
using System.Diagnostics;
using System.Runtime.InteropServices;

namespace PCControl.Agent;

/// <summary>
/// View-only live screen as H.264, encoded by Windows' own Media Foundation encoder (no extra download).
/// Helper side (`PCControl.Agent.exe live`, in the user's session): captures the main monitor and writes
/// frames to stdout as [u32 length LE][u8 flags: 1 = keyframe][Annex B access unit] until it is killed.
/// Service side (<see cref="LiveStream"/>): starts/stops that helper and passes the frames on.
/// </summary>
public static unsafe class LiveVideo
{
    const int Fps = 15, MaxWidth = 1280, Bitrate = 1_500_000, KeyEverySeconds = 2;

    public static int RunHelper(int frames = int.MaxValue)
    {
        SetProcessDpiAwarenessContext(-4); // real pixels
        Check(CoInitializeEx(IntPtr.Zero, 0 /*MTA*/), "CoInitializeEx");
        Check(MFStartup(0x20070, 0), "MFStartup");
        int sw = GetSystemMetrics(0), sh = GetSystemMetrics(1);
        int w = Math.Min(MaxWidth, sw) & ~15, h = (int)Math.Round((double)sh * w / sw) & ~1; // encoder-friendly sizes
        using var cap = new Capturer(sw, sh, w, h);
        using var enc = new H264Encoder(w, h, Fps, Bitrate, Fps * KeyEverySeconds);
        using var stdout = Console.OpenStandardOutput();
        var nv12 = new byte[w * h * 3 / 2];
        var header = new byte[5];
        long frame = 0, dur = TimeSpan.TicksPerSecond / Fps;
        var clock = Stopwatch.StartNew();
        while (frame < frames)
        {
            cap.GrabNv12(nv12);
            foreach (var (data, key) in enc.Encode(nv12, frame * dur, dur))
            {
                BinaryPrimitives.WriteUInt32LittleEndian(header, (uint)data.Length);
                header[4] = (byte)(key ? 1 : 0);
                stdout.Write(header); stdout.Write(data); stdout.Flush(); // fails once the service stops reading → exit
            }
            frame++;
            var wait = frame * 1000 / Fps - clock.ElapsedMilliseconds;
            if (wait > 0) Thread.Sleep((int)wait);
            else if (wait < -1000) frame = clock.ElapsedMilliseconds * Fps / 1000; // fell behind: skip ahead
        }
        return 0;
    }

    // ---------- capture: GDI StretchBlt of the main monitor into a top-down BGRA DIB, then BGRA → NV12 ----------

    sealed class Capturer : IDisposable
    {
        readonly int sw, sh, w, h;
        readonly IntPtr screen, mem, dib, old; readonly byte* bits;

        public Capturer(int sw, int sh, int w, int h)
        {
            (this.sw, this.sh, this.w, this.h) = (sw, sh, w, h);
            screen = GetDC(IntPtr.Zero); mem = CreateCompatibleDC(screen);
            var bmi = new BITMAPINFOHEADER { biSize = sizeof(BITMAPINFOHEADER), biWidth = w, biHeight = -h, biPlanes = 1, biBitCount = 32 };
            dib = CreateDIBSection(mem, ref bmi, 0, out var p, IntPtr.Zero, 0);
            if (dib == IntPtr.Zero) throw new InvalidOperationException("CreateDIBSection");
            bits = (byte*)p; old = SelectObject(mem, dib);
            SetStretchBltMode(mem, 4 /*HALFTONE*/); SetBrushOrgEx(mem, 0, 0, IntPtr.Zero);
        }

        public void GrabNv12(byte[] nv12)
        {
            StretchBlt(mem, 0, 0, w, h, screen, 0, 0, sw, sh, 0x00CC0020 /*SRCCOPY*/ /* no CAPTUREBLT: it makes the mouse cursor flicker on the PC */);
            var ci = new CURSORINFO { cbSize = sizeof(CURSORINFO) };
            if (GetCursorInfo(ref ci) && (ci.flags & 1) != 0) // the mouse pointer, scaled to the frame
                DrawIconEx(mem, ci.x * w / sw, ci.y * h / sh, ci.hCursor, 0, 0, 0, IntPtr.Zero, 3 /*DI_NORMAL*/);
            GdiFlush();
            fixed (byte* dst = nv12) BgraToNv12(bits, dst, w, h);
        }

        public void Dispose() { SelectObject(mem, old); DeleteObject(dib); DeleteDC(mem); ReleaseDC(IntPtr.Zero, screen); }
    }

    /// <summary>BT.601 limited range; chroma from the top-left pixel of each 2×2 block.</summary>
    internal static void BgraToNv12(byte* src, byte* dst, int w, int h)
    {
        byte* uv = dst + w * h;
        for (int y = 0; y < h; y++)
        {
            byte* s = src + y * w * 4; byte* yd = dst + y * w;
            for (int x = 0; x < w; x++, s += 4)
            {
                int b = s[0], g = s[1], r = s[2];
                yd[x] = (byte)(((66 * r + 129 * g + 25 * b + 128) >> 8) + 16);
                if (((x | y) & 1) == 0)
                {
                    byte* o = uv + (y / 2) * w + x;
                    o[0] = (byte)(((-38 * r - 74 * g + 112 * b + 128) >> 8) + 128);
                    o[1] = (byte)(((112 * r - 94 * g - 18 * b + 128) >> 8) + 128);
                }
            }
        }
    }

    // ---------- encoder: Microsoft H.264 Encoder MFT (synchronous), driven through raw COM vtables ----------

    sealed class H264Encoder : IDisposable
    {
        readonly IntPtr mft; readonly uint outSize; readonly bool providesSamples; byte[] seqHeader = [];

        public H264Encoder(int w, int h, int fps, int bitrate, int gop)
        {
            var clsid = new Guid("6ca50344-051a-4ded-9779-a43305165e35"); var iid = new Guid("bf94c121-5b05-4e6f-8000-ba598961414d");
            IntPtr m;
            Check(CoCreateInstance(&clsid, IntPtr.Zero, 1, &iid, &m), "CoCreateInstance(H264 encoder)");
            mft = m;

            // Low latency, constant bitrate, a keyframe every `gop` frames, no B-frames (best effort).
            if (QueryInterface(mft, new Guid("901db4c7-31ce-41a2-85dc-8fa0bf41b8da"), out var codec) == 0)
            {
                SetCodec(codec, "9c27891a-ed7a-40e1-88e8-b22727a024ee", 11 /*VT_BOOL*/, -1);  // AVLowLatencyMode
                SetCodec(codec, "1c0608e9-370c-4710-8a58-cb6181c42423", 19 /*VT_UI4*/, 0);    // rate control: CBR
                SetCodec(codec, "95f31b26-95a4-41aa-9303-246a7fc6eef1", 19, gop);             // GOP size
                SetCodec(codec, "8d390aac-dc5c-4200-b57f-814d04babab2", 19, 0);               // B-frame count
                Release(codec);
            }

            var output = MediaType(MFVideoFormat_H264, w, h, fps);
            SetUInt32(output, MF_MT_AVG_BITRATE, (uint)bitrate);
            SetUInt32(output, MF_MT_MPEG2_PROFILE, 66); // Baseline: decodes everywhere, no B-frames
            Check(Vt3(mft, 16, 0u, output, 0u), "SetOutputType"); // must come before the input type
            var input = MediaType(MFVideoFormat_NV12, w, h, fps);
            SetUInt32(input, MF_MT_DEFAULT_STRIDE, (uint)w);
            Check(Vt3(mft, 15, 0u, input, 0u), "SetInputType");
            Release(output); Release(input);

            MFT_OUTPUT_STREAM_INFO info;
            Check(((delegate* unmanaged[Stdcall]<IntPtr, uint, MFT_OUTPUT_STREAM_INFO*, int>)VtSlot(mft, 7))(mft, 0, &info), "GetOutputStreamInfo");
            outSize = Math.Max(info.cbSize, (uint)(w * h * 2)); providesSamples = (info.dwFlags & 0x100) != 0;
            ReadSequenceHeader();
            ProcessMessage(0x10000000 /*NOTIFY_BEGIN_STREAMING*/);
            ProcessMessage(0x10000003 /*NOTIFY_START_OF_STREAM*/);
        }

        void ProcessMessage(uint msg) => ((delegate* unmanaged[Stdcall]<IntPtr, uint, nuint, int>)VtSlot(mft, 23))(mft, msg, 0);

        public List<(byte[] Data, bool Key)> Encode(byte[] nv12, long time, long duration)
        {
            var result = new List<(byte[], bool)>();
            var sample = Sample(nv12, nv12.Length);
            ((delegate* unmanaged[Stdcall]<IntPtr, long, int>)VtSlot(sample, 36))(sample, time);     // SetSampleTime (100 ns)
            ((delegate* unmanaged[Stdcall]<IntPtr, long, int>)VtSlot(sample, 38))(sample, duration); // SetSampleDuration
            int hr = Vt3(mft, 24, 0u, sample, 0u);                                                   // ProcessInput
            if (hr == unchecked((int)0xC00D36B5)) { Drain(result); hr = Vt3(mft, 24, 0u, sample, 0u); } // NOTACCEPTING
            Release(sample);
            Check(hr, "ProcessInput");
            Drain(result);
            return result;
        }

        void Drain(List<(byte[], bool)> result)
        {
            while (true)
            {
                var buf = new MFT_OUTPUT_DATA_BUFFER { dwStreamID = 0, pSample = providesSamples ? IntPtr.Zero : Sample(null, (int)outSize) };
                uint status;
                int hr = ((delegate* unmanaged[Stdcall]<IntPtr, uint, uint, MFT_OUTPUT_DATA_BUFFER*, uint*, int>)VtSlot(mft, 25))(mft, 0, 1, &buf, &status);
                if (buf.pEvents != IntPtr.Zero) Release(buf.pEvents);
                if (hr == unchecked((int)0xC00D6D72)) { Release(buf.pSample); return; } // NEED_MORE_INPUT
                if (hr == unchecked((int)0xC00D6D61)) // STREAM_CHANGE: take the encoder's new output type
                {
                    Release(buf.pSample);
                    IntPtr t;
                    if (((delegate* unmanaged[Stdcall]<IntPtr, uint, uint, IntPtr*, int>)VtSlot(mft, 14))(mft, 0, 0, &t) == 0)
                    { Vt3(mft, 16, 0u, t, 0u); Release(t); ReadSequenceHeader(); }
                    continue;
                }
                if (hr < 0) { Release(buf.pSample); Check(hr, "ProcessOutput"); }
                var data = Bytes(buf.pSample);
                Release(buf.pSample);
                if (data.Length == 0) continue;
                bool key = HasNal(data, 5);
                if (key && !HasNal(data, 7) && seqHeader.Length > 0) data = [.. seqHeader, .. data]; // decoders need SPS/PPS
                result.Add((data, key));
            }
        }

        void ReadSequenceHeader()
        {
            IntPtr type;
            if (((delegate* unmanaged[Stdcall]<IntPtr, uint, IntPtr*, int>)VtSlot(mft, 18))(mft, 0, &type) != 0) return; // GetOutputCurrentType
            var key = MF_MT_MPEG_SEQUENCE_HEADER; uint size;
            if (((delegate* unmanaged[Stdcall]<IntPtr, Guid*, uint*, int>)VtSlot(type, 14))(type, &key, &size) == 0 && size > 0) // GetBlobSize
            {
                var blob = new byte[size];
                fixed (byte* p = blob) ((delegate* unmanaged[Stdcall]<IntPtr, Guid*, byte*, uint, uint*, int>)VtSlot(type, 15))(type, &key, p, size, &size); // GetBlob
                seqHeader = blob;
            }
            Release(type);
        }

        static IntPtr MediaType(Guid subtype, int w, int h, int fps)
        {
            IntPtr t;
            Check(MFCreateMediaType(&t), "MFCreateMediaType");
            SetGuid(t, MF_MT_MAJOR_TYPE, MFMediaType_Video); SetGuid(t, MF_MT_SUBTYPE, subtype);
            SetUInt64(t, MF_MT_FRAME_SIZE, ((ulong)w << 32) | (uint)h);
            SetUInt64(t, MF_MT_FRAME_RATE, ((ulong)fps << 32) | 1);
            SetUInt64(t, MF_MT_PIXEL_ASPECT_RATIO, (1UL << 32) | 1);
            SetUInt32(t, MF_MT_INTERLACE_MODE, 2); // progressive
            return t;
        }

        /// <summary>A sample with one memory buffer of `size` bytes, filled from `data` when given.</summary>
        static IntPtr Sample(byte[]? data, int size)
        {
            IntPtr buffer, sample;
            Check(MFCreateMemoryBuffer((uint)size, &buffer), "MFCreateMemoryBuffer");
            if (data is not null)
            {
                byte* p; uint max, cur;
                Check(((delegate* unmanaged[Stdcall]<IntPtr, byte**, uint*, uint*, int>)VtSlot(buffer, 3))(buffer, &p, &max, &cur), "Lock");
                Marshal.Copy(data, 0, (IntPtr)p, data.Length);
                ((delegate* unmanaged[Stdcall]<IntPtr, int>)VtSlot(buffer, 4))(buffer);                    // Unlock
                ((delegate* unmanaged[Stdcall]<IntPtr, uint, int>)VtSlot(buffer, 6))(buffer, (uint)data.Length); // SetCurrentLength
            }
            Check(MFCreateSample(&sample), "MFCreateSample");
            ((delegate* unmanaged[Stdcall]<IntPtr, IntPtr, int>)VtSlot(sample, 42))(sample, buffer); // AddBuffer (keeps its own ref)
            Release(buffer);
            return sample;
        }

        static byte[] Bytes(IntPtr sample)
        {
            IntPtr buffer;
            Check(((delegate* unmanaged[Stdcall]<IntPtr, IntPtr*, int>)VtSlot(sample, 41))(sample, &buffer), "ConvertToContiguousBuffer");
            byte* p; uint max, cur;
            Check(((delegate* unmanaged[Stdcall]<IntPtr, byte**, uint*, uint*, int>)VtSlot(buffer, 3))(buffer, &p, &max, &cur), "Lock");
            var data = new byte[cur];
            Marshal.Copy((IntPtr)p, data, 0, (int)cur);
            ((delegate* unmanaged[Stdcall]<IntPtr, int>)VtSlot(buffer, 4))(buffer);
            Release(buffer);
            return data;
        }

        public void Dispose() => Release(mft);
    }

    /// <summary>Is there a NAL unit of this type (5 = IDR slice, 7 = SPS) after an Annex B start code?</summary>
    internal static bool HasNal(byte[] d, int type)
    {
        for (int i = 0; i + 3 < d.Length; i++)
            if (d[i] == 0 && d[i + 1] == 0 && d[i + 2] == 1 && (d[i + 3] & 0x1F) == type) return true;
        return false;
    }

    // ---------- COM plumbing ----------
    // IMFTransform slots: GetOutputStreamInfo 7, GetOutputAvailableType 14, SetInputType 15, SetOutputType 16,
    // GetOutputCurrentType 18, ProcessMessage 23, ProcessInput 24, ProcessOutput 25 (after IUnknown's 3).

    static void* VtSlot(IntPtr obj, int slot) => (*(void***)obj)[slot];
    static int Vt3(IntPtr o, int slot, uint a, IntPtr b, uint c) => ((delegate* unmanaged[Stdcall]<IntPtr, uint, IntPtr, uint, int>)VtSlot(o, slot))(o, a, b, c);
    static void Release(IntPtr o) { if (o != IntPtr.Zero) ((delegate* unmanaged[Stdcall]<IntPtr, uint>)VtSlot(o, 2))(o); }
    static int QueryInterface(IntPtr o, Guid iid, out IntPtr result) { IntPtr r; int hr = ((delegate* unmanaged[Stdcall]<IntPtr, Guid*, IntPtr*, int>)VtSlot(o, 0))(o, &iid, &r); result = r; return hr; }

    // IMFAttributes slots: SetUINT32 = 21, SetUINT64 = 22, SetGUID = 24
    static void SetUInt32(IntPtr a, Guid k, uint v) => Check(((delegate* unmanaged[Stdcall]<IntPtr, Guid*, uint, int>)VtSlot(a, 21))(a, &k, v), "SetUINT32");
    static void SetUInt64(IntPtr a, Guid k, ulong v) => Check(((delegate* unmanaged[Stdcall]<IntPtr, Guid*, ulong, int>)VtSlot(a, 22))(a, &k, v), "SetUINT64");
    static void SetGuid(IntPtr a, Guid k, Guid v) => Check(((delegate* unmanaged[Stdcall]<IntPtr, Guid*, Guid*, int>)VtSlot(a, 24))(a, &k, &v), "SetGUID");

    /// <summary>ICodecAPI::SetValue (slot 9) with a VARIANT holding a VT_BOOL or VT_UI4. Failures are ignored.</summary>
    static void SetCodec(IntPtr codec, string api, ushort vt, int value)
    {
        var g = new Guid(api);
        var v = stackalloc byte[24]; new Span<byte>(v, 24).Clear();
        *(ushort*)v = vt;
        if (vt == 11) *(short*)(v + 8) = (short)value; else *(uint*)(v + 8) = (uint)value;
        ((delegate* unmanaged[Stdcall]<IntPtr, Guid*, void*, int>)VtSlot(codec, 9))(codec, &g, v);
    }

    static void Check(int hr, string what) { if (hr < 0) throw new InvalidOperationException($"{what} failed: 0x{hr:X8}"); }

    static readonly Guid MF_MT_MAJOR_TYPE = new("48eba18e-f8c9-4687-bf11-0a74c9f96a8f"), MF_MT_SUBTYPE = new("f7e34c9a-42e8-4714-b74b-cb29d72c35e5"),
        MFMediaType_Video = new("73646976-0000-0010-8000-00aa00389b71"), MFVideoFormat_H264 = new("34363248-0000-0010-8000-00aa00389b71"),
        MFVideoFormat_NV12 = new("3231564e-0000-0010-8000-00aa00389b71"), MF_MT_FRAME_SIZE = new("1652c33d-d6b2-4012-b834-72030849a37d"),
        MF_MT_FRAME_RATE = new("c459a2e8-3d2c-4e44-b132-fee5156c7bb0"), MF_MT_PIXEL_ASPECT_RATIO = new("c6376a1e-8d0a-4027-be45-6d9a0ad39bb6"),
        MF_MT_INTERLACE_MODE = new("e2724bb8-e676-4806-b4b2-a8d6efb44ccd"), MF_MT_AVG_BITRATE = new("20332624-fb0d-4d9e-bd0d-cbf6786c102e"),
        MF_MT_MPEG2_PROFILE = new("ad76a80b-2d5c-4e0b-b375-64e520137036"), MF_MT_MPEG_SEQUENCE_HEADER = new("3c036de7-3ad0-4c9e-9216-ee6d6ac21cb3"),
        MF_MT_DEFAULT_STRIDE = new("644b4e48-1e02-4516-b0eb-c01ca9d49ac6");

    [StructLayout(LayoutKind.Sequential)] struct MFT_OUTPUT_STREAM_INFO { public uint dwFlags, cbSize, cbAlignment; }
    [StructLayout(LayoutKind.Sequential)] struct MFT_OUTPUT_DATA_BUFFER { public uint dwStreamID; public IntPtr pSample; public uint dwStatus; public IntPtr pEvents; }
    [StructLayout(LayoutKind.Sequential)] struct BITMAPINFOHEADER { public int biSize, biWidth, biHeight; public short biPlanes, biBitCount; public int biCompression, biSizeImage, biXPelsPerMeter, biYPelsPerMeter, biClrUsed, biClrImportant; }
    [StructLayout(LayoutKind.Sequential)] struct CURSORINFO { public int cbSize, flags; public IntPtr hCursor; public int x, y; }

    [DllImport("ole32.dll")] static extern int CoInitializeEx(IntPtr reserved, uint flags);
    [DllImport("ole32.dll")] static extern int CoCreateInstance(Guid* clsid, IntPtr outer, uint ctx, Guid* iid, IntPtr* obj);
    [DllImport("mfplat.dll")] static extern int MFStartup(uint version, uint flags);
    [DllImport("mfplat.dll")] static extern int MFCreateMediaType(IntPtr* type);
    [DllImport("mfplat.dll")] static extern int MFCreateSample(IntPtr* sample);
    [DllImport("mfplat.dll")] static extern int MFCreateMemoryBuffer(uint size, IntPtr* buffer);
    [DllImport("user32.dll")] static extern int GetSystemMetrics(int index);
    [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(nint value);
    [DllImport("user32.dll")] static extern IntPtr GetDC(IntPtr hwnd);
    [DllImport("user32.dll")] static extern int ReleaseDC(IntPtr hwnd, IntPtr dc);
    [DllImport("user32.dll")] static extern bool GetCursorInfo(ref CURSORINFO ci);
    [DllImport("user32.dll")] static extern bool DrawIconEx(IntPtr dc, int x, int y, IntPtr icon, int w, int h, uint step, IntPtr brush, uint flags);
    [DllImport("gdi32.dll")] static extern IntPtr CreateCompatibleDC(IntPtr dc);
    [DllImport("gdi32.dll")] static extern IntPtr CreateDIBSection(IntPtr dc, ref BITMAPINFOHEADER bmi, uint usage, out IntPtr bits, IntPtr section, uint offset);
    [DllImport("gdi32.dll")] static extern IntPtr SelectObject(IntPtr dc, IntPtr obj);
    [DllImport("gdi32.dll")] static extern bool DeleteObject(IntPtr obj);
    [DllImport("gdi32.dll")] static extern bool DeleteDC(IntPtr dc);
    [DllImport("gdi32.dll")] static extern int SetStretchBltMode(IntPtr dc, int mode);
    [DllImport("gdi32.dll")] static extern bool SetBrushOrgEx(IntPtr dc, int x, int y, IntPtr old);
    [DllImport("gdi32.dll")] static extern bool StretchBlt(IntPtr dst, int x, int y, int w, int h, IntPtr src, int sx, int sy, int sw, int sh, uint rop);
    [DllImport("gdi32.dll")] static extern bool GdiFlush();
}

/// <summary>Service side: one live helper at a time, started by the server's LIVE message and stopped when the viewers
/// leave or after a minute without a keep-alive (so a dropped phone never leaves the PC streaming).</summary>
public sealed class LiveStream(Func<byte[], Task> send, ILogger log) : IDisposable
{
    readonly Lock gate = new();
    UserSession.Streaming? helper;
    DateTime lastOn;

    public void Handle(bool on, bool restart)
    {
        lock (gate)
        {
            if (!on) { StopLocked("viewers left"); return; }
            lastOn = DateTime.UtcNow;
            if (helper is not null && !restart) return;
            StopLocked(null);
            try { helper = UserSession.Start("live"); }
            catch (Exception ex) { log.LogWarning("Live: cannot start ({Message})", ex.Message); return; }
            var h = helper;
            _ = Task.Run(() => PumpAsync(h));
        }
    }

    /// <summary>Called every second by the worker.</summary>
    public void Tick() { lock (gate) if (helper is not null && DateTime.UtcNow - lastOn > TimeSpan.FromSeconds(60)) StopLocked("no keep-alive"); }

    async Task PumpAsync(UserSession.Streaming h)
    {
        var header = new byte[5];
        try
        {
            while (true)
            {
                await h.Output.ReadExactlyAsync(header);
                var len = BinaryPrimitives.ReadInt32LittleEndian(header);
                if (len <= 0 || len > 900_000) throw new InvalidDataException("bad frame length");
                var msg = new byte[len + 1];
                msg[0] = header[4];
                await h.Output.ReadExactlyAsync(msg.AsMemory(1));
                await send(msg);
            }
        }
        catch (Exception ex) when (ex is EndOfStreamException or IOException or InvalidDataException or ObjectDisposedException) { /* helper ended */ }
        catch (Exception ex) { log.LogWarning("Live: {Message}", ex.Message); }
        lock (gate) if (helper == h) StopLocked(null);
    }

    void StopLocked(string? why)
    {
        if (helper is null) return;
        helper.Dispose(); helper = null;
        if (why is not null) log.LogInformation("Live stopped: {Why}", why);
    }

    public void Dispose() { lock (gate) StopLocked(null); }
}
