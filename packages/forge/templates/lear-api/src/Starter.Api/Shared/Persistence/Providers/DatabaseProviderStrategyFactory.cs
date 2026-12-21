namespace Starter.Api.Shared.Persistence.Providers;

public static class DatabaseProviderStrategyFactory
{
    /// <summary>
    /// The single switch on provider in the whole codebase. Everything else asks the
    /// strategy.
    /// </summary>
    public static IDatabaseProviderStrategy Create(DatabaseProvider provider) => provider switch
    {
        DatabaseProvider.PostgreSql => new PostgreSqlProviderStrategy(),
        DatabaseProvider.SqlServer => new SqlServerProviderStrategy(),
        _ => throw new NotSupportedException($"No strategy is registered for provider '{provider}'.")
    };
}