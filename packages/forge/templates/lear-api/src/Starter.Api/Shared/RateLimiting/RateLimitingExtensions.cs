using System.Globalization;
using System.Security.Claims;
using System.Threading.RateLimiting;


namespace Starter.Api.Shared.RateLimiting;

public static class RateLimitingExtensions
{
    public static IServiceCollection AddCustomRateLimiting(this IServiceCollection services, IConfiguration configuration)
    {
        // Configurable so that a load test, an integration suite or a customer with an
        // unusual traffic shape does not need a code change.
        var globalLimit = configuration.GetValue("RateLimiting:GlobalPermitLimit", 100);
        var authLimit = configuration.GetValue("RateLimiting:AuthPermitLimit", 5);

        return services.AddRateLimiter(options =>
        {
            options.RejectionStatusCode = StatusCodes.Status429TooManyRequests;

            // Tell the caller when to come back instead of leaving them to guess and retry
            // in a loop, which is what turns a rate limit into an outage.
            options.OnRejected = async (context, cancellationToken) =>
            {
                if (context.Lease.TryGetMetadata(MetadataName.RetryAfter, out var retryAfter))
                {
                    context.HttpContext.Response.Headers.RetryAfter =
                        ((int)retryAfter.TotalSeconds).ToString(NumberFormatInfo.InvariantInfo);
                }

                await context.HttpContext.Response.WriteAsync("Too many requests. Try again later.", cancellationToken);
            };

            options.GlobalLimiter = PartitionedRateLimiter.Create<HttpContext, string>(context =>
                RateLimitPartition.GetFixedWindowLimiter(
                    GetPartitionKey(context),
                    _ => new FixedWindowRateLimiterOptions
                    {
                        PermitLimit = globalLimit,
                        Window = TimeSpan.FromMinutes(1),
                        QueueLimit = 0
                    }));

            // Credential endpoints are limited per client address. The second dimension,
            // per account, is covered by Identity's lockout: an attacker spread across many
            // addresses still trips the lockout on the account being targeted, and a whole
            // office behind one NAT address is not locked out of the product by one
            // colleague fat-fingering their password.
            options.AddPolicy(RateLimitPolicies.Authentication, context =>
                RateLimitPartition.GetFixedWindowLimiter(
                    GetPartitionKey(context),
                    _ => new FixedWindowRateLimiterOptions
                    {
                        PermitLimit = authLimit,
                        Window = TimeSpan.FromMinutes(1),
                        QueueLimit = 0
                    }));
        });
    }

    /// <summary>
    /// Authenticated callers are limited per account, anonymous ones per address, so one
    /// noisy address cannot spend another user's budget.
    /// </summary>
    private static string GetPartitionKey(HttpContext context) =>
        context.User.FindFirstValue(ClaimTypes.NameIdentifier)
        ?? context.Connection.RemoteIpAddress?.ToString()
        ?? "unknown";
}