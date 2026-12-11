using System.Buffers.Binary;

namespace PCControl.Agent;

/// <summary>Service side: one live helper at a time, started by the server's LIVE message and stopped when the viewers
/// leave or after a minute without a keep-alive (so a dropped phone never leaves the PC streaming).</summary>
public sealed class LiveStream(Func<byte[], Task> send, ILogger log) : IDisposable
{
    readonly Lock gate = new();
    UserSession.Streaming? helper;
    DateTime lastOn;
    bool withAudio, withMic;

    public void Handle(bool on, bool restart, bool audio, bool mic)
    {
        lock (gate)
        {
            if (!on) { StopLocked("viewers left"); return; }
            lastOn = DateTime.UtcNow;
            if (helper is not null && !restart && audio == withAudio && mic == withMic) return;
            StopLocked(null);
            withAudio = audio; withMic = mic;
            try { helper = UserSession.Start("live" + (audio ? " audio" : "") + (mic ? " mic" : "")); }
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
