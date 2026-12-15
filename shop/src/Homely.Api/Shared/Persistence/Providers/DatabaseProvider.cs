namespace Tiendaza.Api.Shared.Persistence.Providers;

/// <summary>
/// The database engines the API supports. Tiendaza is PostgreSQL only: row-level security,
/// <c>uuidv7()</c>, sequences and trigram search are PostgreSQL features it relies on.
/// The strategy seam stays, so adding an engine later is still one class.
/// </summary>
public enum DatabaseProvider
{
    PostgreSql = 0
}
