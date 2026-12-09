using Tiendaza.Api.Shared.Results;


namespace Tiendaza.Api.Shared.Errors;

/// <summary>
/// The single place where a domain failure becomes an HTTP status. Endpoints never
/// choose a status code themselves, so the API answers consistently everywhere.
/// </summary>
public static class ResultExtensions
{
    public static IResult ToHttpResult<TValue>(this Result<TValue> result) =>
        result.IsSuccess ? TypedResults.Ok(result.Value) : Problem(result.Error);

    public static IResult ToHttpResult<TValue>(this Result<TValue> result, Func<TValue, IResult> onSuccess) =>
        result.IsSuccess ? onSuccess(result.Value) : Problem(result.Error);

    public static IResult ToHttpResult(this Result result) =>
        result.IsSuccess ? TypedResults.NoContent() : Problem(result.Error);

    /// <summary>Turns a bare error into its HTTP response, for the rare endpoint that
    /// decides on one without a Result.</summary>
    public static IResult ToProblem(this Error error) => Problem(error);

    private static IResult Problem(Error error)
    {
        if (error is ValidationError validationError)
        {
            return TypedResults.ValidationProblem(
                validationError.Errors,
                detail: validationError.Description,
                extensions: Extensions(error));
        }

        var status = error.Type switch
        {
            ErrorType.NotFound => StatusCodes.Status404NotFound,
            ErrorType.Conflict => StatusCodes.Status409Conflict,
            ErrorType.Unauthorized => StatusCodes.Status401Unauthorized,
            ErrorType.Forbidden => StatusCodes.Status403Forbidden,
            _ => StatusCodes.Status400BadRequest
        };

        return TypedResults.Problem(
            detail: error.Description,
            statusCode: status,
            title: error.Code,
            type: $"https://httpstatuses.io/{status}",
            extensions: Extensions(error));
    }

    /// <summary>
    /// The stable error code travels as its own member so clients can branch on it
    /// without parsing a human-readable sentence that is free to change.
    /// </summary>
    private static Dictionary<string, object?> Extensions(Error error) =>
        new(StringComparer.Ordinal) { ["errorCode"] = error.Code };
}