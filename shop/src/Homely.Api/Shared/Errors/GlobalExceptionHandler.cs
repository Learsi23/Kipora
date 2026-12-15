using Tiendaza.Api.Shared.Persistence.Interceptors;

using Microsoft.AspNetCore.Diagnostics;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;

namespace Tiendaza.Api.Shared.Errors;

/// <summary>
/// Turns anything unhandled into an RFC 9457 ProblemDetails response.
/// <para>
/// The response never carries the exception message or stack trace outside
/// Development: those routinely contain table names, file paths and connection details,
/// which is free reconnaissance for whoever triggered the error.
/// </para>
/// </summary>
public sealed class GlobalExceptionHandler(
    IProblemDetailsService problemDetailsService,
    IHostEnvironment environment,
    ILogger<GlobalExceptionHandler> logger) : IExceptionHandler
{
    public async ValueTask<bool> TryHandleAsync(
        HttpContext httpContext,
        Exception exception,
        CancellationToken cancellationToken)
    {
        var (status, title) = Map(exception);

        if (status >= StatusCodes.Status500InternalServerError)
        {
            logger.LogError(exception, "Unhandled exception on {Method} {Path}.",
                httpContext.Request.Method, httpContext.Request.Path);
        }
        else
        {
            logger.LogWarning(exception, "Request failed on {Method} {Path}.",
                httpContext.Request.Method, httpContext.Request.Path);
        }

        httpContext.Response.StatusCode = status;

        var problemDetails = new ProblemDetails
        {
            Status = status,
            Title = title,
            Type = $"https://httpstatuses.io/{status}",
            Instance = $"{httpContext.Request.Method} {httpContext.Request.Path}",
            Detail = environment.IsDevelopment() ? exception.ToString() : null
        };

        problemDetails.Extensions["traceId"] = httpContext.TraceIdentifier;

        return await problemDetailsService.TryWriteAsync(new ProblemDetailsContext
        {
            HttpContext = httpContext,
            Exception = exception,
            ProblemDetails = problemDetails
        });
    }

    private static (int Status, string Title) Map(Exception exception) => exception switch
    {
        // A malformed or unparseable body is the caller's mistake, not the server's, and
        // reporting it as 500 both misleads the client and pollutes error dashboards.
        BadHttpRequestException bad => (bad.StatusCode, "The request could not be read."),
        CrossTenantWriteException => (StatusCodes.Status403Forbidden, "Forbidden"),
        DbUpdateConcurrencyException => (StatusCodes.Status409Conflict, "The record was modified by someone else."),
        UnauthorizedAccessException => (StatusCodes.Status401Unauthorized, "Unauthorized"),
        OperationCanceledException => (StatusCodes.Status499ClientClosedRequest, "Request cancelled."),
        _ => (StatusCodes.Status500InternalServerError, "An unexpected error occurred.")
    };
}