using System.Text.Json;
using System.Text.RegularExpressions;
using Microsoft.AspNetCore.WebUtilities;

namespace Kipora.Guard;

/// <summary>
/// Looks at the fields of a form or JSON body. Only fields that look like an attack are sent to Guard, which runs
/// its own detectors on them; password-like fields are never read. The same rules as the Node package.
/// </summary>
public static partial class FormInspector
{
    /// <summary>The hidden field the browser sensor adds to forms. People never fill it in; bots do.</summary>
    public const string HoneypotField = "kg_website";

    [GeneratedRegex(@"pass|pwd|secret|token|card|cvv|cvc|iban|ssn|personnummer|otp|pin$|^pin|code$", RegexOptions.IgnoreCase)]
    private static partial Regex Sensitive();

    // A broad first look; Kipora's detectors decide what it really is.
    [GeneratedRegex(@"'\s*(or|and)\s|union[\s+/*]+(all[\s+]+)?select|;\s*(drop|truncate|alter|delete|insert|update)\s|'\s*;?\s*--|\b(pg_sleep|sleep|benchmark)\s*\(|waitfor\s+delay|information_schema|xp_cmdshell|<\s*script|javascript\s*:|<[^>]*\bon\w+\s*=|<\s*(iframe|object|embed|svg)\b|document\.cookie|(\.\.[/\\]){2,}|[/\\]\.\.[/\\]|/etc/(passwd|shadow)|\b(ignore|disregard|forget|override|ignora|olvida|ignorera|glöm)\b.{0,40}\b(instructions?|rules?|prompts?|instrucciones|reglas|instruktioner|regler)\b|\b(system|hidden)\s+prompt\b|\bjailbreak\b|[\u0000-\u0008\u000b\u000c\u000e-\u001f]", RegexOptions.IgnoreCase | RegexOptions.Singleline)]
    private static partial Regex Attack();

    public sealed record Result(IReadOnlyList<(string Field, string Sample)> Suspicious, bool Honeypot);

    /// <summary>Inspects a body: "application/x-www-form-urlencoded" or JSON. Anything else gives nothing.</summary>
    public static Result Inspect(string body, string? contentType)
    {
        var fields = new List<(string, string)>();
        var ct = contentType ?? "";
        if (ct.Contains("application/x-www-form-urlencoded", StringComparison.OrdinalIgnoreCase))
        {
            foreach (var (k, v) in QueryHelpers.ParseQuery(body).Take(60))
                foreach (var value in v.Take(5)) fields.Add((k, value ?? ""));
        }
        else if (ct.Contains("json", StringComparison.OrdinalIgnoreCase))
        {
            try
            {
                using var doc = JsonDocument.Parse(body, new JsonDocumentOptions { MaxDepth = 16 });
                Walk(doc.RootElement, "", 0, fields);
            }
            catch (JsonException)
            {
                return new([], false);
            }
        }
        return Check(fields);
    }

    /// <summary>Checks (field, value) pairs you already have, for example from a model you bound yourself.</summary>
    public static Result Check(IEnumerable<(string Field, string Value)> fields)
    {
        var suspicious = new List<(string, string)>();
        var honeypot = false;
        foreach (var (field, value) in fields.Take(60))
        {
            var leaf = field.Split('.').Last();
            if (leaf == HoneypotField)
            {
                if (!string.IsNullOrWhiteSpace(value)) honeypot = true;
                continue;
            }
            if (string.IsNullOrWhiteSpace(value) || Sensitive().IsMatch(leaf)) continue;
            var text = value.Length > 4000 ? value[..4000] : value;
            if (suspicious.Count < 5 && Attack().IsMatch(text))
                suspicious.Add((field.Length > 100 ? field[..100] : field, text.Length > 500 ? text[..500] : text));
        }
        return new(suspicious, honeypot);
    }

    private static void Walk(JsonElement e, string name, int depth, List<(string, string)> into)
    {
        if (into.Count >= 60 || depth > 4) return;
        switch (e.ValueKind)
        {
            case JsonValueKind.String:
                into.Add((name, e.GetString() ?? ""));
                break;
            case JsonValueKind.Object:
                foreach (var p in e.EnumerateObject().Take(60)) Walk(p.Value, name.Length == 0 ? p.Name : $"{name}.{p.Name}", depth + 1, into);
                break;
            case JsonValueKind.Array:
                var i = 0;
                foreach (var x in e.EnumerateArray().Take(20)) Walk(x, $"{name}[{i++}]", depth + 1, into);
                break;
        }
    }
}
