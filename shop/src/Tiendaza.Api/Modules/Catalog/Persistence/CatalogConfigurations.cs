using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;

using Tiendaza.Api.Modules.Catalog.Domain;
using Tiendaza.Api.Shared.Persistence;

namespace Tiendaza.Api.Modules.Catalog.Persistence;

public sealed class CategoryConfiguration : IEntityTypeConfiguration<Category>
{
    public void Configure(EntityTypeBuilder<Category> builder) =>
        builder.HasIndex(c => new { c.TenantId, c.Slug }).IsUnique().HasFilter(IndexFilters.NotDeleted);
}

public sealed class BrandConfiguration : IEntityTypeConfiguration<Brand>
{
    public void Configure(EntityTypeBuilder<Brand> builder) =>
        builder.HasIndex(b => new { b.TenantId, b.Slug }).IsUnique().HasFilter(IndexFilters.NotDeleted);
}

public sealed class ProductConfiguration : IEntityTypeConfiguration<Product>
{
    public void Configure(EntityTypeBuilder<Product> builder)
    {
        builder.HasIndex(p => new { p.TenantId, p.Slug }).IsUnique().HasFilter(IndexFilters.NotDeleted);
        builder.HasIndex(p => new { p.TenantId, p.Sku }).IsUnique().HasFilter(IndexFilters.NotDeleted);

        // The listing page filters by category and sorts by price: one index serves both.
        builder.HasIndex(p => new { p.TenantId, p.CategoryId, p.Price });
        builder.HasIndex(p => new { p.TenantId, p.BrandId });

        // GIN trigram indexes: "contains" searches over thousands of names without a full scan.
        builder.HasIndex(p => p.Name).HasMethod("gin").HasOperators("gin_trgm_ops").HasDatabaseName("ix_products_name_trgm");
        builder.HasIndex(p => p.Sku).HasMethod("gin").HasOperators("gin_trgm_ops").HasDatabaseName("ix_products_sku_trgm");

        // The database refuses negative stock even if a bug in the code tries it.
        builder.ToTable(t => t.HasCheckConstraint("ck_products_stock_not_negative", "stock >= 0"));
        builder.ToTable(t => t.HasCheckConstraint("ck_products_price_positive", "price > 0"));

        builder.HasOne(p => p.Category).WithMany().HasForeignKey(p => p.CategoryId).OnDelete(DeleteBehavior.Restrict);
        builder.HasOne(p => p.Brand).WithMany().HasForeignKey(p => p.BrandId).OnDelete(DeleteBehavior.Restrict);
    }
}
