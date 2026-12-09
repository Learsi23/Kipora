using System.Globalization;

using Serilog;
using Serilog.Events;

namespace Tiendaza.Api.Shared.Extensions;

public static class SerilogExtensions
{
    public static IHostBuilder UseCustomSerilog(this IHostBuilder host) =>
        host.UseSerilog((context, configuration) => configuration
            .ReadFrom.Configuration(context.Configuration)
            .Enrich.FromLogContext()
            .MinimumLevel.Information()
            .MinimumLevel.Override("Microsoft.AspNetCore", LogEventLevel.Warning)
            .MinimumLevel.Override("Microsoft.EntityFrameworkCore.Database.Command", LogEventLevel.Warning)
            // Invariant culture so a machine's regional settings never change how a
            // timestamp or a number appears in the logs.
            .WriteTo.Console(formatProvider: CultureInfo.InvariantCulture));
}