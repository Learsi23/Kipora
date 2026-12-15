using System.Security.Cryptography;
using System.Text.Json;

using Microsoft.EntityFrameworkCore;

using Tiendaza.Api.Modules.Payments.Domain;
using Tiendaza.Api.Modules.Payments.Services;
using Tiendaza.Api.Shared.Errors;
using Tiendaza.Api.Shared.MultiTenancy;
using Tiendaza.Api.Shared.Persistence;
using Tiendaza.Api.Shared.RateLimiting;
using Tiendaza.Api.Shared.Results;

namespace Tiendaza.Api.Modules.Payments.Endpoints;

public sealed record FakePayView(string Reference, decimal Amount, long OrderNumber, string Status);

public static class PaymentEndpoints
{
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);

    public static IEndpointRouteBuilder MapPaymentEndpoints(this IEndpointRouteBuilder app)
    {
        var group = app.MapGroup("/api/payments").WithTags("Payments");

        // The provider calls this. The body is read raw: the signature is over the exact
        // bytes sent, and re-serialising a parsed object would not reproduce them.
        group.MapPost("/webhook", async (HttpRequest request, PaymentWebhookHandler handler, CancellationToken ct) =>
            {
                using var reader = new StreamReader(request.Body);
                var body = await reader.ReadToEndAsync(ct);
                var result = await handler.HandleAsync(body, request.Headers[PaymentWebhookHandler.SignatureHeader], ct);
                return result.IsSuccess ? TypedResults.Ok() : result.Error.ToProblem();
            })
            .AllowAnonymous()
            .WithMetadata(new Microsoft.AspNetCore.Mvc.RequestSizeLimitAttribute(64 * 1024))
            .WithSummary("Payment provider webhook (signed). Marks orders as paid.");

        // FakePay: a pretend payment provider for development, so the whole flow can be
        // tried without a real card. Switched off unless Payments:FakePay:Enabled is true.
        var fake = group.MapGroup("/fakepay")
            .AllowAnonymous()
            .RequireRateLimiting(RateLimitPolicies.Lookup)
            .AddEndpointFilter(async (context, next) =>
                context.HttpContext.RequestServices.GetRequiredService<IConfiguration>().GetValue<bool>("Payments:FakePay:Enabled")
                    ? await next(context)
                    : TypedResults.NotFound());

        fake.MapGet("/{reference}", async (string reference, AppDbContext db, CancellationToken ct) =>
            await db.Payments.AsNoTracking()
                    .Where(p => p.Reference == reference)
                    .Join(db.Orders, p => p.OrderId, o => o.Id, (p, o) => new FakePayView(p.Reference, p.Amount, o.Number, p.Status.ToString()))
                    .FirstOrDefaultAsync(ct) is { } view
                ? TypedResults.Ok(view)
                : Error.NotFound("payment.not_found", "No such payment.").ToProblem())
            .WithSummary("FakePay: what the payment page shows.");

        fake.MapPost("/{reference}/{outcome}", async (
                string reference, string outcome, AppDbContext db, ITenantContext tenantContext, ITenantStore tenants,
                PaymentWebhookHandler handler, IConfiguration configuration, TimeProvider clock, CancellationToken ct) =>
            {
                if (outcome is not ("succeeded" or "failed"))
                {
                    return Error.Validation("fakepay.outcome", "Outcome is 'succeeded' or 'failed'.").ToProblem();
                }

                var payment = await db.Payments.AsNoTracking().FirstOrDefaultAsync(p => p.Reference == reference, ct);
                if (payment is null)
                {
                    return Error.NotFound("payment.not_found", "No such payment.").ToProblem();
                }

                var tenant = await tenants.FindByIdAsync(tenantContext.TenantId, ct);

                // Exactly what a real provider would send, signed with the shared secret, and
                // handed to the same code the real webhook runs.
                var body = JsonSerializer.Serialize(new WebhookEvent(
                    "evt_" + Convert.ToHexStringLower(RandomNumberGenerator.GetBytes(10)),
                    $"payment.{outcome}",
                    new WebhookData(payment.Reference, payment.Amount, tenant!.Slug)), Json);
                var signature = PaymentWebhookHandler.Sign(body, configuration["Payments:WebhookSecret"] ?? "", clock.GetUtcNow());

                var result = await handler.HandleAsync(body, signature, ct);
                return result.IsSuccess ? TypedResults.Ok() : result.Error.ToProblem();
            })
            .WithSummary("FakePay: the customer pays (or the card is declined).");

        return app;
    }
}
