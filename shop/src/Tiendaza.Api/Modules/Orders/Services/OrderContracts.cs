using Tiendaza.Api.Modules.Orders.Domain;

namespace Tiendaza.Api.Modules.Orders.Services;

public sealed record CheckoutLine(Guid ProductId, int Quantity);

public sealed record CheckoutRequest(
    string Email, string Name, string Line1, string PostalCode, string City, IReadOnlyList<CheckoutLine> Lines);

public sealed record CheckoutResponse(long OrderNumber, decimal Total, string PaymentReference, string PaymentUrl);

public sealed record OrderLineView(string Sku, string Name, decimal UnitPrice, int Quantity, decimal LineTotal);

/// <summary>What a customer may see of an order.</summary>
public sealed record OrderView(
    long Number, string Status, DateTimeOffset CreatedAt, decimal Subtotal, decimal ShippingCost, decimal Total,
    decimal Refunded, string? TrackingNumber, string ShipName, string ShipCity, IReadOnlyList<OrderLineView> Lines);

public sealed record RefundView(decimal Amount, string Reason, DateTimeOffset CreatedAt);

public sealed record EmailView(string To, string Subject, string Body, DateTimeOffset CreatedAt);

/// <summary>What the shop staff (and the agents, with the right scope) see.</summary>
public sealed record StaffOrderView(
    long Number, string Email, string Status, DateTimeOffset CreatedAt, decimal Total, decimal Refunded, decimal Refundable,
    string? TrackingNumber, DateTimeOffset? PaidAt, DateTimeOffset? ShippedAt, DateTimeOffset? DeliveredAt,
    IReadOnlyList<OrderLineView> Lines, IReadOnlyList<RefundView> Refunds, IReadOnlyList<EmailView> Emails, int? Rating);

public sealed record OrderSummary(long Number, string Email, string Status, DateTimeOffset CreatedAt, decimal Total, decimal Refunded, int Items);

public sealed record ShipRequest(string TrackingNumber);

/// <summary>Amount null = everything that can still be refunded.</summary>
public sealed record RefundRequest(decimal? Amount, string Reason);

public sealed record RefundResponse(long OrderNumber, decimal Amount, decimal RefundedTotal, decimal Refundable, bool AlreadyProcessed);

public sealed record SendEmailRequest(string Subject, string Body);

public sealed record ReviewRequest(long OrderNumber, int Rating, string? Comment, string Token);

internal static class OrderMapping
{
    public static OrderLineView ToView(this OrderLine l) => new(l.Sku, l.Name, l.UnitPrice, l.Quantity, l.LineTotal);

    public static OrderView ToView(this Order o) => new(
        o.Number, o.Status.ToString(), o.CreatedAt, o.Subtotal, o.ShippingCost, o.Total, o.Refunded, o.TrackingNumber,
        o.ShipName, o.ShipCity, o.Lines.Select(ToView).ToList());
}
