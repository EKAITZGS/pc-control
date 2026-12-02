using System.Net.Http.Json;
using System.Text.Json;
using QRCoder;

namespace PCControl.Agent;

/// <summary>Pairing by QR: the PC shows a QR, the user scans it with the app, and the server hands this PC a normal pairing code.</summary>
static class QrPairing
{
    public record Request(string R, string Poll);

    /// <returns>null when the server cannot be reached: the user can still type a code.</returns>
    public static async Task<Request?> StartAsync(string api)
    {
        try
        {
            using var http = new HttpClient { Timeout = TimeSpan.FromSeconds(15) };
            var res = await http.PostAsync($"{api.TrimEnd('/')}/api/agent/pair-request", null);
            if (!res.IsSuccessStatusCode) return null;
            var root = JsonDocument.Parse(await res.Content.ReadAsStringAsync()).RootElement;
            return new Request(root.GetProperty("r").GetString()!, root.GetProperty("poll").GetString()!);
        }
        catch { return null; }
    }

    public static string Link(string api, Request req) => $"{api.TrimEnd('/')}/#/link?r={req.R}";

    /// <returns>The pairing code once the app claims the request; null when it expires or is cancelled.</returns>
    public static async Task<string?> WaitForCodeAsync(string api, Request req, CancellationToken ct)
    {
        using var http = new HttpClient { Timeout = TimeSpan.FromSeconds(15) };
        var url = $"{api.TrimEnd('/')}/api/agent/pair-request?poll={req.Poll}";
        try
        {
            while (!ct.IsCancellationRequested)
            {
                try
                {
                    var res = await http.GetAsync(url, ct);
                    if (res.StatusCode == System.Net.HttpStatusCode.OK)
                        return JsonDocument.Parse(await res.Content.ReadAsStringAsync(ct)).RootElement.GetProperty("code").GetString();
                    if (res.StatusCode == System.Net.HttpStatusCode.NotFound) return null; // expired
                }
                catch (HttpRequestException) { /* offline for a moment: keep trying */ }
                catch (TaskCanceledException) when (!ct.IsCancellationRequested) { }
                await Task.Delay(3000, ct);
            }
        }
        catch (OperationCanceledException) { }
        return null;
    }

    /// <summary>Half-block rendering (two rows per text line). Light modules are the filled ones: a console is dark by default.</summary>
    public static string Render(string text)
    {
        using var gen = new QRCodeGenerator();
        var m = gen.CreateQrCode(text, QRCodeGenerator.ECCLevel.L).ModuleMatrix; // includes the quiet zone
        bool Dark(int y, int x) => y >= 0 && y < m.Count && x >= 0 && x < m[y].Length && m[y][x];
        var sb = new System.Text.StringBuilder();
        for (int y = 0; y < m.Count; y += 2)
        {
            for (int x = 0; x < m.Count; x++)
            {
                bool top = Dark(y, x), bottom = Dark(y + 1, x);
                sb.Append(top && bottom ? ' ' : top ? '▄' : bottom ? '▀' : '█');
            }
            sb.AppendLine();
        }
        return sb.ToString();
    }
}
