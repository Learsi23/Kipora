using System.Net.Http.Headers;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace Kipora.Guard;

/// <summary>Talks to Kipora Guard over HTTP, every call signed with the source's secret.</summary>
public sealed class GuardClient(HttpClient http, Microsoft.Extensions.Options.IOptions<KiporaGuardOptions> settings)
{
    private readonly KiporaGuardOptions options = settings.Value;

    internal static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web)
    {
        DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull,
    };

    /// <summary>The signature of a call: sha256= and the hex HMAC-SHA256 of "timestamp.nonce.action.body".</summary>
    public static string Sign(string secret, long timestamp, string nonce, string action, string body)
    {
        var mac = HMACSHA256.HashData(Encoding.UTF8.GetBytes(secret), Encoding.UTF8.GetBytes($"{timestamp}.{nonce}.{action}.{body}"));
        return "sha256=" + Convert.ToHexString(mac).ToLowerInvariant();
    }

    public async Task SendAsync(IReadOnlyCollection<GuardEvent> events, CancellationToken ct = default)
    {
        var body = JsonSerializer.Serialize(new { events }, Json);
        using var res = await CallAsync(HttpMethod.Post, "events", body, ct);
    }

    public async Task<IReadOnlyList<GuardBlock>> BlocksAsync(CancellationToken ct = default)
    {
        using var res = await CallAsync(HttpMethod.Get, "blocks", "", ct);
        var data = await JsonSerializer.DeserializeAsync<BlocksResponse>(await res.Content.ReadAsStreamAsync(ct), Json, ct);
        return data?.Blocks ?? [];
    }

    /// <summary>The pop-up design and this system's open incidents, as JSON (passed on to the widget unchanged).</summary>
    public async Task<JsonElement> AlertsAsync(CancellationToken ct = default)
    {
        using var res = await CallAsync(HttpMethod.Get, "alerts", "", ct);
        using var doc = await JsonDocument.ParseAsync(await res.Content.ReadAsStreamAsync(ct), cancellationToken: ct);
        return doc.RootElement.Clone();
    }

    private async Task<HttpResponseMessage> CallAsync(HttpMethod method, string action, string body, CancellationToken ct)
    {
        var ts = DateTimeOffset.UtcNow.ToUnixTimeSeconds();
        var nonce = Convert.ToHexString(RandomNumberGenerator.GetBytes(16)).ToLowerInvariant();
        var req = new HttpRequestMessage(method, $"{options.Url!.TrimEnd('/')}/guard/{action}");
        req.Headers.Add("X-Kipora-Source", options.Source);
        req.Headers.Add("X-Kipora-Timestamp", ts.ToString(System.Globalization.CultureInfo.InvariantCulture));
        req.Headers.Add("X-Kipora-Nonce", nonce);
        req.Headers.Add("X-Kipora-Signature", Sign(options.Secret!, ts, nonce, action, body));
        if (method == HttpMethod.Post) req.Content = new StringContent(body, Encoding.UTF8, new MediaTypeHeaderValue("application/json"));
        var res = await http.SendAsync(req, ct);
        if (!res.IsSuccessStatusCode)
        {
            var text = await res.Content.ReadAsStringAsync(ct);
            res.Dispose();
            throw new HttpRequestException($"Kipora Guard answered {(int)res.StatusCode}: {text}", null, res.StatusCode);
        }
        return res;
    }

    private sealed record BlocksResponse(List<GuardBlock> Blocks);
}

/// <summary>Something Guard blocked: kind is ip, user or key. Until is null when it stays until the admin lifts it.</summary>
public sealed record GuardBlock(string Kind, string Value, DateTimeOffset? Until);
