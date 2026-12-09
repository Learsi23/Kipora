using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;

using Tiendaza.Api.Modules.Orders.Domain;

namespace Tiendaza.Api.Modules.Payments.Domain;

public sealed class PaymentConfiguration : IEntityTypeConfiguration<Payment>
{
    public void Configure(EntityTypeBuilder<Payment> builder)
    {
        // Global, not per tenant: a webhook names the payment before any tenant is known.
        builder.HasIndex(p => p.Reference).IsUnique();
        builder.HasIndex(p => p.OrderId);
        builder.Property(p => p.Status).HasConversion<string>().HasMaxLength(20);
        builder.HasOne<Order>().WithMany().HasForeignKey(p => p.OrderId).OnDelete(DeleteBehavior.Restrict);
    }
}

public sealed class ProcessedWebhookConfiguration : IEntityTypeConfiguration<ProcessedWebhook>
{
    public void Configure(EntityTypeBuilder<ProcessedWebhook> builder) =>
        builder.HasIndex(w => w.EventId).IsUnique();
}
