using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace Tiendaza.Api.Shared.Ai;

public sealed record KiporaPause(string Reason, string Tool, string StepKey);

public sealed record KiporaRun(string Id, string Status, JsonElement? Output, KiporaPause? Pause)
{
    public string? Text => Output is { ValueKind: JsonValueKind.String } o ? o.GetString() : Output?.GetRawText();
}

/// <summary>One run as GET /runs lists it.</summary>
public sealed record KiporaRunSummary(string Id, string Agent, string Status, JsonElement? Input, JsonElement? Output, string? ThreadId, string CreatedAt)
{
    public string InputText => Input is { ValueKind: JsonValueKind.String } i ? i.GetString() ?? "" : Input?.GetRawText() ?? "";
    public string OutputText => Output is { ValueKind: JsonValueKind.String } o ? o.GetString() ?? "" : Output?.GetRawText() ?? "";
}

public sealed record KiporaApproval(string RunId, string Agent, string StepKey, string Tool, JsonElement Args, string RequestedAt);

/// <summary>
/// The few calls the shop makes to the Kipora server (the full client is in Kipora's
/// clients/csharp folder). The API key comes from configuration and is sent as a bearer
/// token; it is created in Kipora with only the scopes and agents this API needs.
/// </summary>
public sealed class KiporaClient(HttpClient http)
{
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web)
    {
        DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull
    };

    public static void Configure(HttpClient http, IConfiguration configuration)
    {
        http.BaseAddress = new Uri(configuration["Kipora:Url"]!.TrimEnd('/') + "/");
        http.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", configuration["Kipora:ApiKey"]);

        // An agent answering can take a minute with a local model.
        http.Timeout = TimeSpan.FromMinutes(3);
    }

    /// <summary>Starts an agent or a workflow. Returns when it finishes, pauses or goes to sleep.</summary>
    public Task<KiporaRun> RunAsync(string agent, object input, string? threadId = null, string? resourceId = null, CancellationToken ct = default) =>
        SendAsync<KiporaRun>(HttpMethod.Post, "runs", new { agent, input, threadId, resourceId }, ct);

    /// <summary>Wakes a workflow waiting for this signal.</summary>
    public Task<KiporaRun> SignalAsync(string runId, string name, object? data, CancellationToken ct = default) =>
        SendAsync<KiporaRun>(HttpMethod.Post, $"runs/{Uri.EscapeDataString(runId)}/signals/{Uri.EscapeDataString(name)}", new { data }, ct);

    /// <summary>The latest runs of one agent (newest first): the bots' conversations, for the panel.</summary>
    public Task<KiporaRunSummary[]> ListRunsAsync(string agent, int limit = 100, CancellationToken ct = default) =>
        SendAsync<KiporaRunSummary[]>(HttpMethod.Get, $"runs?agent={Uri.EscapeDataString(agent)}&limit={limit}", null, ct);

    public Task<KiporaApproval[]> ApprovalsAsync(CancellationToken ct = default) =>
        SendAsync<KiporaApproval[]>(HttpMethod.Get, "approvals", null, ct);

    public Task<KiporaRun> DecideAsync(string runId, string stepKey, bool approved, string? note, string onBehalfOf, CancellationToken ct = default) =>
        SendAsync<KiporaRun>(HttpMethod.Post, $"runs/{Uri.EscapeDataString(runId)}/approvals/{Uri.EscapeDataString(stepKey)}",
            new { approved, note, onBehalfOf }, ct);

    private async Task<T> SendAsync<T>(HttpMethod method, string path, object? body, CancellationToken ct)
    {
        using var request = new HttpRequestMessage(method, path);
        if (body is not null)
        {
            request.Content = JsonContent.Create(body, options: Json);
        }

        using var response = await http.SendAsync(request, ct);
        if (!response.IsSuccessStatusCode)
        {
            var detail = await response.Content.ReadAsStringAsync(ct);
            throw new HttpRequestException($"Kipora answered {(int)response.StatusCode}: {detail}", null, response.StatusCode);
        }

        return (await response.Content.ReadFromJsonAsync<T>(Json, ct))!;
    }
}
