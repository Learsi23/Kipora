namespace Tiendaza.Api.Shared.Security;

/// <summary>The authenticated principal of the current request, if any.</summary>
public interface ICurrentUser
{
    Guid? UserId { get; }

    string? Email { get; }

    bool IsAuthenticated { get; }

    bool IsInRole(string role);
}