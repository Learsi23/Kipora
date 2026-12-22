using System.Collections.Concurrent;
using System.Collections.Frozen;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;

namespace Kipora.Guard;

/// <summary>What your code can use: tell Guard something, or ask whether someone is blocked.</summary>
public interface IKiporaGuard
{
    bool Enabled { get; }

    /// <summary>Queues an event; it is sent within two seconds, with others. Never waits, never throws.</summary>
    void Report(GuardEvent e);

    /// <summary>Is this address, account or API key name blocked? Uses the local copy: no network call.</summary>
    GuardBlock? IsBlocked(string? ip = null, string? user = null, string? key = null);
}

/// <summary>
/// Keeps a copy of Guard's block list (refreshed every 30 seconds) and sends events in batches.
/// If Kipora cannot be reached the app keeps working: the last list stays, and events wait (up to 5000).
/// </summary>
public sealed class KiporaGuardService(GuardClient client, IOptions<KiporaGuardOptions> options, ILogger<KiporaGuardService> logger)
    : BackgroundService, IKiporaGuard
{
    private const int MaxQueue = 5000;
    private readonly ConcurrentQueue<GuardEvent> _queue = new();
    private FrozenDictionary<string, GuardBlock> _blocks = FrozenDictionary<string, GuardBlock>.Empty;
    private DateTimeOffset _lastWarning = DateTimeOffset.MinValue;

    public bool Enabled => options.Value.Enabled;

    public void Report(GuardEvent e)
    {
        if (!Enabled || _queue.Count >= MaxQueue) return;
        _queue.Enqueue(e);
    }

    public GuardBlock? IsBlocked(string? ip = null, string? user = null, string? key = null)
    {
        var now = DateTimeOffset.UtcNow;
        foreach (var (kind, value) in new[] { ("ip", ip), ("user", user), ("key", key) })
        {
            if (string.IsNullOrEmpty(value)) continue;
            if (_blocks.TryGetValue($"{kind}:{value.ToLowerInvariant()}", out var b) && (b.Until is null || b.Until > now)) return b;
        }
        return null;
    }

    /// <summary>Sends what is waiting now (also used by the tests).</summary>
    public async Task FlushAsync(CancellationToken ct = default)
    {
        while (!_queue.IsEmpty)
        {
            var batch = new List<GuardEvent>(500);
            while (batch.Count < 500 && _queue.TryDequeue(out var e)) batch.Add(e);
            try
            {
                await client.SendAsync(batch, ct);
            }
            catch (Exception ex) when (ex is not OperationCanceledException)
            {
                Warn(ex);
                if (_queue.Count + batch.Count <= MaxQueue) foreach (var e in batch) _queue.Enqueue(e);
                return;
            }
        }
    }

    public async Task RefreshBlocksAsync(CancellationToken ct = default)
    {
        try
        {
            var list = await client.BlocksAsync(ct);
            _blocks = list.GroupBy(b => $"{b.Kind}:{b.Value.ToLowerInvariant()}").ToFrozenDictionary(g => g.Key, g => g.First());
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            Warn(ex); // keep the last copy: Guard being down never blocks everyone
        }
    }

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        if (!Enabled) return;
        var nextBlocks = DateTimeOffset.MinValue;
        while (!stoppingToken.IsCancellationRequested)
        {
            if (DateTimeOffset.UtcNow >= nextBlocks)
            {
                await RefreshBlocksAsync(stoppingToken);
                nextBlocks = DateTimeOffset.UtcNow.AddSeconds(Math.Max(5, options.Value.BlockRefreshSeconds));
            }
            await FlushAsync(stoppingToken);
            try { await Task.Delay(2000, stoppingToken); } catch (OperationCanceledException) { break; }
        }
    }

    public override async Task StopAsync(CancellationToken cancellationToken)
    {
        await base.StopAsync(cancellationToken);
        if (Enabled) await FlushAsync(cancellationToken);
    }

    private void Warn(Exception ex)
    {
        if (DateTimeOffset.UtcNow - _lastWarning < TimeSpan.FromMinutes(1)) return;
        _lastWarning = DateTimeOffset.UtcNow;
        logger.LogWarning("Kipora Guard could not be reached: {Message}", ex.Message);
    }
}
