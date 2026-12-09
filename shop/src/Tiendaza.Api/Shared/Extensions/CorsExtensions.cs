namespace Tiendaza.Api.Shared.Extensions;

public static class CorsExtensions
{
    public const string PolicyName = "default";

    public static IServiceCollection AddCustomCors(this IServiceCollection services, IConfiguration configuration)
    {
        var origins = configuration.GetSection("Cors:AllowedOrigins").Get<string[]>() ?? [];

        return services.AddCors(options => options.AddPolicy(PolicyName, policy =>
        {
            if (origins.Length == 0)
            {
                // No origins configured means no browser client, so nothing is allowed.
                // Falling back to "allow everything" here is how an API ends up readable
                // by any page on the internet.
                return;
            }

            policy.WithOrigins(origins)
                .AllowAnyHeader()
                .AllowAnyMethod()
                // Required for the refresh cookie to be sent at all, and the reason the
                // origin list above can never be a wildcard: browsers refuse the
                // combination of credentials and "*".
                .AllowCredentials()
                .WithExposedHeaders("X-Correlation-Id");
        }));
    }
}