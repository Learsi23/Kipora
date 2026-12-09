using Microsoft.EntityFrameworkCore;

using Npgsql;

using Tiendaza.Api.Shared.MultiTenancy;
using Tiendaza.Api.Shared.Persistence;
using Tiendaza.Api.Shared.Results;

using Tiendaza.Api.Shared.Time;

namespace Tiendaza.Api.Modules.Sales;

public sealed record SalesRow(string Key, int Orders, int Units, decimal Revenue);

public sealed record SalesTotals(int Orders, decimal Revenue, decimal Refunded, decimal AverageOrder);

public sealed record SalesSummary(DateOnly From, DateOnly To, string GroupBy, SalesTotals Totals, IReadOnlyList<SalesRow> Rows);

public sealed record PeriodComparison(SalesTotals A, SalesTotals B, decimal? RevenueChangePercent, decimal? OrdersChangePercent);

public sealed record Dashboard(
    decimal RevenueToday, decimal Revenue7Days, decimal Revenue30Days, int OrdersToday,
    int PendingPayment, int AwaitingShipment, int LowStockProducts, decimal? AverageRating30Days, decimal Refunded30Days);

/// <summary>
/// Sales figures, computed by PostgreSQL with GROUP BY over tens of thousands of rows.
/// Nothing here loads orders into memory: the database adds up, the API returns a few rows.
/// That is also what makes the AI analyst reliable: it asks for figures, it never counts.
/// <para>
/// "Revenue" is the value of the goods sold (excluding shipping, before refunds). Only
/// paid, shipped or delivered orders count. Dates are days in the shop's own time zone (see ShopClock),
/// and both ends of a range are included.
/// </para>
/// </summary>
public sealed class SalesService(AppDbContext db, ITenantContext tenant, TimeProvider clock, ShopClock shopClock)
{
    private const string Sold = "o.status IN ('Paid', 'Shipped', 'Delivered')";
    // The zone is a parameter (the shop's IANA id from ShopClock), never text pasted into the SQL.
    private const string LocalDate = "(o.created_at AT TIME ZONE @zone)";

    /// <summary>The only GROUP BY expressions allowed: the client picks a name, never SQL.</summary>
    private static readonly Dictionary<string, (string Key, string Join, bool ByDate)> Groupings = new(StringComparer.OrdinalIgnoreCase)
    {
        ["product"] = ("l.name", "", false),
        ["category"] = ("c.name", "JOIN products p ON p.id = l.product_id JOIN categories c ON c.id = p.category_id", false),
        ["brand"] = ("b.name", "JOIN products p ON p.id = l.product_id JOIN brands b ON b.id = p.brand_id", false),
        ["day"] = ($"to_char({LocalDate}, 'YYYY-MM-DD')", "", true),
        ["month"] = ($"to_char({LocalDate}, 'YYYY-MM')", "", true),
    };

    public async Task<Result<SalesSummary>> SummaryAsync(DateOnly from, DateOnly to, string groupBy, int top, CancellationToken ct)
    {
        if (to < from || to.DayNumber - from.DayNumber > 800)
        {
            return Error.Validation("sales.range", "'to' must be after 'from', and the range at most about two years.");
        }

        if (!Groupings.TryGetValue(groupBy, out var g))
        {
            return Error.Validation("sales.group_by", $"groupBy must be one of: {string.Join(", ", Groupings.Keys)}.");
        }

        top = Math.Clamp(top, 1, 400);
        var zone = await ZoneIdAsync(ct);
        var sql = $"""
            SELECT {g.Key} AS key, COUNT(DISTINCT o.id)::int AS orders, SUM(l.quantity)::int AS units, SUM(l.line_total) AS revenue
            FROM order_lines l
            JOIN orders o ON o.id = l.order_id
            {g.Join}
            WHERE o.tenant_id = @tenant AND {Sold} AND {LocalDate} >= @from AND {LocalDate} < @to
            GROUP BY 1
            ORDER BY {(g.ByDate ? "1" : "revenue DESC")}
            LIMIT @top
            """;

        var rows = await db.Database.SqlQueryRaw<SalesRow>(sql, Parameters(zone, from, to, ("top", top))).ToListAsync(ct);
        return new SalesSummary(from, to, groupBy.ToLowerInvariant(), await TotalsAsync(zone, from, to, ct), rows);
    }

    public async Task<Result<PeriodComparison>> CompareAsync(DateOnly aFrom, DateOnly aTo, DateOnly bFrom, DateOnly bTo, CancellationToken ct)
    {
        if (aTo < aFrom || bTo < bFrom)
        {
            return Error.Validation("sales.range", "Each period needs 'to' after 'from'.");
        }

        var zone = await ZoneIdAsync(ct);
        var a = await TotalsAsync(zone, aFrom, aTo, ct);
        var b = await TotalsAsync(zone, bFrom, bTo, ct);

        // The percentage is computed here, not by the model: arithmetic is the database's job.
        static decimal? Change(decimal before, decimal after) =>
            before == 0 ? null : Math.Round((after - before) / before * 100, 1);

        return new PeriodComparison(a, b, Change(a.Revenue, b.Revenue), Change(a.Orders, b.Orders));
    }

    public async Task<Dashboard> DashboardAsync(CancellationToken ct)
    {
        var shopToday = await shopClock.TodayAsync(ct);
        var (zone, today) = (shopToday.TimeZone, shopToday.Date);
        var day = await TotalsAsync(zone, today, today, ct);
        var week = await TotalsAsync(zone, today.AddDays(-6), today, ct);
        var month = await TotalsAsync(zone, today.AddDays(-29), today, ct);
        var since = clock.GetUtcNow().AddDays(-30);

        return new Dashboard(
            day.Revenue, week.Revenue, month.Revenue, day.Orders,
            await db.Orders.CountAsync(o => o.Status == Orders.Domain.OrderStatus.Pending, ct),
            await db.Orders.CountAsync(o => o.Status == Orders.Domain.OrderStatus.Paid, ct),
            await db.Products.CountAsync(p => p.IsActive && p.Stock < 5, ct),
            await db.Reviews.Where(r => r.CreatedAt >= since).Select(r => (decimal?)r.Rating).AverageAsync(ct) is { } avg ? Math.Round(avg, 2) : null,
            await db.Refunds.Where(r => r.CreatedAt >= since).SumAsync(r => r.Amount, ct));
    }

    private async Task<string> ZoneIdAsync(CancellationToken ct) => ShopClock.IanaId(await shopClock.ZoneAsync(ct));

    private async Task<SalesTotals> TotalsAsync(string zone, DateOnly from, DateOnly to, CancellationToken ct)
    {
        var sql = $"""
            SELECT COUNT(*)::int AS orders, COALESCE(SUM(o.subtotal), 0) AS revenue, COALESCE(SUM(o.refunded), 0) AS refunded,
                   COALESCE(ROUND(AVG(o.total), 2), 0) AS average_order
            FROM orders o
            WHERE o.tenant_id = @tenant AND {Sold} AND {LocalDate} >= @from AND {LocalDate} < @to
            """;
        return await db.Database.SqlQueryRaw<SalesTotals>(sql, Parameters(zone, from, to)).SingleAsync(ct);
    }

    private object[] Parameters(string zone, DateOnly from, DateOnly to, params (string Name, object Value)[] extra) =>
    [
        new NpgsqlParameter("tenant", tenant.TenantId),
        new NpgsqlParameter("zone", zone),
        new NpgsqlParameter("from", from.ToDateTime(TimeOnly.MinValue)),
        // 'to' is inclusive for people ("1 to 30 November"), so the SQL compares with the next day.
        new NpgsqlParameter("to", to.AddDays(1).ToDateTime(TimeOnly.MinValue)),
        .. extra.Select(e => new NpgsqlParameter(e.Name, e.Value))
    ];
}
