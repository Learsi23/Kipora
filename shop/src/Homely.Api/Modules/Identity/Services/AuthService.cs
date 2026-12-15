using System.Text;

using Tiendaza.Api.Modules.Identity.Contracts;
using Tiendaza.Api.Modules.Identity.Domain;
using Tiendaza.Api.Shared.Email;
using Tiendaza.Api.Shared.MultiTenancy;
using Tiendaza.Api.Shared.Persistence;
using Tiendaza.Api.Shared.Results;
using Tiendaza.Api.Shared.Security;

using Microsoft.AspNetCore.Identity;
using Microsoft.AspNetCore.WebUtilities;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;

namespace Tiendaza.Api.Modules.Identity.Services;

/// <inheritdoc />
public sealed class AuthService(
    UserManager<ApplicationUser> userManager,
    SignInManager<ApplicationUser> signInManager,
    ITokenService tokenService,
    AppDbContext dbContext,
    ITenantContext tenantContext,
    IEmailSender emailSender,
    IOptions<JwtOptions> jwtOptions,
    IConfiguration configuration,
    TimeProvider clock,
    ILogger<AuthService> logger) : IAuthService
{
    private readonly JwtOptions _jwt = jwtOptions.Value;

    public async Task<Result<AuthTokens>> LoginAsync(LoginRequest request, CancellationToken cancellationToken = default)
    {
        var user = await userManager.FindByEmailAsync(request.Email);

        if (user is null)
        {
            // Hash a throwaway password anyway. Returning early would make a response to
            // an unknown address measurably faster than one to a known address, which
            // turns login into an account-enumeration oracle.
            userManager.PasswordHasher.HashPassword(
                new ApplicationUser { FirstName = string.Empty, LastName = string.Empty },
                request.Password);

            return AuthErrors.InvalidCredentials;
        }

        if (!user.IsActive)
        {
            return AuthErrors.AccountDisabled;
        }

        var result = await signInManager.CheckPasswordSignInAsync(user, request.Password, lockoutOnFailure: true);

        if (result.IsLockedOut)
        {
            logger.LogWarning("Login blocked by lockout for user {UserId}.", user.Id);
            return AuthErrors.AccountLocked;
        }

        if (result.IsNotAllowed)
        {
            // CheckPasswordSignInAsync short-circuits on an unconfirmed email without ever
            // looking at the password, so reporting "confirm your email" here directly
            // would tell any caller that the account exists. Verify the password first and
            // only reveal the real reason to someone who already knows it.
            if (!await userManager.CheckPasswordAsync(user, request.Password))
            {
                // The short-circuit also skipped the failed-attempt counter.
                await userManager.AccessFailedAsync(user);

                return AuthErrors.InvalidCredentials;
            }

            return AuthErrors.EmailNotConfirmed;
        }

        if (!result.Succeeded)
        {
            return AuthErrors.InvalidCredentials;
        }


        user.LastLoginAt = clock.GetUtcNow();
        await userManager.UpdateAsync(user);

        return await IssueTokensAsync(user, chainId: null, cancellationToken);
    }

    public async Task<Result> RegisterAsync(RegisterRequest request, CancellationToken cancellationToken = default)
    {
        // An address that already has an account gets the same answer as a new one, so the
        // form cannot be used to find out who shops here. The owner gets an email instead.
        if (await userManager.FindByEmailAsync(request.Email) is { } existing)
        {
            await emailSender.SendAsync(existing.Email!, "Someone tried to register with your address",
                "<p>You already have an account. If it was you, sign in or reset your password.</p>", cancellationToken);
            return Result.Success();
        }

        var user = new ApplicationUser
        {
            UserName = request.Email,
            Email = request.Email,
            FirstName = request.FirstName.Trim(),
            LastName = request.LastName.Trim(),
            PreferredLanguage = "sv-SE",
            TimeZone = "Europe/Stockholm",
            TenantId = tenantContext.TenantId
        };

        var created = await userManager.CreateAsync(user, request.Password);
        if (!created.Succeeded)
        {
            return ToValidationError(created);
        }

        await userManager.AddToRoleAsync(user, AppRoles.Customer);
        await SendConfirmationEmailAsync(user, cancellationToken);

        logger.LogInformation("Customer {UserId} registered.", user.Id);
        return Result.Success();
    }

    public async Task<Result<AuthTokens>> RefreshAsync(string? refreshToken, CancellationToken cancellationToken = default)
    {
        if (string.IsNullOrWhiteSpace(refreshToken))
        {
            return AuthErrors.InvalidRefreshToken;
        }

        var hash = SecureHash.Hash(refreshToken);

        // Filters are bypassed here because the caller is anonymous: the access token has
        // expired, so there is no tenant claim yet. Possession of a 256-bit secret is what
        // proves the tenant, and the context is set from the row before anything else runs.
        var stored = await dbContext.RefreshTokens
            .IgnoreQueryFilters()
            .FirstOrDefaultAsync(t => t.TokenHash == hash, cancellationToken);

        if (stored is null)
        {
            return AuthErrors.InvalidRefreshToken;
        }

        tenantContext.SetTenant(stored.TenantId);

        if (stored.RevokedAt is not null)
        {
            // A revoked token being presented means the plaintext leaked: the legitimate
            // client already rotated it, so whoever sent this one copied it. Revoking the
            // whole chain matters because the attacker may hold a newer token from it.
            await RevokeChainAsync(stored.ChainId, cancellationToken);

            logger.LogWarning(
                "Refresh token replay detected on chain {ChainId} for user {UserId}; chain revoked.",
                stored.ChainId,
                stored.UserId);

            return AuthErrors.InvalidRefreshToken;
        }

        if (stored.IsExpired(clock))
        {
            return AuthErrors.InvalidRefreshToken;
        }

        var user = await userManager.FindByIdAsync(stored.UserId.ToString());

        if (user is null || !user.IsActive)
        {
            await RevokeChainAsync(stored.ChainId, cancellationToken);
            return AuthErrors.InvalidRefreshToken;
        }

        if (!string.Equals(stored.SecurityStamp, user.SecurityStamp, StringComparison.Ordinal))
        {
            // The password, email or roles changed after this token was issued. Revoking
            // here rather than only in ChangePassword means the guarantee holds even when
            // the change came from somewhere else entirely.
            await RevokeChainAsync(stored.ChainId, cancellationToken);

            logger.LogInformation(
                "Refresh rejected for user {UserId}: the security stamp changed since the token was issued.",
                user.Id);

            return AuthErrors.InvalidRefreshToken;
        }

        stored.RevokedAt = clock.GetUtcNow();
        await dbContext.SaveChangesAsync(cancellationToken);

        return await IssueTokensAsync(user, stored.ChainId, cancellationToken);
    }

    public async Task<Result> LogoutAsync(string? refreshToken, CancellationToken cancellationToken = default)
    {
        if (!string.IsNullOrWhiteSpace(refreshToken))
        {
            var hash = SecureHash.Hash(refreshToken);

            var stored = await dbContext.RefreshTokens
                .IgnoreQueryFilters()
                .FirstOrDefaultAsync(t => t.TokenHash == hash, cancellationToken);

            if (stored is not null)
            {
                tenantContext.SetTenant(stored.TenantId);
                await RevokeChainAsync(stored.ChainId, cancellationToken);
            }
        }

        // Always reports success: whether the token existed is not the caller's business,
        // and a logout that can fail is a logout users learn to ignore.
        return Result.Success();
    }

    public async Task<Result> ConfirmEmailAsync(ConfirmEmailRequest request, CancellationToken cancellationToken = default)
    {
        var user = await dbContext.Users
            .IgnoreQueryFilters()
            .FirstOrDefaultAsync(u => u.Id == request.UserId && u.DeletedAt == null, cancellationToken);

        if (user is null)
        {
            return AuthErrors.InvalidToken;
        }

        tenantContext.SetTenant(user.TenantId);

        var result = await userManager.ConfirmEmailAsync(user, DecodeToken(request.Token));

        return result.Succeeded ? Result.Success() : AuthErrors.InvalidToken;
    }

    public async Task<Result> ResendConfirmationAsync(ResendConfirmationRequest request, CancellationToken cancellationToken = default)
    {
        var user = await userManager.FindByEmailAsync(request.Email);

        if (user is { EmailConfirmed: false })
        {
            await SendConfirmationEmailAsync(user, cancellationToken);
        }

        // Same response either way, so the endpoint cannot be used to test which
        // addresses have an account.
        return Result.Success();
    }

    public async Task<Result> ForgotPasswordAsync(ForgotPasswordRequest request, CancellationToken cancellationToken = default)
    {
        var user = await userManager.FindByEmailAsync(request.Email);

        if (user is { IsActive: true })
        {
            var token = await userManager.GeneratePasswordResetTokenAsync(user);
            var query = $"email={Uri.EscapeDataString(user.Email!)}&token={EncodeToken(token)}";

            await emailSender.SendAsync(
                user.Email!,
                "Reset your password",
                BuildEmailBody(user.FirstName, BuildLink("reset-password", query), "Reset your password"),
                cancellationToken);
        }

        return Result.Success();
    }

    public async Task<Result> ResetPasswordAsync(ResetPasswordRequest request, CancellationToken cancellationToken = default)
    {
        var user = await userManager.FindByEmailAsync(request.Email);

        if (user is null)
        {
            return AuthErrors.InvalidToken;
        }

        var result = await userManager.ResetPasswordAsync(user, DecodeToken(request.Token), request.NewPassword);

        if (!result.Succeeded)
        {
            return ToValidationError(result);
        }

        // Every existing session dies with the old password, which is the whole point of
        // resetting it after a compromise.
        await RevokeAllForUserAsync(user.Id, cancellationToken);

        return Result.Success();
    }

    public async Task<Result> ChangePasswordAsync(Guid userId, ChangePasswordRequest request, CancellationToken cancellationToken = default)
    {
        var user = await userManager.FindByIdAsync(userId.ToString());

        if (user is null)
        {
            return AuthErrors.UserNotFound;
        }

        var result = await userManager.ChangePasswordAsync(user, request.CurrentPassword, request.NewPassword);

        if (!result.Succeeded)
        {
            return ToValidationError(result);
        }

        await RevokeAllForUserAsync(user.Id, cancellationToken);

        return Result.Success();
    }

    public async Task<Result<UserResponse>> GetProfileAsync(Guid userId, CancellationToken cancellationToken = default)
    {
        var user = await userManager.FindByIdAsync(userId.ToString());

        return user is null ? AuthErrors.UserNotFound : await ToUserResponseAsync(user);
    }

    private async Task<AuthTokens> IssueTokensAsync(ApplicationUser user, Guid? chainId, CancellationToken cancellationToken)
    {
        var accessToken = await tokenService.CreateAccessTokenAsync(user, cancellationToken);
        var (refreshToken, expiresAt) = await tokenService.IssueRefreshTokenAsync(user, chainId, cancellationToken);

        var response = new AuthResponse(accessToken, _jwt.AccessTokenMinutes * 60, await ToUserResponseAsync(user));

        return new AuthTokens(response, refreshToken, expiresAt);
    }

    private async Task RevokeChainAsync(Guid chainId, CancellationToken cancellationToken) =>
        await dbContext.RefreshTokens
            .IgnoreQueryFilters()
            .Where(t => t.ChainId == chainId && t.RevokedAt == null)
            .ExecuteUpdateAsync(s => s.SetProperty(t => t.RevokedAt, clock.GetUtcNow()), cancellationToken);

    private async Task RevokeAllForUserAsync(Guid userId, CancellationToken cancellationToken) =>
        await dbContext.RefreshTokens
            .IgnoreQueryFilters()
            .Where(t => t.UserId == userId && t.RevokedAt == null)
            .ExecuteUpdateAsync(s => s.SetProperty(t => t.RevokedAt, clock.GetUtcNow()), cancellationToken);

    private async Task SendConfirmationEmailAsync(ApplicationUser user, CancellationToken cancellationToken)
    {
        var token = await userManager.GenerateEmailConfirmationTokenAsync(user);
        var query = $"userId={user.Id}&token={EncodeToken(token)}";

        await emailSender.SendAsync(
            user.Email!,
            "Confirm your email address",
            BuildEmailBody(user.FirstName, BuildLink("confirm-email", query), "Confirm your email address"),
            cancellationToken);
    }

    private string BuildLink(string path, string query)
    {
        var baseUrl = configuration["Frontend:BaseUrl"]?.TrimEnd('/') ?? "http://localhost:3000";

        return $"{baseUrl}/{path}?{query}";
    }

    private static string BuildEmailBody(string firstName, string link, string callToAction) =>
        $"<p>Hi {System.Net.WebUtility.HtmlEncode(firstName)},</p><p><a href=\"{link}\">{callToAction}</a></p>";

    /// <summary>Identity tokens contain characters that do not survive a URL untouched.</summary>
    private static string EncodeToken(string token) =>
        WebEncoders.Base64UrlEncode(Encoding.UTF8.GetBytes(token));

    private static string DecodeToken(string token)
    {
        try
        {
            return Encoding.UTF8.GetString(WebEncoders.Base64UrlDecode(token));
        }
        catch (FormatException)
        {
            return string.Empty;
        }
    }

    private async Task<UserResponse> ToUserResponseAsync(ApplicationUser user) => new(
        user.Id,
        user.Email ?? string.Empty,
        user.FirstName,
        user.LastName,
        user.FullName,
        user.EmailConfirmed,
        user.PreferredLanguage,
        user.TimeZone,
        [.. await userManager.GetRolesAsync(user)]);

    private static ValidationError ToValidationError(IdentityResult result) =>
        new(result.Errors
            .GroupBy(e => e.Code, StringComparer.Ordinal)
            .ToDictionary(g => g.Key, g => g.Select(e => e.Description).ToArray(), StringComparer.Ordinal));
}