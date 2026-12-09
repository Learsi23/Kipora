using Tiendaza.Api.Shared.Domain;
using Tiendaza.Api.Shared.MultiTenancy;

using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;

namespace Tiendaza.Api.Shared.Persistence.Interceptors;

/// <summary>
/// Stamps the tenant on insert and refuses to write to another tenant's rows.
/// <para>
/// Global query filters only protect reads. Without this interceptor an attacker who
/// gets an id from anywhere (a guessed sequential value, a leaked log, a shared
/// export) could update or delete a row belonging to another tenant, because
/// <c>Update</c> on a tracked entity never goes through a filtered query.
/// </para>
/// </summary>
public sealed class TenantInterceptor(ITenantContext tenantContext) : SaveChangesInterceptor
{
    public override ValueTask<InterceptionResult<int>> SavingChangesAsync(
        DbContextEventData eventData,
        InterceptionResult<int> result,
        CancellationToken cancellationToken = default)
    {
        if (eventData.Context is not null)
        {
            Apply(eventData.Context);
        }

        return base.SavingChangesAsync(eventData, result, cancellationToken);
    }

    public override InterceptionResult<int> SavingChanges(
        DbContextEventData eventData,
        InterceptionResult<int> result)
    {
        if (eventData.Context is not null)
        {
            Apply(eventData.Context);
        }

        return base.SavingChanges(eventData, result);
    }

    private void Apply(DbContext context)
    {
        var currentTenant = tenantContext.TenantId;

        foreach (var entry in context.ChangeTracker.Entries<ITenantEntity>())
        {
            switch (entry.State)
            {
                case EntityState.Added:
                    if (entry.Entity.TenantId == Guid.Empty)
                    {
                        entry.Entity.TenantId = currentTenant;
                    }
                    else if (entry.Entity.TenantId != currentTenant)
                    {
                        throw new CrossTenantWriteException(entry.Entity.GetType(), entry.Entity.TenantId, currentTenant);
                    }

                    break;

                case EntityState.Modified:
                case EntityState.Deleted:
                    if (entry.Entity.TenantId != currentTenant)
                    {
                        throw new CrossTenantWriteException(entry.Entity.GetType(), entry.Entity.TenantId, currentTenant);
                    }

                    // The tenant of an existing row is never a legitimate update.
                    entry.Property(nameof(ITenantEntity.TenantId)).IsModified = false;
                    break;

                default:
                    break;
            }
        }
    }
}

/// <summary>
/// Deliberately an exception and not a validation error: reaching this point means a
/// bug or an attack, never ordinary user input.
/// </summary>
public sealed class CrossTenantWriteException(Type entityType, Guid attempted, Guid current)
    : InvalidOperationException(
        $"Blocked a write to {entityType.Name} owned by tenant {attempted} from tenant {current}.");