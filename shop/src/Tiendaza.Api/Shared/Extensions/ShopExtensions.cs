using Tiendaza.Api.Modules.Catalog.Endpoints;
using Tiendaza.Api.Modules.Orders.Services;
using Tiendaza.Api.Modules.Payments.Services;
using Tiendaza.Api.Modules.Sales;
using Tiendaza.Api.Shared.Ai;
using Tiendaza.Api.Shared.Email;
using Tiendaza.Api.Shared.MultiTenancy;
using Tiendaza.Api.Shared.Persistence;

namespace Tiendaza.Api.Shared.Extensions;

public static class ShopExtensions
{
    public static IServiceCollection AddShop(this IServiceCollection services, IConfiguration configuration)
    {
        services.AddScoped<CheckoutService>();
        services.AddScoped<OrderService>();
        services.AddScoped<SalesService>();
        services.AddScoped<PaymentWebhookHandler>();
        services.AddScoped<DemoDataSeeder>();
        services.AddScoped<Modules.Assistants.Services.KnowledgeService>();
        services.AddScoped<Modules.Assistants.Services.InsightService>();

        if (configuration.GetValue("Checkout:ExpireReservations", true))
        {
            services.AddHostedService<ReservationExpiryService>();
        }

        // Real SMTP when configured (Mailpit in development), otherwise the log.
        if (!string.IsNullOrWhiteSpace(configuration["Email:SmtpHost"]))
        {
            services.AddScoped<IEmailSender, SmtpEmailSender>();
        }

        // Kipora is optional: without it the shop works, there is just no AI team.
        if (configuration.IsKiporaConfigured())
        {
            services.AddHttpClient<KiporaClient>(http => KiporaClient.Configure(http, configuration));
            services.AddScoped<IOrderEvents, KiporaOrderEvents>();
        }
        else
        {
            services.AddScoped<IOrderEvents, NoOrderEvents>();
        }

        // The public catalogue is the same for everyone, so it is cached for a minute.
        // It varies by the tenant header: two shops must never see each other's products.
        services.AddOutputCache(options =>
            options.AddPolicy(CatalogEndpoints.CachePolicy, policy => policy
                .Expire(TimeSpan.FromSeconds(60))
                .SetVaryByQuery("*")
                .SetVaryByHeader(TenantConstants.TenantHeader)
                .Tag(CatalogEndpoints.CachePolicy)));

        return services;
    }

    public static bool IsKiporaConfigured(this IConfiguration configuration) =>
        !string.IsNullOrWhiteSpace(configuration["Kipora:Url"]) && !string.IsNullOrWhiteSpace(configuration["Kipora:ApiKey"]);

    /// <summary>
    /// Small requests only: the biggest legitimate body is a 20-line checkout. A 1 GB upload
    /// would otherwise be read into memory before validation could refuse it.
    /// </summary>
    public static WebApplicationBuilder LimitRequests(this WebApplicationBuilder builder)
    {
        builder.WebHost.ConfigureKestrel(kestrel =>
        {
            kestrel.Limits.MaxRequestBodySize = 256 * 1024;
            kestrel.Limits.MaxRequestHeadersTotalSize = 32 * 1024;
            kestrel.Limits.RequestHeadersTimeout = TimeSpan.FromSeconds(15);

            // Kestrel writes "Server: Kestrel" after every middleware has run, so removing it
            // in SecurityHeadersMiddleware is too early. It is switched off here instead.
            kestrel.AddServerHeader = false;
        });
        return builder;
    }
}
