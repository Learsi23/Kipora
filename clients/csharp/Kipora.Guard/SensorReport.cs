using System.Collections.Concurrent;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace Kipora.Guard;

/// <summary>What the browser sensor may send. Anything else is refused. The address always comes from the server.</summary>
internal sealed partial record SensorReport(string Kind, string? Form, int? Ms)
{
    [GeneratedRegex(@"[^\w./#-]")]
    private static partial Regex Unsafe();

    public static SensorReport? Parse(string raw)
    {
        if (raw.Length > 2048) return null;
        try
        {
            using var doc = JsonDocument.Parse(raw);
            var root = doc.RootElement;
            if (root.ValueKind != JsonValueKind.Object) return null;
            var kind = root.TryGetProperty("kind", out var k) && k.ValueKind == JsonValueKind.String ? k.GetString() : null;
            if (kind is not ("honeypot" or "too-fast")) return null;
            string? form = root.TryGetProperty("form", out var f) && f.ValueKind == JsonValueKind.String ? Unsafe().Replace(f.GetString() ?? "", "") : null;
            if (form is { Length: > 100 }) form = form[..100];
            int? ms = root.TryGetProperty("ms", out var m) && m.ValueKind == JsonValueKind.Number && m.TryGetDouble(out var d) ? (int)Math.Clamp(Math.Round(d), 0, 600_000) : null;
            return new SensorReport(kind, string.IsNullOrEmpty(form) ? null : form, ms);
        }
        catch (JsonException)
        {
            return null;
        }
    }

    public GuardEvent ToEvent(string? ip)
    {
        var where = Form is null ? "" : $" (form {Form})";
        var what = Kind == "honeypot"
            ? $"browser sensor: the hidden field people never see was filled in{where}"
            : $"browser sensor: a form was sent {Ms?.ToString() ?? "?"} ms after the page opened{where}";
        return new GuardEvent("form.bot") { Ip = ip, Detail = $"{what}. Reported by the visitor's browser, so it can be faked; Guard only counts it." };
    }
}

/// <summary>A small per-address limit, so the open sensor endpoint cannot be used to flood Guard.</summary>
internal sealed class RateLimit(int perMinute)
{
    private readonly ConcurrentDictionary<string, (int N, long Reset)> _hits = new();

    public bool Allow(string key)
    {
        var now = Environment.TickCount64;
        if (_hits.Count > 10_000) _hits.Clear();
        var h = _hits.AddOrUpdate(key, _ => (1, now + 60_000), (_, v) => v.Reset < now ? (1, now + 60_000) : (v.N + 1, v.Reset));
        return h.N <= perMinute;
    }
}
