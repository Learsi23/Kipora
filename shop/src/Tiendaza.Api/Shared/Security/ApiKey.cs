using System.ComponentModel.DataAnnotations;

using Tiendaza.Api.Shared.Domain;

namespace Tiendaza.Api.Shared.Security;

/// <summary>
/// Credential for service-to-service callers. Stored hashed, scoped, and expiring:
/// an API key is a bearer credential that tends to end up in a config file or a CI log,
/// so it gets less trust than a user session, not more.
/// </summary>
public sealed class ApiKey : AuditableEntity
{
    [MaxLength(100)]
    public required string Name { get; set; }

    /// <summary>Non-secret prefix shown in the UI so a key can be identified without revealing it.</summary>
    [MaxLength(16)]
    public required string Prefix { get; set; }

    /// <summary>SHA-256 of the secret. The plaintext is shown once, at creation, and never stored.</summary>
    [MaxLength(64)]
    public required string KeyHash { get; set; }

    /// <summary>
    /// Space-separated scopes, e.g. "catalog:read catalog:write". A key with no scope can
    /// authenticate but authorise nothing.
    /// </summary>
    [MaxLength(500)]
    public string Scopes { get; set; } = string.Empty;

    public DateTimeOffset? ExpiresAt { get; set; }

    public DateTimeOffset? LastUsedAt { get; set; }

    public DateTimeOffset? RevokedAt { get; set; }

    public bool IsActive(TimeProvider clock) =>
        RevokedAt is null && (ExpiresAt is null || ExpiresAt > clock.GetUtcNow());

    public IReadOnlyCollection<string> GetScopes() =>
        Scopes.Split(' ', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);
}