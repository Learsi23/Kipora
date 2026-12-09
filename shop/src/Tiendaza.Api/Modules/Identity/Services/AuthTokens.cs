using Tiendaza.Api.Modules.Identity.Contracts;

namespace Tiendaza.Api.Modules.Identity.Services;

/// <summary>
/// Carries the refresh token plaintext back to the endpoint layer, which is the only
/// place that knows how to put it in a cookie. The service layer stays HTTP-free.
/// </summary>
public sealed record AuthTokens(AuthResponse Response, string RefreshToken, DateTimeOffset RefreshTokenExpiresAt);
