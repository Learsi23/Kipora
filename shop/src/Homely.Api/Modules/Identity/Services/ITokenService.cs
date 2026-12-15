using Tiendaza.Api.Modules.Identity.Domain;

namespace Tiendaza.Api.Modules.Identity.Services;

public interface ITokenService
{
    Task<string> CreateAccessTokenAsync(ApplicationUser user, CancellationToken cancellationToken = default);

    /// <summary>
    /// Issues a refresh token and returns the plaintext, which is the only moment it
    /// exists outside the client. Only its hash is persisted.
    /// </summary>
    Task<(string Token, DateTimeOffset ExpiresAt)> IssueRefreshTokenAsync(
        ApplicationUser user,
        Guid? chainId = null,
        CancellationToken cancellationToken = default);
}