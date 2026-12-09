using System.ComponentModel.DataAnnotations;

namespace Tiendaza.Api.Modules.Identity.Services;

public sealed class JwtOptions
{
    public const string SectionName = "Jwt";

    [Required]
    public required string Issuer { get; set; }

    [Required]
    public required string Audience { get; set; }

    /// <summary>
    /// HMAC signing key. Comes from user-secrets in development and from an environment
    /// variable in production; committing it to appsettings would put every deployment's
    /// tokens one repository read away from being forgeable.
    /// </summary>
    [Required]
    [MinLength(32, ErrorMessage = "The JWT signing key must be at least 32 characters (256 bits).")]
    public required string SigningKey { get; set; }

    /// <summary>
    /// Kept short on purpose. An access token cannot be revoked before it expires, so its
    /// lifetime is the window an attacker keeps a stolen one; the refresh token is what
    /// makes that acceptable.
    /// </summary>
    [Range(1, 60)]
    public int AccessTokenMinutes { get; set; } = 15;

    [Range(1, 90)]
    public int RefreshTokenDays { get; set; } = 14;
}