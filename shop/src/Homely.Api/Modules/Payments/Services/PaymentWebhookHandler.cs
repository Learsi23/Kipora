using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

using Microsoft.EntityFrameworkCore;

using Npgsql;

using Tiendaza.Api.Modules.Payments.Domain;
using Tiendaza.Api.Shared.MultiTenancy;
using Tiendaza.Api.Shared.Persistence;
using Tiendaza.Api.Shared.Results;

namespace Tiendaza.Api.Modules.Payments.Services;

public sealed record WebhookEvent(string Id, string Type, WebhookData Data);

/// <summary>Tenant travels in the event's metadata, like Stripe's: the signature covers it.</summary>
public sealed record WebhookData(string Reference, decimal Amount, string Tenant);

/// <summary>
/// Receives the payment provider's webhooks. The only way an order becomes "Paid":
/// never because the browser says so, always because the provider says so, signed.
/// <list type="bullet">
/// <item>Signature: HMAC-SHA256 of "timestamp.body" with the shared secret, compared in
/// constant time. A forged or modified event is refused.</item>
/// <item>Freshness: events older than five minutes are refused, so a captured one cannot be replayed later.</item>
/// <item>Idempotency: every event id is stored once; a redelivered event changes nothing.</item>
/// </list>
/// </summary>
public sealed class PaymentWebhookHandler(
    AppDbContext db, ITenantContext tenantContext, ITenantStore tenants, IConfiguration configuration, TimeProvider clock,
    ILogger<PaymentWebhookHandler> logger)
{
    public const string SignatureHeader = "FakePay-Signature";
    private static readonly TimeSpan Tolerance = TimeSpan.FromMinutes(5);
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);

    public async Task<Result> HandleAsync(string body, string? signatureHeader, CancellationToken ct)
    {
        if (!IsValidSignature(body, signatureHeader))
        {
            logger.LogWarning("Webhook refused: bad or old signature.");
            return Error.Unauthorized("webhook.signature", "Invalid signature.");
        }

        var evt = JsonSerializer.Deserialize<WebhookEvent>(body, Json);
        if (evt?.Data is null || string.IsNullOrWhiteSpace(evt.Id))
        {
            return Error.Validation("webhook.body", "Malformed event.");
        }

        var tenant = await tenants.FindBySlugAsync(evt.Data.Tenant, ct);
        if (tenant is null)
        {
            return Error.NotFound("webhook.tenant", "Unknown shop.");
        }

        tenantContext.SetTenant(tenant.Id);

        var strategy = db.Database.CreateExecutionStrategy();
        try
        {
            return await strategy.ExecuteAsync(async () =>
            {
                db.ChangeTracker.Clear();
                await using var transaction = await db.Database.BeginTransactionAsync(ct);

                // Stored in the same transaction as its effect: either both happen or neither.
                db.ProcessedWebhooks.Add(new ProcessedWebhook { EventId = evt.Id, ReceivedAt = clock.GetUtcNow() });

                var payment = await db.Payments.FirstOrDefaultAsync(p => p.Reference == evt.Data.Reference, ct);
                if (payment is null)
                {
                    return Result.Failure(Error.NotFound("webhook.payment", "Unknown payment."));
                }

                if (payment.Amount != evt.Data.Amount)
                {
                    logger.LogError("Webhook {Event}: amount {Paid} does not match payment {Expected}.", evt.Id, evt.Data.Amount, payment.Amount);
                    return Result.Failure(Error.Conflict("webhook.amount", "Amount mismatch."));
                }

                var order = await db.Orders.FirstAsync(o => o.Id == payment.OrderId, ct);
                switch (evt.Type)
                {
                    case "payment.succeeded":
                        var paid = order.MarkPaid(clock.GetUtcNow());
                        if (paid.IsFailure)
                        {
                            // Paid after the reservation expired: the money must go back. Flag it loudly.
                            logger.LogError("Payment {Reference} succeeded for order {Number}, which is {Status}. Refund it manually.",
                                payment.Reference, order.Number, order.Status);
                        }

                        payment.Status = PaymentStatus.Succeeded;
                        break;
                    case "payment.failed":
                        payment.Status = PaymentStatus.Failed;
                        break;
                    default:
                        logger.LogInformation("Webhook {Event}: type {Type} ignored.", evt.Id, evt.Type);
                        break;
                }

                await db.SaveChangesAsync(ct);
                await transaction.CommitAsync(ct);
                logger.LogInformation("Webhook {Event} ({Type}) applied to order {Number}.", evt.Id, evt.Type, order.Number);
                return Result.Success();
            });
        }
        catch (DbUpdateException e) when (e.InnerException is PostgresException { SqlState: PostgresErrorCodes.UniqueViolation })
        {
            logger.LogInformation("Webhook {Event} received again: already applied, nothing to do.", evt.Id);
            return Result.Success();
        }
    }

    /// <summary>Builds the header a provider would send. Used by FakePay and by the tests.</summary>
    public static string Sign(string body, string secret, DateTimeOffset now)
    {
        var timestamp = now.ToUnixTimeSeconds().ToString(CultureInfo.InvariantCulture);
        return $"t={timestamp},v1={Hash(timestamp, body, secret)}";
    }

    private bool IsValidSignature(string body, string? header)
    {
        var secret = configuration["Payments:WebhookSecret"];
        if (string.IsNullOrWhiteSpace(secret) || string.IsNullOrWhiteSpace(header))
        {
            return false; // no secret configured = no webhook accepted, never "anything goes"
        }

        var parts = header.Split(',').Select(p => p.Split('=', 2)).Where(p => p.Length == 2).ToDictionary(p => p[0], p => p[1]);
        if (!parts.TryGetValue("t", out var t) || !parts.TryGetValue("v1", out var v1)
            || !long.TryParse(t, NumberStyles.None, CultureInfo.InvariantCulture, out var seconds))
        {
            return false;
        }

        if ((clock.GetUtcNow() - DateTimeOffset.FromUnixTimeSeconds(seconds)).Duration() > Tolerance)
        {
            return false;
        }

        return CryptographicOperations.FixedTimeEquals(Encoding.ASCII.GetBytes(Hash(t, body, secret)), Encoding.ASCII.GetBytes(v1));
    }

    private static string Hash(string timestamp, string body, string secret) =>
        Convert.ToHexStringLower(HMACSHA256.HashData(Encoding.UTF8.GetBytes(secret), Encoding.UTF8.GetBytes($"{timestamp}.{body}")));
}
