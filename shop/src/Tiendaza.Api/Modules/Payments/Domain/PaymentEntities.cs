using System.ComponentModel.DataAnnotations;

using Microsoft.EntityFrameworkCore;

using Tiendaza.Api.Shared.Domain;

namespace Tiendaza.Api.Modules.Payments.Domain;

public enum PaymentStatus
{
    Pending = 0,
    Succeeded = 1,
    Failed = 2
}

/// <summary>One attempt to charge an order at the payment provider.</summary>
public sealed class Payment : AuditableEntity
{
    public Guid OrderId { get; set; }

    [MaxLength(30)]
    public required string Provider { get; set; }

    /// <summary>The provider's id for this payment ("fp_..."): what its webhooks refer to.</summary>
    [MaxLength(64)]
    public required string Reference { get; set; }

    [Precision(12, 2)]
    public decimal Amount { get; set; }

    public PaymentStatus Status { get; set; } = PaymentStatus.Pending;
}

/// <summary>
/// Webhook events already handled. Providers deliver "at least once": the same event can
/// arrive twice, and the second time must change nothing.
/// </summary>
public sealed class ProcessedWebhook : BaseEntity
{
    [MaxLength(100)]
    public required string EventId { get; set; }

    public DateTimeOffset ReceivedAt { get; set; }
}
