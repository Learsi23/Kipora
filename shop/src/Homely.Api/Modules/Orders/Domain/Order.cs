using System.ComponentModel.DataAnnotations;

using Microsoft.EntityFrameworkCore;

using Tiendaza.Api.Shared.Domain;
using Tiendaza.Api.Shared.Results;

namespace Tiendaza.Api.Modules.Orders.Domain;

public enum OrderStatus
{
    /// <summary>Created, stock reserved, waiting for the payment. Cancelled automatically if it never comes.</summary>
    Pending = 0,
    Paid = 1,
    Shipped = 2,
    Delivered = 3,
    Cancelled = 4
}

/// <summary>
/// An order. Prices, names and the address are COPIED into it at checkout (a snapshot):
/// when a product's price changes next month, last month's orders must not change with it.
/// <para>
/// The status only moves through the methods below, which refuse impossible jumps
/// (you cannot ship an unpaid order, or cancel one that is already on its way).
/// </para>
/// </summary>
public sealed class Order : AuditableEntity
{
    /// <summary>Human-friendly number from a database sequence: 100001, 100002...</summary>
    public long Number { get; set; }

    /// <summary>The signed-in customer, or null for a guest checkout.</summary>
    public Guid? CustomerId { get; set; }

    [MaxLength(256)]
    public required string Email { get; set; }

    public OrderStatus Status { get; private set; } = OrderStatus.Pending;

    [Precision(12, 2)]
    public decimal Subtotal { get; set; }

    [Precision(12, 2)]
    public decimal ShippingCost { get; set; }

    [Precision(12, 2)]
    public decimal Total { get; set; }

    /// <summary>Sum of the refunds. Kept here so "how much can still be refunded" is one read.</summary>
    [Precision(12, 2)]
    public decimal Refunded { get; set; }

    [MaxLength(200)]
    public required string ShipName { get; set; }

    [MaxLength(300)]
    public required string ShipLine1 { get; set; }

    [MaxLength(20)]
    public required string ShipPostalCode { get; set; }

    [MaxLength(120)]
    public required string ShipCity { get; set; }

    [MaxLength(2)]
    public string ShipCountry { get; set; } = "SE";

    [MaxLength(64)]
    public string? TrackingNumber { get; private set; }

    /// <summary>The client's Idempotency-Key: the same checkout sent twice creates one order.</summary>
    [MaxLength(64)]
    public required string IdempotencyKey { get; set; }

    /// <summary>The Kipora workflow that follows the order up after delivery (to send it the customer's rating).</summary>
    [MaxLength(64)]
    public string? FollowUpRunId { get; set; }

    public DateTimeOffset? PaidAt { get; private set; }
    public DateTimeOffset? ShippedAt { get; private set; }
    public DateTimeOffset? DeliveredAt { get; private set; }
    public DateTimeOffset? CancelledAt { get; private set; }

    public List<OrderLine> Lines { get; set; } = [];

    /// <summary>What can still be given back: nothing if it was never paid.</summary>
    public decimal Refundable => PaidAt is null ? 0 : Math.Max(0, Total - Refunded);

    public Result MarkPaid(DateTimeOffset now)
    {
        if (Status == OrderStatus.Paid)
        {
            return Result.Success(); // a repeated webhook is not an error
        }

        if (Status != OrderStatus.Pending)
        {
            return Error.Conflict("order.not_pending", $"Order {Number} is {Status}, it cannot be paid.");
        }

        Status = OrderStatus.Paid;
        PaidAt = now;
        return Result.Success();
    }

    public Result Ship(string trackingNumber, DateTimeOffset now)
    {
        if (Status != OrderStatus.Paid)
        {
            return Error.Conflict("order.not_paid", $"Order {Number} is {Status}: only paid orders can be shipped.");
        }

        Status = OrderStatus.Shipped;
        TrackingNumber = trackingNumber;
        ShippedAt = now;
        return Result.Success();
    }

    public Result Deliver(DateTimeOffset now)
    {
        if (Status != OrderStatus.Shipped)
        {
            return Error.Conflict("order.not_shipped", $"Order {Number} is {Status}: only shipped orders can be delivered.");
        }

        Status = OrderStatus.Delivered;
        DeliveredAt = now;
        return Result.Success();
    }

    public Result Cancel(DateTimeOffset now)
    {
        if (Status is not (OrderStatus.Pending or OrderStatus.Paid))
        {
            return Error.Conflict("order.cannot_cancel", $"Order {Number} is {Status}: it has left the warehouse and cannot be cancelled.");
        }

        Status = OrderStatus.Cancelled;
        CancelledAt = now;
        return Result.Success();
    }

    /// <summary>Records money given back. Never more than what was paid and not yet refunded.</summary>
    public Result AddRefund(decimal amount)
    {
        if (amount <= 0)
        {
            return Error.Validation("refund.amount", "The amount must be positive.");
        }

        if (amount > Refundable)
        {
            return Error.Conflict("refund.too_much",
                $"Cannot refund {amount:0.00} kr: order {Number} cost {Total:0.00} kr and {Refunded:0.00} kr were already refunded ({Refundable:0.00} kr left).");
        }

        Refunded += amount;
        return Result.Success();
    }
}

/// <summary>A line of an order: a snapshot of the product as it was sold.</summary>
public sealed class OrderLine : BaseEntity, ITenantEntity
{
    public Guid TenantId { get; set; }

    public Guid OrderId { get; set; }

    public Guid ProductId { get; set; }

    [MaxLength(32)]
    public required string Sku { get; set; }

    [MaxLength(200)]
    public required string Name { get; set; }

    [Precision(10, 2)]
    public decimal UnitPrice { get; set; }

    public int Quantity { get; set; }

    [Precision(12, 2)]
    public decimal LineTotal { get; set; }
}

public sealed class Refund : AuditableEntity
{
    public Guid OrderId { get; set; }

    [Precision(12, 2)]
    public decimal Amount { get; set; }

    [MaxLength(300)]
    public required string Reason { get; set; }

    /// <summary>The same refund request retried (a timeout, an agent's retry) pays once.</summary>
    [MaxLength(100)]
    public required string IdempotencyKey { get; set; }
}

/// <summary>A customer's rating of a delivered order, sent from the signed link in the follow-up email.</summary>
public sealed class Review : AuditableEntity
{
    public Guid OrderId { get; set; }

    public int Rating { get; set; }

    [MaxLength(1000)]
    public string? Comment { get; set; }
}

/// <summary>Every email sent to a customer about an order (by staff or by an agent): the shop's outbox.</summary>
public sealed class CustomerEmail : AuditableEntity
{
    public Guid OrderId { get; set; }

    [MaxLength(256)]
    public required string To { get; set; }

    [MaxLength(200)]
    public required string Subject { get; set; }

    [MaxLength(5000)]
    public required string Body { get; set; }
}
