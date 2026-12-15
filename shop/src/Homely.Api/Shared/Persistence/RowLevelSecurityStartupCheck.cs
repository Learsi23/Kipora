using Microsoft.EntityFrameworkCore;

namespace Tiendaza.Api.Shared.Persistence;

/// <summary>
/// Refuses to start the API if its database role can bypass Row-Level Security.
/// A superuser, a role with BYPASSRLS or the table owner without FORCE would make every
/// policy silently do nothing. A check that stops the start is much louder than a leak.
/// </summary>
public sealed class RowLevelSecurityStartupCheck(IServiceScopeFactory scopes, ILogger<RowLevelSecurityStartupCheck> logger)
    : IHostedService
{
    public async Task StartAsync(CancellationToken cancellationToken)
    {
        await using var scope = scopes.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();

        var canBypass = await db.Database
            .SqlQuery<bool>($"SELECT (rolsuper OR rolbypassrls) AS \"Value\" FROM pg_roles WHERE rolname = current_user")
            .SingleAsync(cancellationToken);

        if (canBypass)
        {
            throw new InvalidOperationException(
                "The database role can bypass Row-Level Security (SUPERUSER or BYPASSRLS). " +
                "Connect as the least-privileged app role instead.");
        }

        logger.LogInformation("Row-Level Security check passed: the database role cannot bypass the policies.");
    }

    public Task StopAsync(CancellationToken cancellationToken) => Task.CompletedTask;
}
