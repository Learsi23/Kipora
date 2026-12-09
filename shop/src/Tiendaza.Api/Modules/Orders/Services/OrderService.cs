using System.Security.Cryptography;
using System.Text;

using Microsoft.AspNetCore.WebUtilities;
using Microsoft.EntityFrameworkCore;

using Npgsql;

using Tiendaza.Api.Modules.Orders.Domain;
using Tiendaza.Api.Modules.Payments.Domain;
using Tiendaza.Api.Shared.Email;
using Tiendaza.Api.Shared.MultiTenancy;
using Tiendaza.Api.Shared.Pagination;
using Tiendaza.Api.Shared.Persistence;
using Tiendaza.Api.Shared.Results;

namespace Tiendaza.Api.Modules.Orders.Services;

/// <summary>What the shop staff (people or agents) can do with an order.</summary>
public sealed class OrderService(
    AppDbContext db,
    TimeProvider clock,
    IEmailSender emailSender,
    IOrderEvents orderEvents,
    ITenantContext tenantContext,
    ITenantStore tenantStore,
    IConfiguration configuration,
    ILogger<OrderService> logger)
{
    private static readonly Error NotFound = Error.NotFound("order.not_found", "No order with that number.");

    public async Task<PagedResult<OrderSummary>> ListAsync(string? status, string? email, PageRequest page, CancellationToken ct)
    {
        var orders = db.Orders.AsNoTracking();

        if (Enum.TryParse<OrderStatus>(status, ignoreCase: true, out var s))
        {
            orders = orders.Where(o => o.Status == s);
        }

        if (!string.IsNullOrWhiteSpace(email))
        {
            var normalized = email.Trim().ToLowerInvariant();
            orders = orders.Where(o => o.Email == normalized);
        }

        return await orders.OrderByDescending(o => o.Number).ToPagedResultAsync(page, o => new OrderSummary(
            o.Number, o.Email, o.Status.ToString(), o.CreatedAt, o.Total, o.Refunded, o.Lines.Sum(l => l.Quantity)), ct);
    }

    public async Task<Result<StaffOrderView>> GetAsync(long number, CancellationToken ct)
    {
        var order = await db.Orders.AsNoTracking().Include(o => o.Lines).FirstOrDefaultAsync(o => o.Number == number, ct);
        if (order is null)
        {
            return NotFound;
        }

        var refunds = await db.Refunds.AsNoTracking().Where(r => r.OrderId == order.Id).OrderBy(r => r.CreatedAt)
            .Select(r => new RefundView(r.Amount, r.Reason, r.CreatedAt)).ToListAsync(ct);
        var emails = await db.CustomerEmails.AsNoTracking().Where(e => e.OrderId == order.Id).OrderBy(e => e.CreatedAt)
            .Select(e => new EmailView(e.To, e.Subject, e.Body, e.CreatedAt)).ToListAsync(ct);
        var rating = await db.Reviews.AsNoTracking().Where(r => r.OrderId == order.Id).Select(r => (int?)r.Rating).FirstOrDefaultAsync(ct);

        return new StaffOrderView(order.Number, order.Email, order.Status.ToString(), order.CreatedAt, order.Total, order.Refunded,
            order.Refundable, order.TrackingNumber, order.PaidAt, order.ShippedAt, order.DeliveredAt,
            order.Lines.Select(l => l.ToView()).ToList(), refunds, emails, rating);
    }

    public async Task<Result> ShipAsync(long number, string trackingNumber, CancellationToken ct)
    {
        var order = await db.Orders.FirstOrDefaultAsync(o => o.Number == number, ct);
        if (order is null)
        {
            return NotFound;
        }

        var result = order.Ship(trackingNumber, clock.GetUtcNow());
        if (result.IsSuccess)
        {
            await db.SaveChangesAsync(ct);
        }

        return result;
    }

    public async Task<Result> DeliverAsync(long number, CancellationToken ct)
    {
        var order = await db.Orders.FirstOrDefaultAsync(o => o.Number == number, ct);
        if (order is null)
        {
            return NotFound;
        }

        var result = order.Deliver(clock.GetUtcNow());
        if (result.IsFailure)
        {
            return result;
        }

        await db.SaveChangesAsync(ct);

        // After the save: the delivery is a fact whether or not the follow-up starts.
        try
        {
            order.FollowUpRunId = await orderEvents.OrderDeliveredAsync(order, ct);
            await db.SaveChangesAsync(ct);
        }
        catch (Exception e) when (e is HttpRequestException or TaskCanceledException)
        {
            logger.LogError(e, "The follow-up of order {Number} could not be started.", number);
        }

        return Result.Success();
    }

    /// <summary>Cancels, puts the stock back and, if it was paid, refunds what is left.</summary>
    public async Task<Result> CancelAsync(long number, CancellationToken ct)
    {
        var strategy = db.Database.CreateExecutionStrategy();
        return await strategy.ExecuteAsync(async () =>
        {
            db.ChangeTracker.Clear();
            await using var transaction = await db.Database.BeginTransactionAsync(ct);

            var order = await db.Orders.Include(o => o.Lines).FirstOrDefaultAsync(o => o.Number == number, ct);
            if (order is null)
            {
                return NotFound;
            }

            var refundable = order.Refundable;
            var result = order.Cancel(clock.GetUtcNow());
            if (result.IsFailure)
            {
                return result;
            }

            foreach (var line in order.Lines)
            {
                await db.Products.Where(p => p.Id == line.ProductId)
                    .ExecuteUpdateAsync(s => s.SetProperty(p => p.Stock, p => p.Stock + line.Quantity), ct);
            }

            if (refundable > 0)
            {
                order.AddRefund(refundable);
                db.Refunds.Add(new Refund
                {
                    OrderId = order.Id, Amount = refundable, Reason = "Order cancelled", IdempotencyKey = $"cancel-{order.Id}"
                });
            }

            await db.Payments.Where(p => p.OrderId == order.Id && p.Status == PaymentStatus.Pending)
                .ExecuteUpdateAsync(s => s.SetProperty(p => p.Status, PaymentStatus.Failed), ct);

            await db.SaveChangesAsync(ct);
            await transaction.CommitAsync(ct);
            return Result.Success();
        });
    }

    /// <summary>
    /// Gives money back. Three protections: never more than what is left (the order says
    /// no), never twice for the same request (unique idempotency key), and never two
    /// refunds at the same time adding up to too much (the order row's concurrency token:
    /// the second writer fails and tries again with the fresh total).
    /// </summary>
    public async Task<Result<RefundResponse>> RefundAsync(long number, RefundRequest request, string idempotencyKey, CancellationToken ct)
    {
        for (var attempt = 0; attempt < 3; attempt++)
        {
            db.ChangeTracker.Clear();
            var order = await db.Orders.FirstOrDefaultAsync(o => o.Number == number, ct);
            if (order is null)
            {
                return NotFound;
            }

            if (await db.Refunds.AnyAsync(r => r.IdempotencyKey == idempotencyKey, ct))
            {
                var done = await db.Refunds.Where(r => r.IdempotencyKey == idempotencyKey).Select(r => r.Amount).FirstAsync(ct);
                return new RefundResponse(number, done, order.Refunded, order.Refundable, AlreadyProcessed: true);
            }

            var amount = request.Amount ?? order.Refundable;
            var result = order.AddRefund(amount);
            if (result.IsFailure)
            {
                return result.Error;
            }

            db.Refunds.Add(new Refund { OrderId = order.Id, Amount = amount, Reason = request.Reason.Trim(), IdempotencyKey = idempotencyKey });

            try
            {
                await db.SaveChangesAsync(ct);
                logger.LogInformation("Refunded {Amount} kr on order {Number}.", amount, number);
                return new RefundResponse(number, amount, order.Refunded, order.Refundable, AlreadyProcessed: false);
            }
            catch (DbUpdateConcurrencyException)
            {
                logger.LogInformation("Concurrent refund on order {Number}: retrying with fresh totals.", number);
            }
            catch (DbUpdateException e) when (e.InnerException is PostgresException { SqlState: PostgresErrorCodes.UniqueViolation })
            {
                // The same request won a race against itself: the next loop reports it as done.
            }
        }

        return Error.Conflict("refund.busy", "The order is being changed by someone else. Try again.");
    }

    public async Task<Result> SendEmailAsync(long number, SendEmailRequest request, CancellationToken ct)
    {
        var order = await db.Orders.AsNoTracking().FirstOrDefaultAsync(o => o.Number == number, ct);
        if (order is null)
        {
            return NotFound;
        }

        // Only ever to the order's own address: whoever writes the text cannot choose the recipient.
        db.CustomerEmails.Add(new CustomerEmail { OrderId = order.Id, To = order.Email, Subject = request.Subject, Body = request.Body });
        await db.SaveChangesAsync(ct);

        var html = string.Join("", request.Body.Split('\n').Select(line => $"<p>{System.Net.WebUtility.HtmlEncode(line)}</p>"));
        await emailSender.SendAsync(order.Email, request.Subject, html, ct);
        return Result.Success();
    }

    /// <summary>
    /// The link in the follow-up email. Signed with HMAC so nobody can rate an order that
    /// is not theirs by changing the number in the address.
    /// </summary>
    public async Task<Result<string>> ReviewLinkAsync(long number, CancellationToken ct)
    {
        var exists = await db.Orders.AnyAsync(o => o.Number == number && o.Status == OrderStatus.Delivered, ct);
        if (!exists)
        {
            return Error.Conflict("review.not_delivered", "Only delivered orders can be reviewed.");
        }

        var token = await SignAsync(number, ct);
        var baseUrl = configuration["Frontend:BaseUrl"]?.TrimEnd('/');
        return $"{baseUrl}/review/{number}?t={token}";
    }

    public async Task<Result> SubmitReviewAsync(ReviewRequest request, CancellationToken ct)
    {
        var expected = Encoding.ASCII.GetBytes(await SignAsync(request.OrderNumber, ct));
        if (!CryptographicOperations.FixedTimeEquals(expected, Encoding.ASCII.GetBytes(request.Token)))
        {
            return Error.Forbidden("review.bad_link", "This link is not valid.");
        }

        var order = await db.Orders.FirstOrDefaultAsync(o => o.Number == request.OrderNumber, ct);
        if (order is null)
        {
            return NotFound;
        }

        if (await db.Reviews.AnyAsync(r => r.OrderId == order.Id, ct))
        {
            return Error.Conflict("review.already_sent", "This order has already been reviewed. Thank you!");
        }

        var review = new Review { OrderId = order.Id, Rating = request.Rating, Comment = request.Comment?.Trim() };
        db.Reviews.Add(review);
        try
        {
            await db.SaveChangesAsync(ct);
        }
        catch (DbUpdateException e) when (e.InnerException is PostgresException { SqlState: PostgresErrorCodes.UniqueViolation })
        {
            return Error.Conflict("review.already_sent", "This order has already been reviewed. Thank you!");
        }

        try
        {
            await orderEvents.ReviewReceivedAsync(order, review, ct);
        }
        catch (Exception e) when (e is HttpRequestException or TaskCanceledException)
        {
            logger.LogError(e, "Could not tell the follow-up of order {Number} about the review.", order.Number);
        }

        return Result.Success();
    }

    private async Task<string> SignAsync(long number, CancellationToken ct)
    {
        var secret = configuration["Reviews:SigningKey"];
        if (string.IsNullOrWhiteSpace(secret) || secret.Length < 32)
        {
            throw new InvalidOperationException("Set Reviews:SigningKey (at least 32 characters).");
        }

        // The tenant is part of what is signed: a link from one shop is worthless in another.
        var tenant = await tenantStore.FindByIdAsync(tenantContext.TenantId, ct);
        var data = Encoding.UTF8.GetBytes($"{tenant?.Slug}:{number}");
        return WebEncoders.Base64UrlEncode(HMACSHA256.HashData(Encoding.UTF8.GetBytes(secret), data))[..32];
    }
}
