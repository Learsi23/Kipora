using System.ComponentModel.DataAnnotations;

using Tiendaza.Api.Shared.Domain;

namespace Tiendaza.Api.Modules.Identity.Domain;

/// <summary>
/// One row per issued refresh token. Tokens are stored hashed and rotated on every
/// use; a replayed token means the plaintext leaked, so the whole chain is revoked.
/// </summary>
public sealed class RefreshToken : BaseEntity, ITenantEntity
{
    /// <summary>SHA-256 of the token. The plaintext exists only in the client's cookie.</summary>
    [MaxLength(64)]
    public required string TokenHash { get; set; }

    /// <summary>
    /// The user's security stamp at the moment this token was issued. Any change of
    /// password, email or roles rotates that stamp, so comparing it on refresh revokes
    /// outstanding sessions no matter which code path made the change — including
    /// UserManager called directly from an admin tool.
    /// </summary>
    [MaxLength(64)]
    public string? SecurityStamp { get; set; }

    public Guid UserId { get; set; }

    public ApplicationUser? User { get; set; }

    public Guid TenantId { get; set; }

    public DateTimeOffset ExpiresAt { get; set; }

    public DateTimeOffset CreatedAt { get; set; }

    public DateTimeOffset? RevokedAt { get; set; }

    /// <summary>Set when this token was rotated, pointing at its successor.</summary>
    public Guid? ReplacedByTokenId { get; set; }

    /// <summary>
    /// All tokens rotated from one login share a chain id, so detecting a replay lets
    /// us revoke that entire login rather than a single token the attacker already used.
    /// </summary>
    public Guid ChainId { get; set; }


    [MaxLength(45)]
    public string? CreatedByIp { get; set; }

    [MaxLength(512)]
    public string? UserAgent { get; set; }

    public bool IsExpired(TimeProvider clock) => clock.GetUtcNow() >= ExpiresAt;

    public bool IsActive(TimeProvider clock) => RevokedAt is null && !IsExpired(clock);
}