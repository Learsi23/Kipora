using Tiendaza.Api.Shared.Results;

namespace Tiendaza.Api.Modules.Identity.Services;

/// <summary>
/// Failure reasons are deliberately vague towards the caller. "Invalid credentials"
/// for both a wrong password and an unknown address stops the login endpoint from
/// being used to enumerate which emails have accounts.
/// </summary>
public static class AuthErrors
{

    public static readonly Error InvalidCredentials =
        Error.Unauthorized("Auth.InvalidCredentials", "Invalid email or password.");

    public static readonly Error EmailNotConfirmed =
        Error.Forbidden("Auth.EmailNotConfirmed", "Confirm your email address before signing in.");

    public static readonly Error AccountLocked =
        Error.Forbidden("Auth.AccountLocked", "This account is temporarily locked. Try again later.");

    public static readonly Error AccountDisabled =
        Error.Forbidden("Auth.AccountDisabled", "This account has been disabled.");

    public static readonly Error EmailAlreadyTaken =
        Error.Conflict("Auth.EmailAlreadyTaken", "An account with this email already exists.");

    public static readonly Error InvalidRefreshToken =
        Error.Unauthorized("Auth.InvalidRefreshToken", "The refresh token is missing, expired or already used.");

    public static readonly Error InvalidToken =
        Error.Failure("Auth.InvalidToken", "The token is invalid or has expired.");

    public static readonly Error UserNotFound =
        Error.NotFound("Auth.UserNotFound", "User not found.");

    public static readonly Error TenantNotResolved =
        Error.Failure("Auth.TenantNotResolved", "No tenant was resolved for this request.");
}