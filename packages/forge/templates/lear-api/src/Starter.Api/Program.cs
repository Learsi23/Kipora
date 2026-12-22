// <forge:usings>
// </forge:usings>
using Starter.Api.Modules.Identity.Endpoints;
using Starter.Api.Shared.Extensions;
using Starter.Api.Shared.RateLimiting;

using Kipora.Guard;

using Scalar.AspNetCore;

using Serilog;

var builder = WebApplication.CreateBuilder(args);

builder.Host.UseCustomSerilog();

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
    .AddCustomReverseProxy(builder.Configuration);

// <forge:services>
// </forge:services>

// Kipora Guard: tells Kipora about attacks and refuses the addresses the admin blocked.
// Off until KiporaGuard:Url, KiporaGuard:Source and KiporaGuard:Secret are set (user secrets).
builder.Services.AddKiporaGuard(builder.Configuration);

var app = builder.Build();

app.UseCustomPipeline();

app.MapAuthEndpoints();

// The alert pop-up for the admin panel: /kipora-guard/widget.js and /kipora-guard/alerts (role Admin).
app.MapKiporaGuard();

// <forge:endpoints>
// </forge:endpoints>

app.MapCustomHealthChecks();

if (app.Environment.IsDevelopment())
{
    app.MapOpenApi().AllowAnonymous();
    app.MapScalarApiReference().AllowAnonymous();

    await app.MigrateAndSeedAsync();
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