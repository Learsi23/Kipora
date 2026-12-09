namespace Tiendaza.Api.Shared.Results;

/// <summary>
/// A machine-readable failure. <paramref name="Code"/> is stable and safe to switch on
/// from a client; <paramref name="Description"/> is for humans and may change.
/// </summary>
public record Error(string Code, string Description, ErrorType Type)
{
    public static readonly Error None = new(string.Empty, string.Empty, ErrorType.Failure);

    public static Error Failure(string code, string description) => new(code, description, ErrorType.Failure);

    public static Error NotFound(string code, string description) => new(code, description, ErrorType.NotFound);

    public static Error Conflict(string code, string description) => new(code, description, ErrorType.Conflict);

    public static Error Unauthorized(string code, string description) => new(code, description, ErrorType.Unauthorized);

    public static Error Forbidden(string code, string description) => new(code, description, ErrorType.Forbidden);

    public static Error Validation(string code, string description) => new(code, description, ErrorType.Validation);
}