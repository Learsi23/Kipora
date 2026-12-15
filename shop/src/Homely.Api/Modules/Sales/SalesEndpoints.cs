using Tiendaza.Api.Shared.Errors;
using Tiendaza.Api.Shared.RateLimiting;
using Tiendaza.Api.Shared.Security;

namespace Tiendaza.Api.Modules.Sales;

public static class SalesEndpoints
{
    public static IEndpointRouteBuilder MapSalesEndpoints(this IEndpointRouteBuilder app)
    {
        var group = app.MapGroup("/api/admin/sales")
            .WithTags("Back office")
            .RequireAuthorization(AppPolicies.SalesRead)
            .RequireRateLimiting(RateLimitPolicies.BackOffice);

        group.MapGet("/summary", async (DateOnly from, DateOnly to, string? groupBy, int? top, SalesService sales, CancellationToken ct) =>
                (await sales.SummaryAsync(from, to, groupBy ?? "product", top ?? 10, ct)).ToHttpResult())
            .WithSummary("Sales between two dates (both included), grouped by product, category, brand, day or month.");

        group.MapGet("/compare", async (DateOnly aFrom, DateOnly aTo, DateOnly bFrom, DateOnly bTo, SalesService sales, CancellationToken ct) =>
                (await sales.CompareAsync(aFrom, aTo, bFrom, bTo, ct)).ToHttpResult())
            .WithSummary("Two periods side by side, with the percentage change computed by the API.");

        group.MapGet("/today", async (Shared.Time.ShopClock clock, CancellationToken ct) => TypedResults.Ok(await clock.TodayAsync(ct)))
            .WithSummary("Today in the shop's time zone, with this month, last month, this year and the last 7 and 30 days worked out.");

        group.MapGet("/dashboard", async (SalesService sales, CancellationToken ct) => TypedResults.Ok(await sales.DashboardAsync(ct)))
            .WithSummary("Today, last 7 and 30 days, and what needs attention.");

        return app;
    }
}
