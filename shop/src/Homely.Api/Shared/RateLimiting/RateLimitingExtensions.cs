using System.Globalization;
using System.Security.Claims;
using System.Threading.RateLimiting;


namespace Tiendaza.Api.Shared.RateLimiting;

public static class RateLimitingExtensions
{
    public static IServiceCollection AddCustomRateLimiting(this IServiceCollection services, IConfiguration configuration)
    {
        // Configurable so that a load test, an integration suite or a customer with an
        // unusual traffic shape does not need a code change.
        var globalLimit = configuration.GetValue("RateLimiting:GlobalPermitLimit", 100);
        var authLimit = configuration.GetValue("RateLimiting:AuthPermitLimit", 5);
        var searchLimit = configuration.GetValue("RateLimiting:SearchPermitLimit", 60);
        var checkoutLimit = configuration.GetValue("RateLimiting:CheckoutPermitLimit", 10);
        var lookupLimit = configuration.GetValue("RateLimiting:LookupPermitLimit", 20);
        var backOfficeLimit = configuration.GetValue("RateLimiting:BackOfficePermitLimit", 120);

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

            // Sliding window: no burst at the edge of each minute (a fixed window allows
            // twice the limit across a boundary).
            options.AddPolicy(RateLimitPolicies.Search, context =>
                RateLimitPartition.GetSlidingWindowLimiter(GetPartitionKey(context), _ => new SlidingWindowRateLimiterOptions
                {
                    PermitLimit = searchLimit, Window = TimeSpan.FromMinutes(1), SegmentsPerWindow = 6, QueueLimit = 0
                }));

            options.AddPolicy(RateLimitPolicies.Checkout, context => Fixed(context, checkoutLimit));
            options.AddPolicy(RateLimitPolicies.Lookup, context => Fixed(context, lookupLimit));

            // Token bucket for the back office: an agent may do a quick burst of lookups
            // (refill 2 per second) but cannot run a sustained flood.
            options.AddPolicy(RateLimitPolicies.BackOffice, context =>
                RateLimitPartition.GetTokenBucketLimiter(GetPartitionKey(context), _ => new TokenBucketRateLimiterOptions
                {
                    TokenLimit = backOfficeLimit, TokensPerPeriod = 2, ReplenishmentPeriod = TimeSpan.FromSeconds(1),
                    QueueLimit = 0, AutoReplenishment = true
                }));
        });
    }

    private static RateLimitPartition<string> Fixed(HttpContext context, int limit) =>
        RateLimitPartition.GetFixedWindowLimiter(GetPartitionKey(context), _ => new FixedWindowRateLimiterOptions
        {
            PermitLimit = limit, Window = TimeSpan.FromMinutes(1), QueueLimit = 0
        });

    /// <summary>
    /// Authenticated callers are limited per account, anonymous ones per address, so one
    /// noisy address cannot spend another user's budget.
    /// </summary>
    private static string GetPartitionKey(HttpContext context) =>
        context.User.FindFirstValue(ClaimTypes.NameIdentifier)
        ?? context.Connection.RemoteIpAddress?.ToString()
        ?? "unknown";
}