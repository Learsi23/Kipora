using System.IdentityModel.Tokens.Jwt;
using System.Security.Claims;
using System.Text;

using Tiendaza.Api.Modules.Identity.Domain;
using Tiendaza.Api.Shared.MultiTenancy;
using Tiendaza.Api.Shared.Persistence;
using Tiendaza.Api.Shared.Security;

using Microsoft.AspNetCore.Identity;
using Microsoft.Extensions.Options;
using Microsoft.IdentityModel.Tokens;

namespace Tiendaza.Api.Modules.Identity.Services;

/// <inheritdoc />
public sealed class TokenService(
    IOptions<JwtOptions> options,
    IOptions<IdentityOptions> identityOptions,
    UserManager<ApplicationUser> userManager,
    AppDbContext dbContext,
    IHttpContextAccessor httpContextAccessor,
    TimeProvider clock) : ITokenService
{
    private readonly JwtOptions _options = options.Value;
    private readonly IdentityOptions _identityOptions = identityOptions.Value;

    public async Task<string> CreateAccessTokenAsync(ApplicationUser user, CancellationToken cancellationToken = default)
    {
        var now = clock.GetUtcNow();

        var claims = new List<Claim>
        {
            new(JwtRegisteredClaimNames.Sub, user.Id.ToString()),
            new(ClaimTypes.NameIdentifier, user.Id.ToString()),
            new(JwtRegisteredClaimNames.Jti, Guid.CreateVersion7().ToString()),
            new(ClaimTypes.Email, user.Email ?? string.Empty),
            new(ClaimTypes.Name, user.FullName),

            // The tenant is signed into the token so that it cannot be swapped by a
            // header on the way in.
            new(TenantConstants.TenantClaimType, user.TenantId.ToString()),

            // Lets a password change or a forced sign-out invalidate tokens that have
            // not expired yet, which is the only revocation a stateless JWT allows.
            new(_identityOptions.ClaimsIdentity.SecurityStampClaimType, user.SecurityStamp ?? string.Empty)
        };


        claims.AddRange((await userManager.GetRolesAsync(user)).Select(role => new Claim(ClaimTypes.Role, role)));

        var credentials = new SigningCredentials(
            new SymmetricSecurityKey(Encoding.UTF8.GetBytes(_options.SigningKey)),
            SecurityAlgorithms.HmacSha256);

        var token = new JwtSecurityToken(
            issuer: _options.Issuer,
            audience: _options.Audience,
            claims: claims,
            notBefore: now.UtcDateTime,
            expires: now.AddMinutes(_options.AccessTokenMinutes).UtcDateTime,
            signingCredentials: credentials);

        return new JwtSecurityTokenHandler().WriteToken(token);
    }

    public async Task<(string Token, DateTimeOffset ExpiresAt)> IssueRefreshTokenAsync(
        ApplicationUser user,
        Guid? chainId = null,
        CancellationToken cancellationToken = default)
    {
        var plaintext = SecureHash.GenerateToken();
        var expiresAt = clock.GetUtcNow().AddDays(_options.RefreshTokenDays);
        var context = httpContextAccessor.HttpContext;

        dbContext.RefreshTokens.Add(new RefreshToken
        {
            TokenHash = SecureHash.Hash(plaintext),
            SecurityStamp = user.SecurityStamp,
            UserId = user.Id,
            TenantId = user.TenantId,
            ExpiresAt = expiresAt,
            CreatedAt = clock.GetUtcNow(),

            // A new login starts a chain; a rotation continues the one it came from.
            ChainId = chainId ?? Guid.CreateVersion7(),
            CreatedByIp = context?.Connection.RemoteIpAddress?.ToString(),
            UserAgent = context?.Request.Headers.UserAgent.ToString()
        });

        await dbContext.SaveChangesAsync(cancellationToken);

        return (plaintext, expiresAt);
    }
}