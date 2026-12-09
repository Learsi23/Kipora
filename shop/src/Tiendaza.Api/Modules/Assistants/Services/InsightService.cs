using Microsoft.EntityFrameworkCore;

using Tiendaza.Api.Modules.Orders.Domain;
using Tiendaza.Api.Shared.Persistence;

namespace Tiendaza.Api.Modules.Assistants.Services;

public sealed record LowStockItem(Guid ProductId, string Sku, string Name, int Stock, int SoldLastDays, double? DaysLeft);

public sealed record CatalogIssue(Guid ProductId, string Sku, string Name, string Issue);

public sealed record RiskyOrder(long Number, decimal Total, string ShipCountry, DateTimeOffset CreatedAt, IReadOnlyList<string> Reasons);

public sealed record RecentReview(long OrderNumber, int Rating, string Comment, DateTimeOffset CreatedAt);

/// <summary>
/// What the staff agents work from. Every number and every rule is computed here, in code and SQL:
/// the agents only explain, prioritise and write. A model never decides on its own that an order is risky.
/// </summary>
public sealed class InsightService(AppDbContext db, TimeProvider clock)
{
    private static readonly OrderStatus[] Sold = [OrderStatus.Paid, OrderStatus.Shipped, OrderStatus.Delivered];

    /// <summary>Products that run out within two weeks at the current pace (or are already out).</summary>
    public async Task<IReadOnlyList<LowStockItem>> LowStockAsync(int days, CancellationToken ct)
    {
        var since = clock.GetUtcNow().AddDays(-days);
        var sold = await db.OrderLines.AsNoTracking()
            .Where(l => db.Orders.Any(o => o.Id == l.OrderId && o.CreatedAt >= since && Sold.Contains(o.Status)))
            .GroupBy(l => l.ProductId)
            .Select(g => new { ProductId = g.Key, Units = g.Sum(l => l.Quantity) })
            .ToDictionaryAsync(x => x.ProductId, x => x.Units, ct);

        var products = await db.Products.AsNoTracking().Where(p => p.IsActive)
            .Select(p => new { p.Id, p.Sku, p.Name, p.Stock }).ToListAsync(ct);

        return products
            .Select(p =>
            {
                var units = sold.GetValueOrDefault(p.Id);
                double? left = units == 0 ? null : Math.Round(p.Stock / (units / (double)days), 1);
                return new LowStockItem(p.Id, p.Sku, p.Name, p.Stock, units, left);
            })
            .Where(i => i.Stock == 0 && i.SoldLastDays > 0 || i.DaysLeft is < 14)
            .OrderBy(i => i.DaysLeft ?? 0)
            .Take(30)
            .ToList();
    }

    public async Task<IReadOnlyList<CatalogIssue>> CatalogIssuesAsync(CancellationToken ct)
    {
        var products = await db.Products.AsNoTracking().Where(p => p.IsActive)
            .Select(p => new { p.Id, p.Sku, p.Name, p.Description, p.Stock }).ToListAsync(ct);

        var issues = new List<CatalogIssue>();
        issues.AddRange(products.Where(p => p.Description.Trim().Length < 40)
            .Select(p => new CatalogIssue(p.Id, p.Sku, p.Name, "The description is missing or very short.")));
        issues.AddRange(products.Where(p => p.Stock == 0)
            .Select(p => new CatalogIssue(p.Id, p.Sku, p.Name, "Out of stock, but still visible in the shop.")));
        issues.AddRange(products.GroupBy(p => p.Name.Trim().ToLowerInvariant()).Where(g => g.Count() > 1).SelectMany(g => g)
            .Select(p => new CatalogIssue(p.Id, p.Sku, p.Name, "Another product has exactly the same name.")));
        return issues.Take(100).ToList();
    }

    /// <summary>Paid, not shipped yet, and at least one signal. Each signal is a plain rule a person can check.</summary>
    public async Task<IReadOnlyList<RiskyOrder>> RiskyOrdersAsync(int days, CancellationToken ct)
    {
        var now = clock.GetUtcNow();
        var average = await db.Orders.AsNoTracking()
            .Where(o => o.CreatedAt >= now.AddDays(-90) && Sold.Contains(o.Status))
            .AverageAsync(o => (decimal?)o.Total, ct) ?? 0m;

        var orders = await db.Orders.AsNoTracking().Include(o => o.Lines)
            .Where(o => o.Status == OrderStatus.Paid && o.CreatedAt >= now.AddDays(-days))
            .OrderByDescending(o => o.CreatedAt).Take(2000).ToListAsync(ct);

        var since = now.AddDays(-days - 1);
        var perEmail = await db.Orders.AsNoTracking().Where(o => o.CreatedAt >= since)
            .GroupBy(o => o.Email).Where(g => g.Count() >= 3)
            .Select(g => new { g.Key, Count = g.Count() }).ToDictionaryAsync(x => x.Key, x => x.Count, ct);

        var risky = new List<RiskyOrder>();
        foreach (var o in orders)
        {
            var reasons = new List<string>();
            if (average > 0 && o.Total >= average * 4)
                reasons.Add($"Total {o.Total:0.00} kr is more than 4 times the average order ({average:0.00} kr).");
            if (o.Lines.FirstOrDefault(l => l.Quantity >= 5) is { } bulk)
                reasons.Add($"{bulk.Quantity} units of the same product ({bulk.Sku}).");
            if (perEmail.TryGetValue(o.Email, out var count))
                reasons.Add($"The same customer placed {count} orders in the last {days + 1} days.");
            if (!string.Equals(o.ShipCountry, "SE", StringComparison.OrdinalIgnoreCase))
                reasons.Add($"Ships outside Sweden ({o.ShipCountry}).");
            if (reasons.Count > 0)
                risky.Add(new RiskyOrder(o.Number, o.Total, o.ShipCountry, o.CreatedAt, reasons));
        }

        return risky.OrderByDescending(r => r.Reasons.Count).ThenByDescending(r => r.Total).Take(20).ToList();
    }

    public async Task<IReadOnlyList<RecentReview>> ReviewsAsync(int days, int maxRating, CancellationToken ct)
    {
        var since = clock.GetUtcNow().AddDays(-days);
        return await db.Reviews.AsNoTracking()
            .Where(r => r.CreatedAt >= since && r.Rating <= maxRating && r.Comment != null && r.Comment != "")
            .Join(db.Orders, r => r.OrderId, o => o.Id, (r, o) => new { o.Number, r.Rating, r.Comment, r.CreatedAt })
            .OrderBy(x => x.Rating).ThenByDescending(x => x.CreatedAt)
            .Take(30)
            .Select(x => new RecentReview(x.Number, x.Rating, x.Comment!, x.CreatedAt))
            .ToListAsync(ct);
    }
}
