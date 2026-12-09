using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;

using Tiendaza.Api.Modules.Orders.Domain;

namespace Tiendaza.Api.Modules.Orders.Persistence;

public sealed class OrderConfiguration : IEntityTypeConfiguration<Order>
{
    public const string NumberSequence = "order_numbers";

    public void Configure(EntityTypeBuilder<Order> builder)
    {
        // The number comes from a PostgreSQL sequence: unique and gap-tolerant under any
        // amount of concurrency, unlike "SELECT MAX(number) + 1".
        builder.Property(o => o.Number).HasDefaultValueSql($"nextval('{NumberSequence}')");
        builder.HasIndex(o => new { o.TenantId, o.Number }).IsUnique();

        // The second checkout with the same Idempotency-Key hits this index and gets the
        // first order back instead of a duplicate.
        builder.HasIndex(o => new { o.TenantId, o.IdempotencyKey }).IsUnique();

        builder.HasIndex(o => new { o.TenantId, o.Email });
        builder.HasIndex(o => new { o.TenantId, o.CustomerId });
        builder.HasIndex(o => new { o.TenantId, o.Status, o.CreatedAt });

        // Stored as text: a status column that reads "Paid" survives reordering the enum.
        builder.Property(o => o.Status).HasConversion<string>().HasMaxLength(20);

        builder.HasMany(o => o.Lines).WithOne().HasForeignKey(l => l.OrderId).OnDelete(DeleteBehavior.Cascade);

        builder.ToTable(t =>
        {
            t.HasCheckConstraint("ck_orders_total", "total = subtotal + shipping_cost");
            t.HasCheckConstraint("ck_orders_refunded", "refunded >= 0 AND refunded <= total");
        });
    }
}

public sealed class OrderLineConfiguration : IEntityTypeConfiguration<OrderLine>
{
    public void Configure(EntityTypeBuilder<OrderLine> builder)
    {
        builder.HasIndex(l => new { l.TenantId, l.ProductId });
        builder.ToTable(t => t.HasCheckConstraint("ck_order_lines_quantity", "quantity > 0"));
    }
}

public sealed class RefundConfiguration : IEntityTypeConfiguration<Refund>
{
    public void Configure(EntityTypeBuilder<Refund> builder)
    {
        builder.HasIndex(r => new { r.TenantId, r.IdempotencyKey }).IsUnique();
        builder.HasIndex(r => r.OrderId);
        builder.HasOne<Order>().WithMany().HasForeignKey(r => r.OrderId).OnDelete(DeleteBehavior.Restrict);
    }
}

public sealed class ReviewConfiguration : IEntityTypeConfiguration<Review>
{
    public void Configure(EntityTypeBuilder<Review> builder)
    {
        // One review per order: clicking the link twice does not count twice.
        builder.HasIndex(r => r.OrderId).IsUnique();
        builder.HasOne<Order>().WithMany().HasForeignKey(r => r.OrderId).OnDelete(DeleteBehavior.Restrict);
        builder.ToTable(t => t.HasCheckConstraint("ck_reviews_rating", "rating BETWEEN 1 AND 5"));
    }
}

public sealed class CustomerEmailConfiguration : IEntityTypeConfiguration<CustomerEmail>
{
    public void Configure(EntityTypeBuilder<CustomerEmail> builder)
    {
        builder.HasIndex(e => e.OrderId);
        builder.HasOne<Order>().WithMany().HasForeignKey(e => e.OrderId).OnDelete(DeleteBehavior.Restrict);
    }
}
