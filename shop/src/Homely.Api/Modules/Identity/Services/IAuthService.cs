using Tiendaza.Api.Modules.Identity.Contracts;
using Tiendaza.Api.Shared.Results;

namespace Tiendaza.Api.Modules.Identity.Services;

public interface IAuthService
{
    Task<Result<AuthTokens>> LoginAsync(LoginRequest request, CancellationToken cancellationToken = default);

    Task<Result> RegisterAsync(RegisterRequest request, CancellationToken cancellationToken = default);


    Task<Result<AuthTokens>> RefreshAsync(string? refreshToken, CancellationToken cancellationToken = default);

    Task<Result> LogoutAsync(string? refreshToken, CancellationToken cancellationToken = default);

    Task<Result> ConfirmEmailAsync(ConfirmEmailRequest request, CancellationToken cancellationToken = default);

    Task<Result> ResendConfirmationAsync(ResendConfirmationRequest request, CancellationToken cancellationToken = default);

    Task<Result> ForgotPasswordAsync(ForgotPasswordRequest request, CancellationToken cancellationToken = default);

    Task<Result> ResetPasswordAsync(ResetPasswordRequest request, CancellationToken cancellationToken = default);

    Task<Result> ChangePasswordAsync(Guid userId, ChangePasswordRequest request, CancellationToken cancellationToken = default);

    Task<Result<UserResponse>> GetProfileAsync(Guid userId, CancellationToken cancellationToken = default);
}