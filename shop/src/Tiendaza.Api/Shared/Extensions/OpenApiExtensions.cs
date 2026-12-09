using Microsoft.OpenApi;

namespace Tiendaza.Api.Shared.Extensions;

public static class OpenApiExtensions
{
    /// <summary>
    /// Uses the OpenAPI document generator built into ASP.NET Core rather than Swashbuckle,
    /// which has no supported release for current .NET versions. Scalar renders the UI.
    /// </summary>
    public static IServiceCollection AddCustomOpenApi(this IServiceCollection services) =>
        services.AddOpenApi(options => options.AddDocumentTransformer((document, _, _) =>
        {
            document.Info = new OpenApiInfo
            {
                Title = "Tiendaza API",
                Version = "v1",
                Description = "Multi-tenant API boilerplate: Identity, JWT with refresh rotation, and a product catalogue."
            };

            document.Components ??= new OpenApiComponents();
            document.Components.SecuritySchemes ??= new Dictionary<string, IOpenApiSecurityScheme>(StringComparer.Ordinal);

            document.Components.SecuritySchemes["Bearer"] = new OpenApiSecurityScheme
            {
                Type = SecuritySchemeType.Http,
                Scheme = "bearer",
                BearerFormat = "JWT",
                In = ParameterLocation.Header,
                Description = "Paste the access token returned by /api/auth/login."
            };

            document.Components.SecuritySchemes["ApiKey"] = new OpenApiSecurityScheme
            {
                Type = SecuritySchemeType.ApiKey,
                Name = Security.ApiKeyMiddleware.HeaderName,
                In = ParameterLocation.Header,
                Description = "Service-to-service key in the form <prefix>.<secret>."
            };

            return Task.CompletedTask;
        }));
}