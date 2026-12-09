namespace Tiendaza.Api.Modules.Identity.Contracts;

public sealed record LoginRequest(string Email, string Password);

/// <summary>A customer signing up. Always gets the Customer role: nobody registers as an admin.</summary>
public sealed record RegisterRequest(string Email, string Password, string FirstName, string LastName);


public sealed record ForgotPasswordRequest(string Email);

public sealed record ResetPasswordRequest(string Email, string Token, string NewPassword);

public sealed record ChangePasswordRequest(string CurrentPassword, string NewPassword);

public sealed record ConfirmEmailRequest(Guid UserId, string Token);

public sealed record ResendConfirmationRequest(string Email);

/// <summary>
/// The refresh token is deliberately absent: it travels in an HttpOnly cookie so that
/// JavaScript on the page cannot read it, which is what limits the damage of an XSS bug.
/// </summary>
public sealed record AuthResponse(string AccessToken, int ExpiresInSeconds, UserResponse User);

public sealed record UserResponse(
    Guid Id,
    string Email,
    string FirstName,
    string LastName,
    string FullName,
    bool EmailConfirmed,
    string PreferredLanguage,
    string TimeZone,
    IReadOnlyCollection<string> Roles);