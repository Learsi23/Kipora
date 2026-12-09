namespace Tiendaza.Api.Shared.Persistence;

/// <summary>
/// Raw SQL fragments used in filtered indexes. They are portable because column names are
/// snake_case on every provider and <c>IS NULL</c> is standard SQL; anything that is not
/// portable — a boolean predicate, for instance — goes through
/// <see cref="Providers.IDatabaseProviderStrategy"/> instead.
/// </summary>
public static class IndexFilters
{
    public const string NotDeleted = "deleted_at IS NULL";

    public static string NotNullAndNotDeleted(string columnName) =>
        $"{columnName} IS NOT NULL AND {NotDeleted}";
}