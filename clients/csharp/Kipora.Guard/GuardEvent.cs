using System.Text.Json.Serialization;

namespace Kipora.Guard;

/// <summary>
/// Something that happened in your app that Guard should know. Type is one of: login.failed, login.succeeded,
/// account.locked, token.rejected, access.denied, rate.limited, input.suspicious, form.bot, apikey.new-ip,
/// user.role-changed, user.created, user.deactivated, data.bulk, http.request, heartbeat.
/// Never put passwords here: Guard hides what looks like one, but it should not get them at all.
/// </summary>
public sealed record GuardEvent(string Type)
{
    /// <summary>Your own id, so the same event sent twice counts once.</summary>
    public string? Id { get; init; }
    public DateTimeOffset? At { get; init; }
    public string? Ip { get; init; }
    /// <summary>The account (email or user name).</summary>
    public string? User { get; init; }
    /// <summary>An API key's name (never the key itself).</summary>
    public string? Key { get; init; }
    public string? Method { get; init; }
    public string? Path { get; init; }
    public int? Status { get; init; }
    /// <summary>The form field, for input.suspicious.</summary>
    public string? Field { get; init; }
    /// <summary>What was typed, for input.suspicious (Guard keeps at most 200 characters).</summary>
    public string? Sample { get; init; }
    /// <summary>A short explanation without personal data, for example "Member -> Admin".</summary>
    public string? Detail { get; init; }

    [JsonIgnore]
    internal bool FromRequest { get; init; }
}
