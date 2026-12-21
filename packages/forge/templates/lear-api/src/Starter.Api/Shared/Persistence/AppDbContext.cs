// <forge:usings>
// </forge:usings>
using Starter.Api.Modules.Identity.Domain;
using Starter.Api.Shared.Auditing;
using Starter.Api.Shared.Domain;
using Starter.Api.Shared.MultiTenancy;
using Starter.Api.Shared.Persistence.Providers;
using Starter.Api.Shared.Security;
using Starter.Api.Shared.Storage;

using Microsoft.AspNetCore.Identity.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata;

namespace Starter.Api.Shared.Persistence;

/// <summary>
/// One context for the whole monolith. Modules stay separated by folder, configuration
/// class and an architecture test rather than by connection, which keeps transactions
/// and foreign keys working the way a single database should.
/// </summary>
public sealed class AppDbContext(
    DbContextOptions<AppDbContext> options,
    ITenantContext tenantContext,
    IDatabaseProviderStrategy databaseProvider)
    : IdentityDbContext<ApplicationUser, ApplicationRole, Guid>(options)
{
    /// <summary>
    /// Read by every tenant query filter. Exposed as a property so EF parameterises it
    /// per query instead of baking one request's tenant into the cached query plan.
    /// </summary>
    public Guid CurrentTenantId => tenantContext.TenantId;

    // Shared
    public DbSet<Tenant> Tenants => Set<Tenant>();
    public DbSet<TenantSettings> TenantSettings => Set<TenantSettings>();
    public DbSet<Address> Addresses => Set<Address>();
    public DbSet<MediaFile> MediaFiles => Set<MediaFile>();
    public DbSet<ApiKey> ApiKeys => Set<ApiKey>();
    public DbSet<TaxRate> TaxRates => Set<TaxRate>();

    // Identity
    public DbSet<RefreshToken> RefreshTokens => Set<RefreshToken>();


    // <forge:dbsets>
    // </forge:dbsets>

    // Audit trail
    public DbSet<AuditEvent> AuditEvents => Set<AuditEvent>();

    protected override void OnModelCreating(ModelBuilder builder)
    {
        base.OnModelCreating(builder);

        builder.ApplyConfigurationsFromAssembly(typeof(AppDbContext).Assembly);
        builder.ApplyProviderAwareConfigurations(typeof(AppDbContext).Assembly, databaseProvider);

        RenameIdentityTables(builder);
        ScopeIdentityUniquenessToTenant(builder);
        ReferenceUsersWithinTenant(builder);

        builder.ApplyGlobalFilters(this);
        builder.ApplyConcurrencyTokens(databaseProvider);
    }

    private static void RenameIdentityTables(ModelBuilder builder)
    {
        builder.Entity<ApplicationUser>().ToTable("users");
        builder.Entity<ApplicationRole>().ToTable("roles");
        builder.Entity<Microsoft.AspNetCore.Identity.IdentityUserRole<Guid>>().ToTable("user_roles");
        builder.Entity<Microsoft.AspNetCore.Identity.IdentityUserClaim<Guid>>().ToTable("user_claims");
        builder.Entity<Microsoft.AspNetCore.Identity.IdentityUserLogin<Guid>>().ToTable("user_logins");
        builder.Entity<Microsoft.AspNetCore.Identity.IdentityUserToken<Guid>>().ToTable("user_tokens");
        builder.Entity<Microsoft.AspNetCore.Identity.IdentityRoleClaim<Guid>>().ToTable("role_claims");
    }

    /// <summary>
    /// Identity's stock indexes make user names and role names unique across the whole
    /// database. Under multi-tenancy that means the first shop to register
    /// info@example.com locks that address out of every other shop, so both indexes are
    /// replaced by tenant-scoped ones.
    /// </summary>
    private static void ScopeIdentityUniquenessToTenant(ModelBuilder builder)
    {
        var user = builder.Entity<ApplicationUser>();
        RemoveIndexOn(user.Metadata, nameof(ApplicationUser.NormalizedUserName));
        RemoveIndexOn(user.Metadata, nameof(ApplicationUser.NormalizedEmail));

        user.HasIndex(u => new { u.TenantId, u.NormalizedUserName })
            .HasDatabaseName("ix_users_tenant_normalized_user_name")
            .IsUnique()
            // Soft-deleted rows are excluded so that deleting an account releases its
            // email for reuse instead of reserving it forever.
            .HasFilter(IndexFilters.NotDeleted);

        user.HasIndex(u => new { u.TenantId, u.NormalizedEmail })
            .HasDatabaseName("ix_users_tenant_normalized_email");

        var role = builder.Entity<ApplicationRole>();
        RemoveIndexOn(role.Metadata, nameof(ApplicationRole.NormalizedName));

        role.HasIndex(r => new { r.TenantId, r.NormalizedName })
            .HasDatabaseName("ix_roles_tenant_normalized_name")
            .IsUnique();
    }

    /// <summary>
    /// References to users are users of the SAME tenant: a composite foreign key
    /// (tenant_id, user_id) makes the database itself refuse anything else. They live here,
    /// not in their modules, because the user entity belongs to the Identity module.
    /// </summary>
    private static void ReferenceUsersWithinTenant(ModelBuilder builder)
    {
        // <forge:user-references>
        // </forge:user-references>
    }

    private static void RemoveIndexOn(IMutableEntityType entityType, string propertyName)
    {
        var property = entityType.FindProperty(propertyName);

        if (property is null)
        {
            return;
        }

        var index = entityType.FindIndex([property]);

        if (index is not null)
        {
            entityType.RemoveIndex(index);
        }
    }
}