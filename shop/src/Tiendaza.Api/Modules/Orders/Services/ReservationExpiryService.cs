using Microsoft.EntityFrameworkCore;

using Tiendaza.Api.Modules.Orders.Domain;
using Tiendaza.Api.Shared.MultiTenancy;
using Tiendaza.Api.Shared.Persistence;

namespace Tiendaza.Api.Modules.Orders.Services;

/// <summary>
/// Checkout reserves stock before the payment. Someone who abandons the payment page must
/// not keep those units forever: every minute, orders still unpaid after
/// <c>Checkout:ReservationMinutes</c> are cancelled and their stock goes back on sale.
/// <para>
/// It works shop by shop, setting the tenant for each one, because Row-Level Security lets
/// a connection without a tenant see nothing at all, background jobs included.
/// </para>
/// </summary>
public sealed class ReservationExpiryService(IServiceScopeFactory scopes, IConfiguration configuration, TimeProvider clock,
    ILogger<ReservationExpiryService> logger) : BackgroundService
{
    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        var minutes = configuration.GetValue("Checkout:ReservationMinutes", 30);
        using var timer = new PeriodicTimer(TimeSpan.FromMinutes(1), clock);

        do
        {
            try
            {
                await ExpireAsync(TimeSpan.FromMinutes(minutes), stoppingToken);
            }
            catch (Exception e) when (e is not OperationCanceledException)
            {
                logger.LogError(e, "Expiring unpaid orders failed; trying again in a minute.");
            }
        }
        while (await timer.WaitForNextTickAsync(stoppingToken));
    }

    public async Task<int> ExpireAsync(TimeSpan after, CancellationToken ct)
    {
        List<Guid> tenantIds;
        await using (var scope = scopes.CreateAsyncScope())
        {
            tenantIds = await scope.ServiceProvider.GetRequiredService<AppDbContext>().Tenants
                .Where(t => t.IsActive).Select(t => t.Id).ToListAsync(ct);
        }

        var expired = 0;
        foreach (var tenantId in tenantIds)
        {
            await using var scope = scopes.CreateAsyncScope();
            scope.ServiceProvider.GetRequiredService<ITenantContext>().SetTenant(tenantId);
            var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
            var orders = scope.ServiceProvider.GetRequiredService<OrderService>();

            var cutoff = clock.GetUtcNow() - after;
            var stale = await db.Orders.Where(o => o.Status == OrderStatus.Pending && o.CreatedAt < cutoff)
                .Select(o => o.Number).Take(200).ToListAsync(ct);

            foreach (var number in stale)
            {
                if ((await orders.CancelAsync(number, ct)).IsSuccess)
                {
                    expired++;
                    logger.LogInformation("Order {Number} was never paid: cancelled, stock released.", number);
                }
            }
        }

        return expired;
    }
}
