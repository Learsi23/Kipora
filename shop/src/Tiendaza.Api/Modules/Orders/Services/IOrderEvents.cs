using Tiendaza.Api.Modules.Orders.Domain;

namespace Tiendaza.Api.Modules.Orders.Services;

/// <summary>
/// Moments other parts of the system care about. The orders module only announces them;
/// what happens next (today: Kipora's follow-up workflow) lives elsewhere and can fail
/// without failing the order.
/// </summary>
public interface IOrderEvents
{
    /// <summary>Returns the id of whatever was started for the order, if anything.</summary>
    Task<string?> OrderDeliveredAsync(Order order, CancellationToken ct);

    Task ReviewReceivedAsync(Order order, Review review, CancellationToken ct);
}

/// <summary>Used when no AI service is configured: nothing happens.</summary>
public sealed class NoOrderEvents : IOrderEvents
{
    public Task<string?> OrderDeliveredAsync(Order order, CancellationToken ct) => Task.FromResult<string?>(null);

    public Task ReviewReceivedAsync(Order order, Review review, CancellationToken ct) => Task.CompletedTask;
}
