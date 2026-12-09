using System.Globalization;

using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Caching.Memory;

using Tiendaza.Api.Shared.MultiTenancy;
using Tiendaza.Api.Shared.Persistence;

namespace Tiendaza.Api.Shared.Time;

/// <summary>A period with both ends included, as people say it ("1 to 30 November").</summary>
public sealed record DateRange(DateOnly From, DateOnly To);

/// <summary>"Now" for one shop: its time zone, its date, and the usual periods already worked out.</summary>
public sealed record ShopToday(
    string TimeZone,
    DateOnly Date,
    string Weekday,
    DateTimeOffset LocalTime,
    DateRange ThisMonth,
    DateRange LastMonth,
    DateRange ThisYear,
    DateRange Last7Days,
    DateRange Last30Days);

/// <summary>
/// The shop's clock. A day in the shop is a day in the shop's own time zone (an order at 00:30
/// in Stockholm belongs to that Swedish day, not to the previous UTC one), and every shop keeps
/// its zone in <see cref="TenantSettings.TimeZone"/>. Sales figures, the back office's AI chat
/// and the agents' "today" tool all read the date from here, so they always agree.
/// </summary>
public sealed class ShopClock(AppDbContext db, ITenantContext tenant, TimeProvider clock, IMemoryCache cache)
{
    /// <summary>The shop's IANA time zone id, e.g. "Europe/Stockholm". Falls back to UTC if the setting is missing or unknown.</summary>
    public async Task<TimeZoneInfo> ZoneAsync(CancellationToken ct)
    {
        return (await cache.GetOrCreateAsync($"shop-zone:{tenant.TenantId}", async entry =>
        {
            entry.AbsoluteExpirationRelativeToNow = TimeSpan.FromMinutes(5);
            var id = await db.TenantSettings.Select(s => s.TimeZone).FirstOrDefaultAsync(ct);
            return id is not null && TimeZoneInfo.TryFindSystemTimeZoneById(id, out var zone) ? zone : TimeZoneInfo.Utc;
        }))!;
    }

    public async Task<ShopToday> TodayAsync(CancellationToken ct)
    {
        var zone = await ZoneAsync(ct);
        var local = TimeZoneInfo.ConvertTime(clock.GetUtcNow(), zone);
        var today = DateOnly.FromDateTime(local.DateTime);
        var monthStart = new DateOnly(today.Year, today.Month, 1);

        return new ShopToday(
            IanaId(zone),
            today,
            today.DayOfWeek.ToString(),
            local,
            new DateRange(monthStart, today),
            new DateRange(monthStart.AddMonths(-1), monthStart.AddDays(-1)),
            new DateRange(new DateOnly(today.Year, 1, 1), today),
            new DateRange(today.AddDays(-6), today),
            new DateRange(today.AddDays(-29), today));
    }

    /// <summary>For a model: "Tuesday 2026-12-08, 18:17 (Europe/Stockholm)". With the time: asked "what time is it?", a model makes one up.</summary>
    public async Task<string> DescribeNowAsync(CancellationToken ct)
    {
        var t = await TodayAsync(ct);
        return $"{t.Weekday} {t.Date.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture)}, {t.LocalTime:HH:mm} ({t.TimeZone})";
    }

    /// <summary>Windows may hand back a Windows id ("W. Europe Standard Time"); PostgreSQL and people want the IANA one.</summary>
    public static string IanaId(TimeZoneInfo zone) =>
        zone.HasIanaId ? zone.Id : TimeZoneInfo.TryConvertWindowsIdToIanaId(zone.Id, out var iana) ? iana : "UTC";
}
