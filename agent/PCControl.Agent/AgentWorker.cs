using System.Net.WebSockets;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;

namespace PCControl.Agent;

/// <summary>Keeps one outbound WebSocket to the API: handshake, heartbeat, reconnection with backoff, whitelisted commands.</summary>
public sealed class AgentWorker(ILogger<AgentWorker> log, IHostApplicationLifetime app) : BackgroundService
{
    const string Heartbeat = "{\"type\":\"HEARTBEAT\"}", HeartbeatAck = "{\"type\":\"HEARTBEAT_ACK\"}";
    static readonly TimeSpan HeartbeatEvery = TimeSpan.FromSeconds(30), MetricsEvery = TimeSpan.FromSeconds(60);
    static readonly HashSet<string> Operations = ["SHUTDOWN", "RESTART", "SLEEP", "GET_STATUS", "GET_METRICS", "GET_SYSTEM_INFO", "LIST_APPS", "CLOSE_APP", "SCREENSHOT", "LIST_SHORTCUTS", "LAUNCH_APP", "OPEN_URL", "SHOW_MESSAGE", "UPDATE_AGENT"];

    readonly SemaphoreSlim _send = new(1, 1);
    LiveStream? _liveStream;
    readonly Queue<Guid> _seenOrder = new();
    readonly HashSet<Guid> _seen = [];
    AgentConfig _cfg = null!;
    volatile ClientWebSocket? _live;           // current connection, for events raised outside it
    DateTime _lastUnlockEvent = DateTime.MinValue;
    int _tick;
    readonly long _startedAwake = Gap.Now().Awake; // for Gap: was this process running during a disconnection?
    long _linkAwake = Gap.Now().Awake;           // last server traffic, in awake seconds (sleep does not count)
    DateTime _watchUntil, _nextMetrics;          // metrics are only sent while someone has this PC open in the app

    protected override async Task ExecuteAsync(CancellationToken stop)
    {
        var cfg = Identity.LoadConfig();
        if (cfg is null)
        {
            log.LogError("Not paired. Double-click PCControl.Agent.exe and enter a pairing code.");
            // Identity gone without our Unlinked() (folder deleted by hand): drop the lock, or admins could never reinstall or uninstall it.
            if (Service.IsService) Guard.Release();
            return;
        }
        _cfg = cfg;
        using var key = Identity.LoadKey();
        _ = Task.Run(() => LockLoopAsync(stop), stop); // enforced even while offline
        if (Service.IsService) // not from a debug console
        {
            _ = Task.Run(() => Updater.LoopAsync(log, stop), stop);
            _ = Task.Run(() => GuardLoopAsync(stop), stop);
            new Thread(SelfCheck) { IsBackground = true, Name = "SelfCheck" }.Start();
        }
        // Live screen frames go out on whatever connection is open; dropped while offline (the server stops it anyway).
        _liveStream = new LiveStream(async frame =>
        {
            if (_live is not { State: WebSocketState.Open } ws) return;
            await _send.WaitAsync(stop);
            try { await ws.SendAsync(frame, WebSocketMessageType.Binary, true, stop); }
            finally { _send.Release(); }
        }, log);

        var backoff = 1;
        while (!stop.IsCancellationRequested)
        {
            var connectedAt = DateTime.UtcNow;
            try
            {
                if (await RunConnectionAsync(key, stop)) { Unlinked(); return; }
            }
            catch (OperationCanceledException) when (stop.IsCancellationRequested) { break; }
            catch (WebSocketException ex) when (ex.Data["revoked"] is true) { Unlinked(); return; } // unlinked while this PC was off
            catch (WebSocketException ex) when (ex.Data["status"] is 401)
            {
                // Revoked credential or clock skew > 60 s: retrying every minute would only hammer the API.
                log.LogError("Server rejected this device's identity (401). Check the system clock or pair again. Retrying in 5 min.");
                backoff = 300;
            }
            catch (Exception ex) { log.LogWarning("Connection lost: {Message}", ex.Message); }
            if (backoff < 300 && DateTime.UtcNow - connectedAt > TimeSpan.FromMinutes(1)) backoff = 1; // was healthy: retry fast
            var delay = TimeSpan.FromSeconds(backoff + Random.Shared.NextDouble() * backoff);
            log.LogInformation("Reconnecting in {Seconds:F0}s", delay.TotalSeconds);
            try { await Task.Delay(delay, stop); } catch (OperationCanceledException) { break; }
            backoff = backoff >= 300 ? 300 : Math.Min(backoff * 2, 60);
        }
    }

    /// <summary>
    /// Last resort, on its own thread so a stuck thread pool cannot stop it: 15 awake minutes without the server
    /// means something in here is hung. Crash on purpose; Windows restarts the service (failure actions + watchdog task).
    /// </summary>
    void SelfCheck()
    {
        while (true)
        {
            Thread.Sleep(TimeSpan.FromMinutes(1));
            Gap.StillAlive();
            var silent = Gap.Now().Awake - Interlocked.Read(ref _linkAwake);
            if (silent > 15 * 60) Environment.FailFast($"PC CONTROL: no contact with the server for {silent / 60} min; restarting the agent.");
        }
    }

    void Unlinked()
    {
        log.LogError("This PC was unlinked from its account. Identity deleted; pair again to reconnect.");
        if (Service.IsService) Guard.Release(); // administrators may uninstall or re-pair it now
        Identity.Delete();
        app.StopApplication(); // clean exit: the service stops instead of retrying with a revoked key
    }

    /// <summary>Puts back the watchdog task, the automatic start and the permissions whenever one goes missing.</summary>
    async Task GuardLoopAsync(CancellationToken stop)
    {
        Guard.Protect();
        while (!stop.IsCancellationRequested)
        {
            try { await Task.Delay(TimeSpan.FromMinutes(1), stop); } catch (OperationCanceledException) { return; }
            Guard.Firewall(); // undo an outbound block (the quick way to mute us); the other pieces only reset when missing
            if (Guard.Intact()) continue;
            log.LogWarning("Watchdog task or automatic start was removed; restoring them");
            Guard.Protect();
        }
    }

#if WINDOWS
    static bool StoppedByHand => StopWatcher.StoppedByHand;
#else
    static bool StoppedByHand => false; // systemd refuses a manual stop while linked (RefuseManualStop); a kill shows up as a Gap
#endif

    /// <summary>Someone stopped the service with the PC on: tell the server while the link is still up (it alerts if it stays stopped).</summary>
    public override async Task StopAsync(CancellationToken ct)
    {
        if (StoppedByHand && _live is { State: WebSocketState.Open } ws)
        {
            try
            {
                using var t = CancellationTokenSource.CreateLinkedTokenSource(ct);
                t.CancelAfter(TimeSpan.FromSeconds(3));
                await SendAsync(ws, Envelope("EVENT", null, new JsonObject { ["kind"] = "AGENT_STOPPED" }), t.Token);
            }
            catch (Exception ex) { log.LogWarning("Could not report the stop: {Message}", ex.Message); }
        }
        await base.StopAsync(ct);
    }

    /// <returns>true when the server revoked this device (close code 4001).</returns>
    async Task<bool> RunConnectionAsync(ECDsa key, CancellationToken stop)
    {
        using var ws = new ClientWebSocket();
        foreach (var (k, v) in Identity.Handshake(_cfg, key)) ws.Options.SetRequestHeader(k, v);
        ws.Options.KeepAliveInterval = TimeSpan.Zero; // app-level heartbeat below (answered by the DO without waking it)
        ws.Options.CollectHttpResponseDetails = true;
        var url = new Uri(_cfg.ApiBase.Replace("https://", "wss://").Replace("http://", "ws://") + "/api/agent/connect");
        using var connectTimeout = CancellationTokenSource.CreateLinkedTokenSource(stop);
        connectTimeout.CancelAfter(TimeSpan.FromSeconds(20));
        try { await ws.ConnectAsync(url, connectTimeout.Token); }
        catch (WebSocketException ex)
        {
            ex.Data["status"] = (int)ws.HttpStatusCode;
            ex.Data["revoked"] = ws.HttpResponseHeaders?.ContainsKey("X-Revoked") == true;
            throw;
        }
        log.LogInformation("Connected to {Url} as {Device}", url, _cfg.DeviceId);
        _live = ws;

        using var conn = CancellationTokenSource.CreateLinkedTokenSource(stop);
        var lastAck = DateTime.UtcNow;
        // Own loop, never blocked by a send or a slow sensor: a silent link is always dropped and retried.
        var watchdog = Task.Run(async () =>
        {
            while (!conn.IsCancellationRequested)
            {
                await Task.Delay(TimeSpan.FromSeconds(10), conn.Token);
                if (DateTime.UtcNow - lastAck > HeartbeatEvery * 2.5) { log.LogWarning("No heartbeat ack, reconnecting"); ws.Abort(); return; }
            }
        }, conn.Token);
        var info = await Task.Run(() => new JsonObject { ["system_info"] = Machine.SystemInfo() }).WaitAsync(SlowRead, conn.Token);
        await SendAsync(ws, Envelope("STATUS_UPDATE", null, Merge(await Metrics(), info)), conn.Token);
        if (Gap.Check(_startedAwake) is { } gap) // only after a sent message proves the link works
            await SendAsync(ws, Envelope("EVENT", null, new JsonObject { ["kind"] = "AGENT_GAP", ["minutes"] = gap.Minutes, ["down"] = gap.Down }), conn.Token);
        Gap.Save();
        var saved = DateTime.UtcNow;

        var timers = Task.Run(async () =>
        {
            var nextActivity = DateTime.UtcNow + MetricsEvery;
            while (!conn.IsCancellationRequested)
            {
                await Task.Delay(HeartbeatEvery, conn.Token);
                await SendRawAsync(ws, Heartbeat, conn.Token);
                if (DateTime.UtcNow < _watchUntil && DateTime.UtcNow >= _nextMetrics) await SendMetricsAsync(ws, conn.Token);
                // Once a minute, only when the policy asks: the server uses it as its clock for schedules and limits.
                if (Parental.Current.Report && DateTime.UtcNow >= nextActivity)
                {
                    var activity = Parental.Current.Tracking ? Parental.Activity() : new JsonObject { ["app"] = null, ["exe"] = null, ["game"] = false };
                    activity.Remove("pid"); activity.Remove("browser");
                    await SendAsync(ws, Envelope("ACTIVITY", null, activity), conn.Token);
                    nextActivity = DateTime.UtcNow + MetricsEvery;
                }
            }
        }, conn.Token);

        try
        {
            var buf = new byte[64 * 1024];
            while (ws.State == WebSocketState.Open)
            {
                var text = await ReceiveTextAsync(ws, buf, conn.Token);
                if (text is null) break;
                lastAck = DateTime.UtcNow; // any server traffic proves the link is alive
                Interlocked.Exchange(ref _linkAwake, Gap.Now().Awake);
                if (lastAck - saved > HeartbeatEvery) { Gap.Save(); saved = lastAck; }
                if (text == HeartbeatAck) continue;
                _ = HandleAsync(ws, text, conn.Token); // commands run off the receive loop
            }
            log.LogWarning("Server closed the connection: {Status} {Desc}", ws.CloseStatus, ws.CloseStatusDescription);
            return (int?)ws.CloseStatus == 4001;
        }
        finally
        {
            _live = null;
            RemoteInput.Stop(); // drop any control helper when the connection goes
            conn.Cancel();
            // A read stuck in a driver must not stop the reconnection: give up waiting for it after 5 s.
            try { await Task.WhenAny(Task.WhenAll(timers, watchdog), Task.Delay(5000)); } catch { /* cancelled */ }
        }
    }

    async Task HandleAsync(ClientWebSocket ws, string text, CancellationToken ct)
    {
        Guid commandId = Guid.Empty;
        try
        {
            var m = JsonNode.Parse(text)!.AsObject();
            if ((string?)m["type"] == "LIVE")
            {
                _liveStream?.Handle(m["payload"]?["on"]?.GetValue<bool>() == true, m["payload"]?["restart"]?.GetValue<bool>() == true,
                    m["payload"]?["audio"]?.GetValue<bool>() == true, m["payload"]?["mic"]?.GetValue<bool>() == true);
                return;
            }
            if ((string?)m["type"] == "WATCH")
            {
                var first = DateTime.UtcNow >= _watchUntil;
                _watchUntil = DateTime.UtcNow + TimeSpan.FromSeconds(Math.Clamp((int?)m["payload"]?["seconds"] ?? 0, 0, 300));
                if (first) await SendMetricsAsync(ws, ct); // fresh numbers as soon as it is opened
                return;
            }
            if ((string?)m["type"] == "INPUT") { if (m["payload"]?["events"] is JsonArray ev) RemoteInput.Send(ev); return; }
            if ((string?)m["type"] == "POLICY") { Parental.Apply(m["payload"]); log.LogInformation("Policy: lock={Lock} ({Reason}) games={Games} web={Web}", Parental.Current.Lock, Parental.Current.Reason, Parental.Current.BlockGames, Parental.Current.WebMode); return; }
            if ((string?)m["type"] != "COMMAND_REQUEST" || (int?)m["protocol_version"] != 1) return;
            if (!Guid.TryParse((string?)m["device_id"], out var dev) || dev != _cfg.DeviceId) return;
            if (!Guid.TryParse((string?)m["command_id"], out commandId)) return;
            lock (_seen)
            {
                if (!_seen.Add(commandId)) return; // duplicate delivery: never execute twice
                _seenOrder.Enqueue(commandId);
                if (_seenOrder.Count > 500) _seen.Remove(_seenOrder.Dequeue());
            }
            var op = (string?)m["payload"]?["operation"];
            var expires = DateTimeOffset.TryParse((string?)m["payload"]?["expires_at"], out var e) ? e : DateTimeOffset.MinValue;
            if (op is null || !Operations.Contains(op)) { await Fail(ws, commandId, "OPERATION_NOT_ALLOWED", ct); return; }
            if (expires <= DateTimeOffset.UtcNow) { await Fail(ws, commandId, "EXPIRED", ct); return; }

            await SendAsync(ws, Envelope("COMMAND_RECEIVED", commandId, []), ct);
            await SendAsync(ws, Envelope("COMMAND_EXECUTING", commandId, []), ct);
            log.LogInformation("Executing {Op} ({Id})", op, commandId);

            JsonObject result;
            switch (op)
            {
                case "GET_STATUS": result = Merge(await Metrics(), new JsonObject { ["online"] = true }); break;
                case "GET_METRICS":
                    result = await Metrics();
                    await SendAsync(ws, Envelope("METRICS_UPDATE", null, result.DeepClone().AsObject()), ct);
                    break;
                case "GET_SYSTEM_INFO": result = Machine.SystemInfo(); break;
                case "LIST_APPS": result = Apps.List(); break;
                case "SCREENSHOT": result = ScreenCapture.Take(); break;
                case "LIST_SHORTCUTS": result = StartMenu.List(); break;
                case "LAUNCH_APP":
                    var appId = (string?)m["payload"]?["params"]?["id"];
                    if (appId is null || !System.Text.RegularExpressions.Regex.IsMatch(appId, "^[0-9a-f]{16}$")) { await Fail(ws, commandId, "INVALID_PARAMS", ct); return; }
                    result = StartMenu.Open(appId);
                    break;
                case "OPEN_URL":
                    var link = m["payload"]?["params"];
                    result = OpenUrl.Open((string?)link?["url"] ?? "", (string?)link?["browser"] ?? "default");
                    break;
                case "UPDATE_AGENT": result = await Updater.NowAsync(log); break;
                case "SHOW_MESSAGE":
                    result = Message.Show((string?)m["payload"]?["params"]?["text"] ?? "");
                    break;
                case "CLOSE_APP":
                    var prm = m["payload"]?["params"];
                    var pid = prm?["pid"]?.GetValueKind() == JsonValueKind.Number ? (int?)prm["pid"] : null;
                    if (pid is not > 4) { await Fail(ws, commandId, "INVALID_PARAMS", ct); return; }
                    result = await Apps.CloseAsync(pid.Value, prm?["force"]?.GetValueKind() == JsonValueKind.True);
                    break;
                default:
                    // Power ops: report acceptance first; the connection dies with the machine.
                    await SendAsync(ws, Envelope("COMMAND_COMPLETED", commandId, new JsonObject { ["result"] = new JsonObject { ["accepted"] = true } }), ct);
                    await Task.Delay(1500, ct);
                    if (op == "SHUTDOWN") Machine.Shutdown(); else if (op == "RESTART") Machine.Restart(); else Machine.Sleep();
                    return;
            }
            await SendAsync(ws, Envelope("COMMAND_COMPLETED", commandId, new JsonObject { ["result"] = result }), ct);
        }
        catch (Exception ex) when (commandId != Guid.Empty && !ct.IsCancellationRequested)
        {
            log.LogError(ex, "Command {Id} failed", commandId);
            try { await Fail(ws, commandId, ex.Message.Length > 200 ? ex.Message[..200] : ex.Message, ct); } catch { /* link gone */ }
        }
        catch (Exception ex) { log.LogWarning("Ignored bad server message: {Message}", ex.Message); }
    }

    async Task SendMetricsAsync(ClientWebSocket ws, CancellationToken ct)
    {
        _nextMetrics = DateTime.UtcNow + MetricsEvery;
        await SendAsync(ws, Envelope("METRICS_UPDATE", null, await Metrics()), ct);
    }

    /// <summary>Re-locks Windows whenever it gets unlocked while the phone keeps it locked.</summary>
    async Task LockLoopAsync(CancellationToken stop)
    {
        while (!stop.IsCancellationRequested)
        {
            try
            {
                if (Parental.EnforceLock() && DateTime.UtcNow - _lastUnlockEvent > TimeSpan.FromMinutes(1) && _live is { State: WebSocketState.Open } ws)
                {
                    _lastUnlockEvent = DateTime.UtcNow;
                    await SendAsync(ws, Envelope("EVENT", null, new JsonObject { ["kind"] = "UNLOCK_ATTEMPT" }), stop);
                }
            }
            catch (Exception ex) when (ex is not OperationCanceledException) { log.LogWarning("Lock loop: {Message}", ex.Message); }
            try
            {
                // Every 3 s while games or websites are blocked: close a game / unfiltered browser in the foreground and tell the phone.
                _liveStream?.Tick();
                if (_tick % 3 == 2 && await Parental.RestartOldBrowsersAsync() is { } rb) log.LogWarning("{What}", rb); // rare; Warning so it reaches the Event Log
                if (++_tick % 3 == 0 && await Parental.CloseBlockedAsync() is { } closed)
                {
                    log.LogInformation("Closed {Kind}: {App}", closed.Kind, closed.App);
                    if (_live is { State: WebSocketState.Open } ws2)
                        await SendAsync(ws2, Envelope("EVENT", null, new JsonObject { ["kind"] = closed.Kind, ["app"] = closed.App.Length > 120 ? closed.App[..120] : closed.App }), stop);
                }
            }
            catch (Exception ex) when (ex is not OperationCanceledException) { log.LogWarning("Block: {Message}", ex.Message); }
            try { await Task.Delay(1000, stop); } catch (OperationCanceledException) { return; }
        }
    }

    Task Fail(ClientWebSocket ws, Guid id, string error, CancellationToken ct) =>
        SendAsync(ws, Envelope("COMMAND_FAILED", id, new JsonObject { ["error"] = error }), ct);

    string Envelope(string type, Guid? commandId, JsonObject payload) => new JsonObject
    {
        ["message_id"] = Guid.NewGuid().ToString(),
        ["protocol_version"] = 1,
        ["device_id"] = _cfg.DeviceId.ToString(),
        ["command_id"] = commandId?.ToString(),
        ["timestamp"] = DateTimeOffset.UtcNow.ToString("O"),
        ["type"] = type,
        ["payload"] = payload,
    }.ToJsonString();

    static JsonObject Merge(JsonObject a, JsonObject b) { foreach (var (k, v) in b) a[k] = v?.DeepClone(); return a; }

    Task SendAsync(ClientWebSocket ws, string json, CancellationToken ct) => SendRawAsync(ws, json, ct);

    static readonly TimeSpan SlowRead = TimeSpan.FromSeconds(15);
    /// <summary>Sensors, WMI and drives can hang on some PCs: read them off this thread, with a time limit.</summary>
    static Task<JsonObject> Metrics() => Task.Run(Machine.MetricsAsync).WaitAsync(SlowRead);

    async Task SendRawAsync(ClientWebSocket ws, string text, CancellationToken ct)
    {
        await _send.WaitAsync(ct); // ClientWebSocket allows one send at a time
        try { await ws.SendAsync(Encoding.UTF8.GetBytes(text), WebSocketMessageType.Text, true, ct); }
        finally { _send.Release(); }
    }

    static async Task<string?> ReceiveTextAsync(ClientWebSocket ws, byte[] buf, CancellationToken ct)
    {
        using var ms = new MemoryStream();
        while (true)
        {
            var r = await ws.ReceiveAsync(buf, ct);
            if (r.MessageType == WebSocketMessageType.Close) return null;
            ms.Write(buf, 0, r.Count);
            if (ms.Length > 256 * 1024) throw new InvalidDataException("Message too large");
            if (r.EndOfMessage) return Encoding.UTF8.GetString(ms.ToArray());
        }
    }
}
