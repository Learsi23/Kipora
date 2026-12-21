namespace Starter.Api.Shared.Persistence.Providers;

/// <summary>
/// The database engines this boilerplate supports out of the box.
/// <para>
/// SQLite is deliberately absent. It has no real decimal type — it stores decimals as
/// text or floating point — and EF Core cannot translate comparisons or sums over them.
/// An application that adds up money on every order would silently drift, which is a far
/// worse outcome than not offering the option.
/// </para>
/// </summary>
public enum DatabaseProvider
{
    PostgreSql = 0,
    SqlServer = 1
}