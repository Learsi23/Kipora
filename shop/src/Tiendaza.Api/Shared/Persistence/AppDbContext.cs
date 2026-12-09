using Tiendaza.Api.Modules.Catalog.Domain;
using Tiendaza.Api.Modules.Identity.Domain;
using Tiendaza.Api.Modules.Orders.Domain;
using Tiendaza.Api.Modules.Payments.Domain;
using Tiendaza.Api.Shared.Auditing;
using Tiendaza.Api.Shared.Domain;
using Tiendaza.Api.Shared.MultiTenancy;
using Tiendaza.Api.Shared.Persistence.Providers;
using Tiendaza.Api.Shared.Security;

using Microsoft.AspNetCore.Identity.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata;

namespace Tiendaza.Api.Shared.Persistence;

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
    public DbSet<ApiKey> ApiKeys => Set<ApiKey>();

    // Identity
    public DbSet<RefreshToken> RefreshTokens => Set<RefreshToken>();

    // Catalog
    public DbSet<Category> Categories => Set<Category>();
    public DbSet<Brand> Brands => Set<Brand>();
    public DbSet<Product> Products => Set<Product>();

    // Orders, payments, refunds, reviews, emails sent to customers
    public DbSet<Order> Orders => Set<Order>();
    public DbSet<OrderLine> OrderLines => Set<OrderLine>();
    public DbSet<Payment> Payments => Set<Payment>();
    public DbSet<ProcessedWebhook> ProcessedWebhooks => Set<ProcessedWebhook>();
    public DbSet<Refund> Refunds => Set<Refund>();
    public DbSet<Review> Reviews => Set<Review>();
    public DbSet<CustomerEmail> CustomerEmails => Set<CustomerEmail>();

    // Assistants: the shop's chatbots, the documents they answer from, and the AI inbox.
    public DbSet<Modules.Assistants.Domain.Bot> Bots => Set<Modules.Assistants.Domain.Bot>();
    public DbSet<Modules.Assistants.Domain.KnowledgeDocument> KnowledgeDocuments => Set<Modules.Assistants.Domain.KnowledgeDocument>();
    public DbSet<Modules.Assistants.Domain.KnowledgeChunk> KnowledgeChunks => Set<Modules.Assistants.Domain.KnowledgeChunk>();
    public DbSet<Modules.Assistants.Domain.AiTask> AiTasks => Set<Modules.Assistants.Domain.AiTask>();

    // Audit trail
    public DbSet<AuditEvent> AuditEvents => Set<AuditEvent>();

    protected override void OnModelCreating(ModelBuilder builder)
    {
        base.OnModelCreating(builder);

        // Trigram search (ILIKE '%mug%' served by an index) and the order number sequence.
        builder.HasPostgresExtension("pg_trgm");
        builder.HasSequence<long>(Modules.Orders.Persistence.OrderConfiguration.NumberSequence).StartsAt(100001);

        builder.ApplyConfigurationsFromAssembly(typeof(AppDbContext).Assembly);
        builder.ApplyProviderAwareConfigurations(typeof(AppDbContext).Assembly, databaseProvider);

        RenameIdentityTables(builder);
        ScopeIdentityUniquenessToTenant(builder);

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