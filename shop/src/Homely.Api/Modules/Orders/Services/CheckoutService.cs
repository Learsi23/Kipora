using System.Security.Cryptography;

using Microsoft.EntityFrameworkCore;

using Npgsql;

using Tiendaza.Api.Modules.Orders.Domain;
using Tiendaza.Api.Modules.Payments.Domain;
using Tiendaza.Api.Shared.Persistence;
using Tiendaza.Api.Shared.Results;
using Tiendaza.Api.Shared.Security;

namespace Tiendaza.Api.Modules.Orders.Services;

/// <summary>
/// Turns a cart into an order. Three guarantees, each enforced by the database rather than
/// by hope:
/// <list type="number">
/// <item>Never sell stock that is not there: a conditional UPDATE per product, so two people
/// buying the last unit at the same instant cannot both succeed.</item>
/// <item>Never trust the browser's prices: they are read from the database here.</item>
/// <item>Never create the same order twice: the Idempotency-Key is unique per shop, so a
/// double click or a retried request returns the first order.</item>
/// </list>
/// </summary>
public sealed class CheckoutService(AppDbContext db, ICurrentUser currentUser, IConfiguration configuration, ILogger<CheckoutService> logger)
{
    public const decimal FreeShippingFrom = 499m;
    public const decimal ShippingCost = 49m;

    public async Task<Result<CheckoutResponse>> CheckoutAsync(CheckoutRequest request, string idempotencyKey, CancellationToken ct)
    {
        if (await FindExistingAsync(idempotencyKey, ct) is { } existing)
        {
            return existing;
        }

        // The same product twice in the cart counts as one line. Sorted by id so that
        // concurrent checkouts lock rows in the same order and cannot deadlock each other.
        var lines = request.Lines
            .GroupBy(l => l.ProductId)
            .Select(g => new CheckoutLine(g.Key, g.Sum(l => l.Quantity)))
            .OrderBy(l => l.ProductId)
            .ToList();

        if (lines.Any(l => l.Quantity > 10))
        {
            return Error.Validation("checkout.quantity", "At most 10 units of each product.");
        }

        // EnableRetryOnFailure needs the whole transaction inside the execution strategy, so
        // that a dropped connection retries the transaction and not half of it.
        var strategy = db.Database.CreateExecutionStrategy();
        try
        {
            return await strategy.ExecuteAsync(async () =>
            {
                db.ChangeTracker.Clear();
                await using var transaction = await db.Database.BeginTransactionAsync(ct);

                foreach (var line in lines)
                {
                    var reserved = await db.Products
                        .Where(p => p.Id == line.ProductId && p.IsActive && p.Stock >= line.Quantity)
                        .ExecuteUpdateAsync(s => s.SetProperty(p => p.Stock, p => p.Stock - line.Quantity), ct);

                    if (reserved == 0)
                    {
                        await transaction.RollbackAsync(ct);
                        var name = await db.Products.Where(p => p.Id == line.ProductId).Select(p => p.Name).FirstOrDefaultAsync(ct);
                        return name is null
                            ? Result.Failure<CheckoutResponse>(Error.NotFound("checkout.product_not_found", "A product in the cart no longer exists."))
                            : Result.Failure<CheckoutResponse>(Error.Conflict("checkout.out_of_stock", $"Not enough stock of \"{name}\"."));
                    }
                }

                var ids = lines.Select(l => l.ProductId).ToList();
                var products = await db.Products.Where(p => ids.Contains(p.Id)).ToDictionaryAsync(p => p.Id, ct);

                var order = new Order
                {
                    Email = currentUser.IsAuthenticated && currentUser.Email is { } email ? email : request.Email.Trim().ToLowerInvariant(),
                    CustomerId = currentUser.IsAuthenticated && currentUser.IsInRole(AppRoles.Customer) ? currentUser.UserId : null,
                    ShipName = request.Name.Trim(),
                    ShipLine1 = request.Line1.Trim(),
                    ShipPostalCode = request.PostalCode.Trim(),
                    ShipCity = request.City.Trim(),
                    IdempotencyKey = idempotencyKey,
                    Lines = lines.Select(l =>
                    {
                        var p = products[l.ProductId];
                        return new OrderLine
                        {
                            ProductId = p.Id, Sku = p.Sku, Name = p.Name, UnitPrice = p.Price,
                            Quantity = l.Quantity, LineTotal = p.Price * l.Quantity
                        };
                    }).ToList()
                };
                order.Subtotal = order.Lines.Sum(l => l.LineTotal);
                order.ShippingCost = order.Subtotal >= FreeShippingFrom ? 0 : ShippingCost;
                order.Total = order.Subtotal + order.ShippingCost;

                var payment = new Payment
                {
                    OrderId = order.Id, Provider = "fakepay", Amount = order.Total,
                    Reference = "fp_" + Convert.ToHexStringLower(RandomNumberGenerator.GetBytes(12))
                };

                db.Orders.Add(order);
                db.Payments.Add(payment);
                await db.SaveChangesAsync(ct);
                await transaction.CommitAsync(ct);

                logger.LogInformation("Order {Number} created: {Total} kr, {Lines} lines.", order.Number, order.Total, order.Lines.Count);
                return Result.Success(ToResponse(order.Number, order.Total, payment.Reference));
            });
        }
        catch (DbUpdateException e) when (e.InnerException is PostgresException { SqlState: PostgresErrorCodes.UniqueViolation })
        {
            // Two identical requests raced past the first check: the loser returns the winner's order.
            db.ChangeTracker.Clear();
            return await FindExistingAsync(idempotencyKey, ct) is { } winner
                ? Result.Success(winner)
                : throw new InvalidOperationException("Unique violation at checkout without an existing order.", e);
        }
    }

    private async Task<CheckoutResponse?> FindExistingAsync(string idempotencyKey, CancellationToken ct)
    {
        var existing = await db.Orders.AsNoTracking()
            .Where(o => o.IdempotencyKey == idempotencyKey)
            .Select(o => new { o.Id, o.Number, o.Total })
            .FirstOrDefaultAsync(ct);

        if (existing is null)
        {
            return null;
        }

        var reference = await db.Payments.Where(p => p.OrderId == existing.Id).Select(p => p.Reference).FirstAsync(ct);
        return ToResponse(existing.Number, existing.Total, reference);
    }

    private CheckoutResponse ToResponse(long number, decimal total, string reference) =>
        new(number, total, reference, $"{configuration["Frontend:BaseUrl"]?.TrimEnd('/')}/pay/{reference}");
}
