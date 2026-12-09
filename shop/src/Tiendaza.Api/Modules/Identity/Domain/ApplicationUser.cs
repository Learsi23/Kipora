using System.ComponentModel.DataAnnotations;

using Tiendaza.Api.Shared.Domain;

using Microsoft.AspNetCore.Identity;

namespace Tiendaza.Api.Modules.Identity.Domain;

/// <summary>
/// IdentityUser ships no name of any kind, so first/last name are added here rather
/// than being derived from a single display string.
/// </summary>
public sealed class ApplicationUser : IdentityUser<Guid>, ITenantEntity, IAuditableEntity, ISoftDeletable
{
    [MaxLength(100)]
    public required string FirstName { get; set; }

    /// <summary>
    /// Holds the complete surname, including compound forms such as "Morales Lara".
    /// Splitting it into two columns is a Spanish-specific convention that most
    /// systems fill in wrongly, so it is deliberately one field.
    /// </summary>
    [MaxLength(150)]
    public required string LastName { get; set; }

    /// <summary>Optional public-facing name; falls back to first + last name.</summary>
    [MaxLength(150)]
    public string? DisplayName { get; set; }

    [MaxLength(2048)]
    public string? AvatarUrl { get; set; }

    /// <summary>BCP 47 tag, e.g. "sv-SE". Drives emails and content negotiation.</summary>
    [MaxLength(16)]
    public string PreferredLanguage { get; set; } = "en-US";

    /// <summary>IANA time zone id, e.g. "Europe/Stockholm".</summary>
    [MaxLength(64)]
    public string TimeZone { get; set; } = "UTC";

    /// <summary>
    /// Administrative enable/disable. Distinct from Identity's lockout, which is a
    /// temporary, automatic reaction to failed sign-ins; this one is a human decision
    /// and never expires on its own.
    /// </summary>
    public bool IsActive { get; set; } = true;

    public DateTimeOffset? LastLoginAt { get; set; }

    public Guid TenantId { get; set; }

    public DateTimeOffset CreatedAt { get; set; }
    public Guid? CreatedBy { get; set; }
    public DateTimeOffset? UpdatedAt { get; set; }
    public Guid? UpdatedBy { get; set; }

    public DateTimeOffset? DeletedAt { get; set; }
    public Guid? DeletedBy { get; set; }

    public ICollection<RefreshToken> RefreshTokens { get; set; } = [];

    public string FullName => string.IsNullOrWhiteSpace(DisplayName)
        ? $"{FirstName} {LastName}".Trim()
        : DisplayName;
}