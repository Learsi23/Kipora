namespace Tiendaza.Api.Shared.Results;

/// <summary>
/// A validation failure carrying the per-field messages that become
/// the "errors" member of an RFC 9457 ProblemDetails response.
/// </summary>
public sealed record ValidationError : Error
{
    public ValidationError(IDictionary<string, string[]> errors)
        : base("Validation.General", "One or more validation errors occurred.", ErrorType.Validation)
    {
        Errors = errors;
    }

    public IDictionary<string, string[]> Errors { get; }
}