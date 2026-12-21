using Starter.Api.Shared.Domain;
using Starter.Api.Shared.MultiTenancy;
using Starter.Api.Shared.Persistence;
using Starter.Api.Shared.Persistence.Interceptors;

using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

using Shouldly;

namespace Starter.IntegrationTests;

/// <summary>
/// These tests are the multi-tenancy feature. Query filters and interceptors are easy to
/// write and easy to silently break — a missing interface on one entity, a stray
/// IgnoreQueryFilters — and nothing else in the system notices.
/// </summary>
[Collection(nameof(IntegrationTestCollection))]
public sealed class TenantIsolationTests(IntegrationTestFactory factory)
{
    private static readonly Guid TenantA = TenantConstants.SystemTenantId;
    private static readonly Guid TenantB = new("00000000-0000-0000-0000-0000000000b2");

    [Fact]
    public async Task Queries_return_only_the_current_tenants_rows()
    {
        var (recordA, recordB) = await SeedOneRecordPerTenantAsync();

        var visibleToA = await QueryAsAsync(TenantA, db => db.Addresses.Select(p => p.Id).ToListAsync());
        var visibleToB = await QueryAsAsync(TenantB, db => db.Addresses.Select(p => p.Id).ToListAsync());

        visibleToA.ShouldContain(recordA);
        visibleToA.ShouldNotContain(recordB);

        visibleToB.ShouldContain(recordB);
        visibleToB.ShouldNotContain(recordA);
    }

    [Fact]
    public async Task Reading_another_tenants_row_by_id_returns_nothing()
    {
        var (_, recordB) = await SeedOneRecordPerTenantAsync();

        var found = await QueryAsAsync(TenantA, db => db.Addresses.FirstOrDefaultAsync(p => p.Id == recordB));

        // Not a 403 but a 404-shaped result: confirming that an id exists elsewhere is
        // itself a leak.
        found.ShouldBeNull();
    }

    [Fact]
    public async Task Writing_to_another_tenants_row_is_blocked()
    {
        var (_, recordB) = await SeedOneRecordPerTenantAsync();

        // Loaded without filters to simulate an id that reached the caller some other way;
        // the write guard, not the read filter, is what has to stop this.
        var exception = await Should.ThrowAsync<CrossTenantWriteException>(async () =>
            await RunAsAsync(TenantA, async db =>
            {
                var address = await db.Addresses.IgnoreQueryFilters().FirstAsync(a => a.Id == recordB);
                address.City = "Hijacked";

                await db.SaveChangesAsync();
            }));

        exception.Message.ShouldContain("Blocked a write");
    }

    [Fact]
    public async Task Inserted_rows_are_stamped_with_the_current_tenant()
    {
        var id = Guid.CreateVersion7();

        await RunAsAsync(TenantB, async db =>
        {
            // TenantId is left unset on purpose: the interceptor is expected to fill it in.
            db.Addresses.Add(NewAddress(id, "Stamped", tenantId: null));

            await db.SaveChangesAsync();
        });

        var stored = await QueryAsAsync(TenantB, db =>
            db.Addresses.IgnoreQueryFilters().FirstAsync(p => p.Id == id));

        stored.TenantId.ShouldBe(TenantB);
    }

    private static Address NewAddress(Guid id, string city, Guid? tenantId) => new()
    {
        Id = id,
        FirstName = "Test",
        LastName = "Tenant",
        Line1 = "Street 1",
        City = city,
        PostalCode = "11122",
        CountryCode = "SE",
        TenantId = tenantId ?? Guid.Empty
    };

    private async Task<(Guid RecordA, Guid RecordB)> SeedOneRecordPerTenantAsync()
    {
        await EnsureTenantExistsAsync(TenantB);

        var recordA = Guid.CreateVersion7();
        var recordB = Guid.CreateVersion7();

        await RunAsAsync(TenantA, async db =>
        {
            db.Addresses.Add(NewAddress(recordA, "A", TenantA));
            await db.SaveChangesAsync();
        });

        await RunAsAsync(TenantB, async db =>
        {
            db.Addresses.Add(NewAddress(recordB, "B", TenantB));
            await db.SaveChangesAsync();
        });

        return (recordA, recordB);
    }

    private async Task EnsureTenantExistsAsync(Guid tenantId) =>
        await factory.WithScopeAsync(async provider =>
        {
            var db = provider.GetRequiredService<AppDbContext>();

            if (!await db.Tenants.AnyAsync(t => t.Id == tenantId))
            {
                db.Tenants.Add(new Tenant { Id = tenantId, Slug = $"tenant-{tenantId:N}"[..20], Name = "Tenant B" });
                await db.SaveChangesAsync();
            }

            return true;
        });

    /// <summary>Runs a query with the tenant context pinned to <paramref name="tenantId"/>.</summary>
    private Task<T> QueryAsAsync<T>(Guid tenantId, Func<AppDbContext, Task<T>> query) =>
        factory.WithScopeAsync(provider =>
        {
            provider.GetRequiredService<ITenantContext>().SetTenant(tenantId);

            return query(provider.GetRequiredService<AppDbContext>());
        });

    /// <summary>Runs a unit of work with the tenant context pinned to <paramref name="tenantId"/>.</summary>
    private Task<bool> RunAsAsync(Guid tenantId, Func<AppDbContext, Task> action) =>
        factory.WithScopeAsync(async provider =>
        {
            provider.GetRequiredService<ITenantContext>().SetTenant(tenantId);

            await action(provider.GetRequiredService<AppDbContext>());

            return true;
        });
}