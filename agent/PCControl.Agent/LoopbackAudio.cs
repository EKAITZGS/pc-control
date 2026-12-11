using System.Buffers.Binary;
using System.Runtime.InteropServices;

namespace PCControl.Agent;

/// <summary>
/// WASAPI capture for the live view, as mono PCM16 (≤ 24 kHz), one chunk per ~100 ms as [u16 LE sample rate][samples].
/// Plain PCM so every browser plays it with no codec. <paramref name="mic"/> false = what the PC plays (loopback of the
/// default speakers); true = the default microphone. Windows sends nothing while nothing plays, so silence costs no traffic.
/// shortcut: follows the device that was default when the live view started; a device switch needs a reconnect.
/// </summary>
public static unsafe class LoopbackAudio
{
    public const int Rate = 24_000;

    /// <summary>Runs until <paramref name="write"/> throws (the service stopped reading).</summary>
    public static void Run(Action<byte[]> write, bool mic = false)
    {
        CoInitializeEx(IntPtr.Zero, 0);
        IntPtr enumr = 0, dev = 0, client = 0, capture = 0; WAVEFORMATEX* fmt = null;
        try
        {
            var clsid = new Guid("BCDE0395-E52F-467C-8E3D-C4579291692E"); var iidEnum = new Guid("A95664D2-9614-4F35-A746-DE8DB63617E6");
            var iidClient = new Guid("1CB9AD4C-DBFA-4c32-B178-C2F568A703B2"); var iidCapture = new Guid("C8ADBD64-E71E-48a0-A4DE-185C395CD317");
            Check(CoCreateInstance(&clsid, IntPtr.Zero, 1, &iidEnum, &enumr), "MMDeviceEnumerator");
            Check(((delegate* unmanaged[Stdcall]<IntPtr, int, int, IntPtr*, int>)Vt(enumr, 4))(enumr, mic ? 1 : 0 /*capture:render*/, 0 /*console*/, &dev), "GetDefaultAudioEndpoint");
            Check(((delegate* unmanaged[Stdcall]<IntPtr, Guid*, uint, IntPtr, IntPtr*, int>)Vt(dev, 3))(dev, &iidClient, 0x17, IntPtr.Zero, &client), "Activate");
            Check(((delegate* unmanaged[Stdcall]<IntPtr, WAVEFORMATEX**, int>)Vt(client, 8))(client, &fmt), "GetMixFormat");
            Check(((delegate* unmanaged[Stdcall]<IntPtr, int, uint, long, long, WAVEFORMATEX*, IntPtr, int>)Vt(client, 3))
                (client, 0 /*shared*/, mic ? 0u : 0x00020000u /*LOOPBACK for render*/, 10_000_000 /*1 s buffer*/, 0, fmt, IntPtr.Zero), "Initialize");
            Check(((delegate* unmanaged[Stdcall]<IntPtr, Guid*, IntPtr*, int>)Vt(client, 14))(client, &iidCapture, &capture), "GetService");

            var isFloat = fmt->wFormatTag == 3 || (fmt->wFormatTag == 0xFFFE && ((Guid*)((byte*)fmt + 24))->Equals(new Guid("00000003-0000-0010-8000-00aa00389b71")));
            if (!isFloat && fmt->wBitsPerSample != 16) throw new NotSupportedException($"mix format {fmt->wBitsPerSample}-bit");
            var down = new Downmix(fmt->nChannels, (int)fmt->nSamplesPerSec, isFloat);
            Check(((delegate* unmanaged[Stdcall]<IntPtr, int>)Vt(client, 10))(client), "Start");
            while (true)
            {
                Thread.Sleep(20);
                uint next;
                while (((delegate* unmanaged[Stdcall]<IntPtr, uint*, int>)Vt(capture, 5))(capture, &next) >= 0 && next > 0)
                {
                    byte* data; uint frames, flags; ulong pos, qpc;
                    Check(((delegate* unmanaged[Stdcall]<IntPtr, byte**, uint*, uint*, ulong*, ulong*, int>)Vt(capture, 3))(capture, &data, &frames, &flags, &pos, &qpc), "GetBuffer");
                    down.Add((flags & 2) != 0 ? null : data, (int)frames); // 2 = SILENT: the buffer content is meaningless
                    ((delegate* unmanaged[Stdcall]<IntPtr, uint, int>)Vt(capture, 4))(capture, frames);
                }
                if (down.Count >= down.OutRate / 10) write(down.Take());
            }
        }
        finally
        {
            if (fmt is not null) CoTaskMemFree((IntPtr)fmt);
            foreach (var p in new[] { capture, client, dev, enumr }) if (p != 0) ((delegate* unmanaged[Stdcall]<IntPtr, uint>)Vt(p, 2))(p);
        }
    }

    /// <summary>Interleaved float32 or int16 → mono PCM16, decimated to min(24 kHz, inRate) so a low-rate mic plays at its true pitch.</summary>
    internal sealed class Downmix(int channels, int inRate, bool isFloat)
    {
        readonly List<short> outp = [];
        float acc; int n, phase;
        public int OutRate { get; } = Math.Min(Rate, inRate);
        public int Count => outp.Count;

        public void Add(byte* data, int frames)
        {
            for (int f = 0; f < frames; f++)
            {
                float s = 0;
                if (data is not null)
                    for (int c = 0; c < channels; c++)
                        s += isFloat ? ((float*)data)[f * channels + c] : ((short*)data)[f * channels + c] / 32768f;
                acc += s / channels; n++;
                phase += OutRate;
                if (phase < inRate) continue;
                phase -= inRate;
                outp.Add((short)Math.Clamp(acc / n * 32767f, -32768f, 32767f));
                acc = 0; n = 0;
            }
        }

        public byte[] Take()
        {
            var b = new byte[2 + outp.Count * 2];
            BinaryPrimitives.WriteUInt16LittleEndian(b, (ushort)OutRate);
            for (int i = 0; i < outp.Count; i++) BinaryPrimitives.WriteInt16LittleEndian(b.AsSpan(2 + i * 2), outp[i]);
            outp.Clear();
            return b;
        }
    }

    static IntPtr Vt(IntPtr obj, int slot) => (*(IntPtr**)obj)[slot];
    static void Check(int hr, string what) { if (hr < 0) throw new InvalidOperationException($"{what} failed: 0x{hr:X8}"); }

    [StructLayout(LayoutKind.Sequential, Pack = 2)]
    struct WAVEFORMATEX { public ushort wFormatTag, nChannels; public uint nSamplesPerSec, nAvgBytesPerSec; public ushort nBlockAlign, wBitsPerSample, cbSize; }

    [DllImport("ole32.dll")] static extern int CoInitializeEx(IntPtr reserved, uint flags);
    [DllImport("ole32.dll")] static extern int CoCreateInstance(Guid* clsid, IntPtr outer, uint ctx, Guid* iid, IntPtr* obj);
    [DllImport("ole32.dll")] static extern void CoTaskMemFree(IntPtr p);
}
