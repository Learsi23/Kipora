// Kipora client for .NET 8+ (C#), without dependencies. The NuGet package Kipora.Client,
// or copy this one file into your project.
//
//   var kipora = new KiporaClient("http://127.0.0.1:4320", Environment.GetEnvironmentVariable("KIPORA_API_KEY")!);
//   var run = await kipora.RunAsync("support", "Where is my order 1234?", resourceId: "customer-42");
//
//   // The answer as it is written:
//   var final = await kipora.RunStreamingAsync("support", "Hi", onText: t => Console.Write(t));
//
// Keep the API key in an environment variable or a secret store, never in the code.

using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Runtime.CompilerServices;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace Kipora;

public sealed record KiporaPause(string Reason, string Tool, string StepKey, JsonElement? Args, string? TaintedBy);

public sealed record KiporaRun(
    string Id, string Status, JsonElement? Output, decimal CostUsd, int TokensIn, int TokensOut,
    string? Error, KiporaPause? Pause, string? ThreadId, string? TenantId)
{
    /// <summary>The output as text (agents answer text; workflows may return JSON).</summary>
    public string? Text => Output is { ValueKind: JsonValueKind.String } o ? o.GetString() : Output?.GetRawText();
}

public sealed record KiporaApproval(string RunId, string Agent, string StepKey, string Tool, JsonElement Args, string RequestedAt, string? TaintedBy);

public sealed record KiporaCostRow(string Key, decimal CostUsd, int Count, int TokensIn, int TokensOut);

public sealed record KiporaErasure(string Ref, bool KeyDeleted, string AuditRunId);

/// <summary>What /runs/stream sends: "text" (Delta, StepKey), "event" (EventType, Data), "done" (Run) or "error".</summary>
public sealed record KiporaStreamMessage(string Kind, string? Delta = null, string? StepKey = null, string? EventType = null, JsonElement? Data = null, KiporaRun? Run = null);

public sealed class KiporaApiException(int status, string code, string message) : Exception(message)
{
    public int Status { get; } = status;
    /// <summary>"not_found", "forbidden", "quota_exceeded", "rate_limited"...</summary>
    public string Code { get; } = code;
}

public sealed class KiporaClient : IDisposable
{
    static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web)
    {
        DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull,
    };

    readonly HttpClient _http;
    readonly bool _ownsHttp;

    /// <param name="baseUrl">"http://127.0.0.1:4320" or your HTTPS address.</param>
    /// <param name="apiKey">A key created with `pnpm api:key`.</param>
    /// <param name="http">Optional: your own HttpClient (IHttpClientFactory). Its BaseAddress and auth header are set here.</param>
    public KiporaClient(string baseUrl, string apiKey, HttpClient? http = null)
    {
        if (string.IsNullOrWhiteSpace(apiKey)) throw new ArgumentException("apiKey is required", nameof(apiKey));
        _ownsHttp = http is null;
        _http = http ?? new HttpClient { Timeout = TimeSpan.FromMinutes(5) }; // an agent can take minutes
        _http.BaseAddress = new Uri(baseUrl.TrimEnd('/') + "/");
        _http.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", apiKey);
    }

    // ---------- runs ----------
    public Task<KiporaRun> RunAsync(string agent, object input, string? threadId = null, string? resourceId = null, string? tenantId = null, CancellationToken ct = default)
        => SendAsync<KiporaRun>(HttpMethod.Post, "runs", new { agent, input, threadId, resourceId, tenantId }, ct);

    /// <summary>Runs and yields what happens while it happens. The last message is "done" (or an exception).</summary>
    public async IAsyncEnumerable<KiporaStreamMessage> StreamAsync(string agent, object input, string? threadId = null, string? resourceId = null,
        string? tenantId = null, [EnumeratorCancellation] CancellationToken ct = default)
    {
        using var req = new HttpRequestMessage(HttpMethod.Post, "runs/stream")
        {
            Content = JsonContent.Create(new { agent, input, threadId, resourceId, tenantId }, options: Json),
        };
        req.Headers.Accept.Add(new MediaTypeWithQualityHeaderValue("text/event-stream"));
        using var res = await _http.SendAsync(req, HttpCompletionOption.ResponseHeadersRead, ct);
        if (!res.IsSuccessStatusCode) throw await ToException(res, ct);
        await using var stream = await res.Content.ReadAsStreamAsync(ct);
        using var reader = new StreamReader(stream, Encoding.UTF8);
        string evt = "message";
        var data = new StringBuilder();
        while (await reader.ReadLineAsync(ct) is { } line)
        {
            if (line.Length == 0)
            {
                if (data.Length > 0)
                {
                    var msg = ToMessage(evt, data.ToString());
                    if (msg.Kind == "error")
                    {
                        var d = msg.Data!.Value;
                        var code = d.GetProperty("error").GetString() ?? "error";
                        throw new KiporaApiException(code == "quota_exceeded" ? 429 : 500, code, d.GetProperty("message").GetString() ?? "");
                    }
                    yield return msg;
                }
                evt = "message";
                data.Clear();
            }
            else if (line.StartsWith(':')) continue; // keep-alive
            else if (line.StartsWith("event:")) evt = line[6..].Trim();
            else if (line.StartsWith("data:")) data.Append(line[5..].TrimStart());
        }
    }

    /// <summary>Like RunAsync, but calls onText with each piece of the answer as it is written.</summary>
    public async Task<KiporaRun> RunStreamingAsync(string agent, object input, Action<string>? onText = null, Action<string, JsonElement>? onEvent = null,
        string? threadId = null, string? resourceId = null, string? tenantId = null, CancellationToken ct = default)
    {
        await foreach (var m in StreamAsync(agent, input, threadId, resourceId, tenantId, ct))
        {
            switch (m.Kind)
            {
                case "text": onText?.Invoke(m.Delta!); break;
                case "event": onEvent?.Invoke(m.EventType!, m.Data!.Value); break;
                case "done": return m.Run!;
            }
        }
        throw new KiporaApiException(502, "stream_cut", "The stream ended before the run finished (the run goes on: check GetRunAsync later)");
    }

    public Task<KiporaRun> GetRunAsync(string id, CancellationToken ct = default) => SendAsync<KiporaRun>(HttpMethod.Get, $"runs/{Uri.EscapeDataString(id)}", null, ct);

    public Task<KiporaRun> ResumeAsync(string id, string? unsafeAction = null, CancellationToken ct = default)
        => SendAsync<KiporaRun>(HttpMethod.Post, $"runs/{Uri.EscapeDataString(id)}/resume", new Dictionary<string, string?> { ["unsafe"] = unsafeAction }, ct);

    public Task<JsonElement> VerifyAsync(string id, CancellationToken ct = default) => SendAsync<JsonElement>(HttpMethod.Get, $"runs/{Uri.EscapeDataString(id)}/verify", null, ct);

    public Task<JsonElement> EventsAsync(string id, CancellationToken ct = default) => SendAsync<JsonElement>(HttpMethod.Get, $"runs/{Uri.EscapeDataString(id)}/events", null, ct);

    public Task<KiporaRun> SignalAsync(string id, string name, object? data = null, CancellationToken ct = default)
        => SendAsync<KiporaRun>(HttpMethod.Post, $"runs/{Uri.EscapeDataString(id)}/signals/{Uri.EscapeDataString(name)}", new { data }, ct);

    // ---------- approvals, costs, GDPR ----------
    public Task<KiporaApproval[]> ApprovalsAsync(CancellationToken ct = default) => SendAsync<KiporaApproval[]>(HttpMethod.Get, "approvals", null, ct);

    /// <summary>Approves or denies an action that is waiting (see ApprovalsAsync). The run then goes on.</summary>
    /// <param name="runId">The run that waits.</param>
    /// <param name="stepKey">The step that waits, from the approval.</param>
    /// <param name="approved">True to let the action happen, false to deny it.</param>
    /// <param name="note">Why: a denied agent reads it and can answer the customer.</param>
    /// <param name="onBehalfOf">The person in your back office who decided ("ana@shop.se"): recorded as "key (for ana@shop.se)".</param>
    /// <param name="ct">Cancels the call.</param>
    public Task<KiporaRun> DecideAsync(string runId, string stepKey, bool approved, string? note = null, string? onBehalfOf = null, CancellationToken ct = default)
        => SendAsync<KiporaRun>(HttpMethod.Post, $"runs/{Uri.EscapeDataString(runId)}/approvals/{Uri.EscapeDataString(stepKey)}", new { approved, note, onBehalfOf }, ct);

    /// <summary>What the agents have cost, grouped.</summary>
    /// <param name="groupBy">"day", "agent", "model" or "tenant".</param>
    /// <param name="from">Only from this date on ("2026-12-01").</param>
    /// <param name="ct">Cancels the call.</param>
    public Task<KiporaCostRow[]> CostsAsync(string groupBy = "day", string? from = null, CancellationToken ct = default)
        => SendAsync<KiporaCostRow[]>(HttpMethod.Get, $"costs?groupBy={Uri.EscapeDataString(groupBy)}" + (from is null ? "" : $"&from={Uri.EscapeDataString(from)}"), null, ct);

    /// <summary>GDPR right to erasure (key with scope subjects:erase). Irreversible.</summary>
    public Task<KiporaErasure> EraseSubjectAsync(string resourceId, string? tenantId = null, CancellationToken ct = default)
        => SendAsync<KiporaErasure>(HttpMethod.Delete, $"subjects/{Uri.EscapeDataString(resourceId)}" + (tenantId is null ? "" : $"?tenantId={Uri.EscapeDataString(tenantId)}"), null, ct);

    // ---------- plumbing ----------
    async Task<T> SendAsync<T>(HttpMethod method, string path, object? body, CancellationToken ct)
    {
        using var req = new HttpRequestMessage(method, path);
        if (body is not null) req.Content = JsonContent.Create(body, options: Json);
        using var res = await _http.SendAsync(req, ct);
        if (!res.IsSuccessStatusCode) throw await ToException(res, ct);
        return (await res.Content.ReadFromJsonAsync<T>(Json, ct))!;
    }

    static KiporaStreamMessage ToMessage(string evt, string json)
    {
        var d = JsonDocument.Parse(json).RootElement.Clone();
        return evt switch
        {
            "text" => new KiporaStreamMessage("text", Delta: d.GetProperty("delta").GetString(), StepKey: d.GetProperty("stepKey").GetString()),
            "event" => new KiporaStreamMessage("event", EventType: d.GetProperty("event").GetString(), Data: d.GetProperty("data")),
            "done" => new KiporaStreamMessage("done", Run: d.Deserialize<KiporaRun>(Json)),
            _ => new KiporaStreamMessage(evt, Data: d),
        };
    }

    static async Task<KiporaApiException> ToException(HttpResponseMessage res, CancellationToken ct)
    {
        string code = "error", message = $"HTTP {(int)res.StatusCode}";
        try
        {
            var e = await res.Content.ReadFromJsonAsync<JsonElement>(Json, ct);
            if (e.TryGetProperty("error", out var c)) code = c.GetString() ?? code;
            if (e.TryGetProperty("message", out var m)) message = m.GetString() ?? message;
        }
        catch (JsonException) { }
        return new KiporaApiException((int)res.StatusCode, code, message);
    }

    public void Dispose()
    {
        if (_ownsHttp) _http.Dispose();
    }
}

/// <summary>A webhook notice from Kipora: request.created, handoff.created, agent.published or ping.</summary>
public sealed record KiporaWebhookEvent(string Id, string Type, string CreatedAt, JsonElement Data);

/// <summary>
/// Checks that a webhook notice really comes from Kipora. Kipora sends the header
/// Kipora-Signature: t=&lt;unix seconds&gt;,v1=&lt;hex HMAC-SHA256(secret, "&lt;t&gt;.&lt;raw body&gt;")&gt;.
/// <code>
/// var body = await new StreamReader(Request.Body).ReadToEndAsync();          // the raw text, as it came
/// var ev = KiporaWebhooks.Read(secret, body, Request.Headers["Kipora-Signature"]);
/// if (ev is null) return Results.Unauthorized();
/// </code>
/// </summary>
public static class KiporaWebhooks
{
    /// <summary>True when the signature was made with this secret for exactly this body, at most toleranceSec ago.</summary>
    public static bool Verify(string secret, string rawBody, string? signature, int toleranceSec = 300, long? nowSec = null)
    {
        if (string.IsNullOrEmpty(signature) || string.IsNullOrEmpty(secret)) return false;
        var parts = signature.Split(',')
            .Select(p => p.Trim().Split('=', 2))
            .Where(p => p.Length == 2)
            .GroupBy(p => p[0]).ToDictionary(g => g.Key, g => g.First()[1]);
        if (!parts.TryGetValue("t", out var ts) || !long.TryParse(ts, out var t)) return false;
        if (!parts.TryGetValue("v1", out var v1) || v1.Length != 64) return false;
        var now = nowSec ?? DateTimeOffset.UtcNow.ToUnixTimeSeconds();
        if (Math.Abs(now - t) > toleranceSec) return false;
        using var hmac = new System.Security.Cryptography.HMACSHA256(Encoding.UTF8.GetBytes(secret));
        var expected = Convert.ToHexString(hmac.ComputeHash(Encoding.UTF8.GetBytes($"{t}.{rawBody}"))).ToLowerInvariant();
        // Constant time: the time taken does not reveal how many characters matched.
        return System.Security.Cryptography.CryptographicOperations.FixedTimeEquals(Encoding.ASCII.GetBytes(expected), Encoding.ASCII.GetBytes(v1));
    }

    /// <summary>Verifies and parses in one step; null when the notice is not valid.</summary>
    public static KiporaWebhookEvent? Read(string secret, string rawBody, string? signature, int toleranceSec = 300)
    {
        if (!Verify(secret, rawBody, signature, toleranceSec)) return null;
        try
        {
            return JsonSerializer.Deserialize<KiporaWebhookEvent>(rawBody, new JsonSerializerOptions(JsonSerializerDefaults.Web));
        }
        catch (JsonException)
        {
            return null;
        }
    }
}
