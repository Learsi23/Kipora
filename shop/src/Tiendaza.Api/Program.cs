using Tiendaza.Api.Modules.Assistants.Endpoints;
using Tiendaza.Api.Modules.Catalog.Endpoints;
using Tiendaza.Api.Modules.Identity.Endpoints;
using Tiendaza.Api.Modules.Orders.Endpoints;
using Tiendaza.Api.Modules.Payments.Endpoints;
using Tiendaza.Api.Modules.Sales;
using Tiendaza.Api.Shared.Ai;
using Tiendaza.Api.Shared.Extensions;
using Tiendaza.Api.Shared.RateLimiting;
using Tiendaza.Api.Shared.Security;

using Scalar.AspNetCore;

using Serilog;

var builder = WebApplication.CreateBuilder(args);

builder.Host.UseCustomSerilog();
builder.LimitRequests();

builder.Services
    .AddCustomShared()
    .AddCustomPersistence(builder.Configuration)
    .AddCustomIdentity(builder.Configuration)
    .AddCustomAuthorization()
    .AddCustomCors(builder.Configuration)
    .AddCustomRateLimiting(builder.Configuration)
    .AddCustomProblemDetails()
    .AddCustomOpenApi()
    .AddCustomHealthChecks(builder.Configuration)
    .AddCustomReverseProxy(builder.Configuration)
    .AddShop(builder.Configuration);

var app = builder.Build();

app.UseCustomPipeline();

app.MapAuthEndpoints();
app.MapCatalogEndpoints();
app.MapOrderEndpoints();
app.MapPaymentEndpoints();
app.MapSalesEndpoints();
app.MapApiKeyEndpoints();
app.MapAssistantEndpoints();

if (app.Configuration.IsKiporaConfigured())
{
    app.MapAiEndpoints();
}

app.MapCustomHealthChecks();

if (app.Environment.IsDevelopment())
{
    app.MapOpenApi().AllowAnonymous();
    app.MapScalarApiReference().AllowAnonymous();

    await app.MigrateAndSeedAsync();

    // dotnet run -- setup-keys: the API keys for the agents and the website, written to their files.
    if (args.Contains("setup-keys"))
    {
        await DevKeySetup.RunAsync(app);
        return;
    }

    // dotnet run -- import-pdf "file.pdf" "Title": a document for the bots, without the panel.
    if (Array.IndexOf(args, "import-pdf") is var at and >= 0 && at + 1 < args.Length)
    {
        await DevKeySetup.ImportPdfAsync(app, args[at + 1], at + 2 < args.Length ? args[at + 2] : null);
        return;
    }
}

try
{
    await app.RunAsync();
}
finally
{
    await Log.CloseAndFlushAsync();
}

/// <summary>Exposed so that WebApplicationFactory can bootstrap the app in tests.</summary>
public partial class Program;
