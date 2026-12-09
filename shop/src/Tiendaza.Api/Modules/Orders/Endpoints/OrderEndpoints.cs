using System.Text.RegularExpressions;

using Microsoft.EntityFrameworkCore;

using Tiendaza.Api.Modules.Orders.Services;
using Tiendaza.Api.Shared.Errors;
using Tiendaza.Api.Shared.Pagination;
using Tiendaza.Api.Shared.Persistence;
using Tiendaza.Api.Shared.RateLimiting;
using Tiendaza.Api.Shared.Results;
using Tiendaza.Api.Shared.Security;
using Tiendaza.Api.Shared.Validation;

namespace Tiendaza.Api.Modules.Orders.Endpoints;

public static partial class OrderEndpoints
{
    public const string IdempotencyHeader = "Idempotency-Key";

    public static IEndpointRouteBuilder MapOrderEndpoints(this IEndpointRouteBuilder app)
    {
        MapCustomerEndpoints(app.MapGroup("/api/orders").WithTags("Orders"));
        MapStaffEndpoints(app.MapGroup("/api/admin/orders").WithTags("Back office"));
        return app;
    }

    private static void MapCustomerEndpoints(RouteGroupBuilder group)
    {
        group.MapPost("/checkout", async (CheckoutRequest request, HttpRequest http, CheckoutService checkout, CancellationToken ct) =>
                ReadIdempotencyKey(http) is { } key
                    ? (await checkout.CheckoutAsync(request, key, ct)).ToHttpResult()
                    : MissingKey())
            .WithValidation<CheckoutRequest>()
            .AllowAnonymous()
            .RequireRateLimiting(RateLimitPolicies.Checkout)
            .WithSummary("Creates an order from the cart and reserves the stock. Requires an Idempotency-Key header.");

        // Guests find their order with number + email. Rate limited per address, so it
        // cannot be used to walk through every order number.
        group.MapGet("/lookup", async (long number, string email, AppDbContext db, CancellationToken ct) =>
            {
                var normalized = email.Trim().ToLowerInvariant();
                var order = await db.Orders.AsNoTracking().Include(o => o.Lines)
                    .FirstOrDefaultAsync(o => o.Number == number && o.Email == normalized, ct);

                // The same answer for "no such order" and "wrong email": nothing to learn from it.
                return order is null
                    ? Error.NotFound("order.not_found", "No order with that number and email.").ToProblem()
                    : TypedResults.Ok(order.ToView());
            })
            .AllowAnonymous()
            .RequireRateLimiting(RateLimitPolicies.Lookup)
            .WithSummary("A guest's order, by number and email.");

        group.MapGet("/mine", async (ICurrentUser user, AppDbContext db, CancellationToken ct) =>
                TypedResults.Ok((await db.Orders.AsNoTracking().Include(o => o.Lines)
                    .Where(o => o.CustomerId == user.UserId)
                    .OrderByDescending(o => o.Number)
                    .Take(50)
                    .ToListAsync(ct)).Select(o => o.ToView())))
            .RequireAuthorization(policy => policy.RequireRole(AppRoles.Customer))
            .WithSummary("The signed-in customer's last 50 orders.");

        group.MapPost("/reviews", async (ReviewRequest request, OrderService orders, CancellationToken ct) =>
                (await orders.SubmitReviewAsync(request, ct)).ToHttpResult())
            .WithValidation<ReviewRequest>()
            .AllowAnonymous()
            .RequireRateLimiting(RateLimitPolicies.Lookup)
            .WithSummary("A customer's rating, from the signed link in the follow-up email.");
    }

    private static void MapStaffEndpoints(RouteGroupBuilder group)
    {
        group.RequireRateLimiting(RateLimitPolicies.BackOffice);

        group.MapGet("/", async (string? status, string? email, int? page, int? pageSize, OrderService orders, CancellationToken ct) =>
                TypedResults.Ok(await orders.ListAsync(status, email, new PageRequest(page, pageSize), ct)))
            .RequireAuthorization(AppPolicies.OrdersRead)
            .WithSummary("Orders, newest first, filtered by status or email.");

        group.MapGet("/{number:long}", async (long number, OrderService orders, CancellationToken ct) =>
                (await orders.GetAsync(number, ct)).ToHttpResult())
            .RequireAuthorization(AppPolicies.OrdersRead)
            .WithSummary("One order with its refunds, emails and rating.");

        group.MapPost("/{number:long}/ship", async (long number, ShipRequest request, OrderService orders, CancellationToken ct) =>
                (await orders.ShipAsync(number, request.TrackingNumber, ct)).ToHttpResult())
            .WithValidation<ShipRequest>()
            .RequireAuthorization(AppPolicies.OrdersWrite);

        group.MapPost("/{number:long}/deliver", async (long number, OrderService orders, CancellationToken ct) =>
                (await orders.DeliverAsync(number, ct)).ToHttpResult())
            .RequireAuthorization(AppPolicies.OrdersWrite)
            .WithSummary("Marks a shipped order as delivered and starts the follow-up.");

        group.MapPost("/{number:long}/cancel", async (long number, OrderService orders, CancellationToken ct) =>
                (await orders.CancelAsync(number, ct)).ToHttpResult())
            .RequireAuthorization(AppPolicies.OrdersWrite)
            .WithSummary("Cancels a pending or paid order: stock back, and money back if it was paid.");

        group.MapPost("/{number:long}/refunds", async (
                long number, RefundRequest request, HttpRequest http, OrderService orders, CancellationToken ct) =>
                ReadIdempotencyKey(http) is { } key
                    ? (await orders.RefundAsync(number, request, key, ct)).ToHttpResult()
                    : MissingKey())
            .WithValidation<RefundRequest>()
            .RequireAuthorization(AppPolicies.RefundsWrite)
            .WithSummary("Refunds part or all of what is left. Requires an Idempotency-Key header.");

        group.MapPost("/{number:long}/emails", async (long number, SendEmailRequest request, OrderService orders, CancellationToken ct) =>
                (await orders.SendEmailAsync(number, request, ct)).ToHttpResult())
            .WithValidation<SendEmailRequest>()
            .RequireAuthorization(AppPolicies.EmailsSend)
            .WithSummary("Emails the order's customer (always the order's own address).");

        group.MapGet("/{number:long}/review-link", async (long number, OrderService orders, CancellationToken ct) =>
                (await orders.ReviewLinkAsync(number, ct)).ToHttpResult(link => TypedResults.Ok(new { link })))
            .RequireAuthorization(AppPolicies.EmailsSend)
            .WithSummary("The signed rating link to put in the follow-up email.");
    }

    private static string? ReadIdempotencyKey(HttpRequest request) =>
        request.Headers[IdempotencyHeader].ToString() is var key && KeyFormat().IsMatch(key) ? key : null;

    private static IResult MissingKey() =>
        Error.Validation("idempotency_key", "Send an Idempotency-Key header: 16 to 64 letters, digits, '-' or '_'.").ToProblem();

    [GeneratedRegex("^[A-Za-z0-9_-]{16,64}$")]
    private static partial Regex KeyFormat();
}
