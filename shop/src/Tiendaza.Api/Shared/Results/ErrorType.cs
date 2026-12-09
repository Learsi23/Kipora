namespace Tiendaza.Api.Shared.Results;

/// <summary>
/// Maps a domain failure onto an HTTP status without the domain knowing about HTTP.
/// </summary>
public enum ErrorType
{
    Failure = 0,      // 400
    Validation = 1,   // 400 + errors dictionary
    NotFound = 2,     // 404
    Conflict = 3,     // 409
    Unauthorized = 4, // 401
    Forbidden = 5     // 403
}