using System.Security.Claims;

using Tiendaza.Api.Modules.Identity.Contracts;
using Tiendaza.Api.Modules.Identity.Services;
using Tiendaza.Api.Shared.Errors;
using Tiendaza.Api.Shared.RateLimiting;
using Tiendaza.Api.Shared.Validation;


namespace Tiendaza.Api.Modules.Identity.Endpoints;

public static class AuthEndpoints
{
    private const string RefreshCookieName = "refresh_token";

    public static IEndpointRouteBuilder MapAuthEndpoints(this IEndpointRouteBuilder app)
    {
        // AllowAnonymous is applied endpoint by endpoint rather than on the group:
        // IAllowAnonymous on a group is inherited by every child and short-circuits the
        // authorization middleware, which would silently make /me and /change-password
        // public despite their RequireAuthorization().
        var group = app.MapGroup("/api/auth")
            .WithTags("Authentication");

        group.MapPost("/login", async (
                LoginRequest request,
                IAuthService authService,
                HttpContext context,
                CancellationToken cancellationToken) =>
            {
                var result = await authService.LoginAsync(request, cancellationToken);

                return result.ToHttpResult(tokens =>
                {
                    SetRefreshCookie(context, tokens);
                    return TypedResults.Ok(tokens.Response);
                });
            })
            .WithValidation<LoginRequest>()
            .RequireRateLimiting(RateLimitPolicies.Authentication)
            .AllowAnonymous()
            .WithSummary("Signs in and returns an access token; the refresh token is set as an HttpOnly cookie.");


        group.MapPost("/register", async (
                RegisterRequest request,
                IAuthService authService,
                CancellationToken cancellationToken) =>
            (await authService.RegisterAsync(request, cancellationToken)).ToHttpResult())
            .WithValidation<RegisterRequest>()
            .RequireRateLimiting(RateLimitPolicies.Authentication)
            .AllowAnonymous()
            .WithSummary("Creates a customer account and sends the confirmation email. Same answer whether or not the address exists.");

        group.MapPost("/refresh-token", async (
                IAuthService authService,
                HttpContext context,
                CancellationToken cancellationToken) =>
            {
                // Read from the cookie, never from the body: a refresh token that a page
                // can put in a request body is a refresh token JavaScript can read.
                var result = await authService.RefreshAsync(context.Request.Cookies[RefreshCookieName], cancellationToken);

                if (result.IsFailure)
                {
                    DeleteRefreshCookie(context);
                }

                return result.ToHttpResult(tokens =>
                {
                    SetRefreshCookie(context, tokens);
                    return TypedResults.Ok(tokens.Response);
                });
            })
            .RequireRateLimiting(RateLimitPolicies.Authentication)
            .AllowAnonymous()
            .WithSummary("Rotates the refresh token and issues a new access token.");

        group.MapPost("/logout", async (
                IAuthService authService,
                HttpContext context,
                CancellationToken cancellationToken) =>
            {
                var result = await authService.LogoutAsync(context.Request.Cookies[RefreshCookieName], cancellationToken);
                DeleteRefreshCookie(context);

                return result.ToHttpResult();
            })
            .AllowAnonymous()
            .WithSummary("Revokes the current refresh token chain and clears the cookie.");

        MapAccountEndpoints(group);
        MapAuthenticatedEndpoints(group);

        return app;
    }

    private static void MapAccountEndpoints(RouteGroupBuilder group)
    {
        group.MapPost("/confirm-email", async (
                ConfirmEmailRequest request,
                IAuthService authService,
                CancellationToken cancellationToken) =>
            (await authService.ConfirmEmailAsync(request, cancellationToken)).ToHttpResult())
            .WithValidation<ConfirmEmailRequest>()
            .AllowAnonymous()
            .WithSummary("Confirms an email address using the token from the confirmation email.");

        group.MapPost("/resend-confirmation", async (
                ResendConfirmationRequest request,
                IAuthService authService,
                CancellationToken cancellationToken) =>
            (await authService.ResendConfirmationAsync(request, cancellationToken)).ToHttpResult())
            .WithValidation<ResendConfirmationRequest>()
            .RequireRateLimiting(RateLimitPolicies.Authentication)
            .AllowAnonymous()
            .WithSummary("Resends the confirmation email. Always succeeds, to avoid revealing which addresses exist.");

        group.MapPost("/forgot-password", async (
                ForgotPasswordRequest request,
                IAuthService authService,
                CancellationToken cancellationToken) =>
            (await authService.ForgotPasswordAsync(request, cancellationToken)).ToHttpResult())
            .WithValidation<ForgotPasswordRequest>()
            .RequireRateLimiting(RateLimitPolicies.Authentication)
            .AllowAnonymous()
            .WithSummary("Starts a password reset. Always succeeds, to avoid revealing which addresses exist.");

        group.MapPost("/reset-password", async (
                ResetPasswordRequest request,
                IAuthService authService,
                CancellationToken cancellationToken) =>
            (await authService.ResetPasswordAsync(request, cancellationToken)).ToHttpResult())
            .WithValidation<ResetPasswordRequest>()
            .RequireRateLimiting(RateLimitPolicies.Authentication)
            .AllowAnonymous()
            .WithSummary("Completes a password reset and revokes every existing session.");
    }

    private static void MapAuthenticatedEndpoints(RouteGroupBuilder group)
    {
        group.MapPost("/change-password", async (
                ChangePasswordRequest request,
                ClaimsPrincipal principal,
                IAuthService authService,
                CancellationToken cancellationToken) =>
            {
                var userId = Guid.Parse(principal.FindFirstValue(ClaimTypes.NameIdentifier)!);

                return (await authService.ChangePasswordAsync(userId, request, cancellationToken)).ToHttpResult();
            })
            .WithValidation<ChangePasswordRequest>()
            .RequireAuthorization()
            .WithSummary("Changes the password of the signed-in user and revokes every existing session.");

        group.MapGet("/me", async (
                ClaimsPrincipal principal,
                IAuthService authService,
                CancellationToken cancellationToken) =>
            {
                var userId = Guid.Parse(principal.FindFirstValue(ClaimTypes.NameIdentifier)!);

                return (await authService.GetProfileAsync(userId, cancellationToken)).ToHttpResult();
            })
            .RequireAuthorization()
            .WithSummary("Returns the signed-in user's profile.");

    }


    private static void SetRefreshCookie(HttpContext context, AuthTokens tokens) =>
        context.Response.Cookies.Append(RefreshCookieName, tokens.RefreshToken, new CookieOptions
        {
            // Unreadable from JavaScript, so an XSS bug cannot steal the long-lived credential.
            HttpOnly = true,

            // Never sent over plain HTTP, so it cannot be captured on a hostile network.
            Secure = true,

            // Not attached to cross-site requests at all, which is what makes the refresh
            // endpoint safe from CSRF without a separate anti-forgery token.
            SameSite = SameSiteMode.Strict,

            // Sent only to the auth endpoints rather than on every API call.
            Path = "/api/auth",
            Expires = tokens.RefreshTokenExpiresAt
        });

    private static void DeleteRefreshCookie(HttpContext context) =>
        context.Response.Cookies.Delete(RefreshCookieName, new CookieOptions
        {
            HttpOnly = true,
            Secure = true,
            SameSite = SameSiteMode.Strict,
            Path = "/api/auth"
        });
}