using Tiendaza.Api.Shared.MultiTenancy;
using Tiendaza.Api.Shared.Security;

using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;

namespace Tiendaza.Api.Shared.Persistence;

public sealed class TenantConfiguration : IEntityTypeConfiguration<Tenant>
{
    public void Configure(EntityTypeBuilder<Tenant> builder) =>
        // Globally unique: the slug is how a request picks a tenant before any tenant is known.
        builder.HasIndex(t => t.Slug).IsUnique();
}

public sealed class TenantSettingsConfiguration : IEntityTypeConfiguration<TenantSettings>
{
    public void Configure(EntityTypeBuilder<TenantSettings> builder) =>
        builder.HasIndex(s => s.TenantId).IsUnique();
}

public sealed class ApiKeyConfiguration : IEntityTypeConfiguration<ApiKey>
{
    public void Configure(EntityTypeBuilder<ApiKey> builder) =>
        // The prefix is the lookup key on every API-key request, and must identify exactly
        // one key across all tenants because it is presented before any tenant is known.
        builder.HasIndex(k => k.Prefix).IsUnique();
}

