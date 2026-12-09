using Tiendaza.Api.Modules.Orders.Domain;
using Tiendaza.Api.Modules.Orders.Services;

namespace Tiendaza.Api.Shared.Ai;

/// <summary>
/// The shop knows nothing about AI: it only tells Kipora two things. An order was delivered
/// (start the "order-follow-up" workflow, which sleeps, emails and waits), and the customer
/// rated it (send the rating to that same workflow, which was waiting for it).
/// </summary>
public sealed class KiporaOrderEvents(KiporaClient kipora) : IOrderEvents
{
    public const string FollowUpWorkflow = "order-follow-up";

    public async Task<string?> OrderDeliveredAsync(Order order, CancellationToken ct)
    {
        var run = await kipora.RunAsync(FollowUpWorkflow, new { orderNumber = order.Number }, resourceId: order.Email, ct: ct);
        return run.Id;
    }

    public async Task ReviewReceivedAsync(Order order, Review review, CancellationToken ct)
    {
        if (order.FollowUpRunId is { } runId)
        {
            await kipora.SignalAsync(runId, "review", new { rating = review.Rating, comment = review.Comment }, ct);
        }
    }
}
