using System.Data.Common;

using Tiendaza.Api.Shared.MultiTenancy;

using Microsoft.EntityFrameworkCore.Diagnostics;

namespace Tiendaza.Api.Shared.Persistence.Interceptors;

/// <summary>
/// Layer two of tenant isolation. Every time EF opens a connection, the current tenant is
/// written into the PostgreSQL session variable <c>app.tenant_id</c>. Row-Level Security
/// policies on the CRM tables compare against that variable, so even a query that forgot
/// its filter (raw SQL, IgnoreQueryFilters, a bug) only sees the current tenant's rows.
/// <para>
/// An unresolved tenant writes an empty string, which the policies turn into NULL, which
/// matches no row at all. The default is "see nothing", never "see everything".
/// </para>
/// </summary>
public sealed class TenantSessionInterceptor(ITenantContext tenantContext) : DbConnectionInterceptor
{
    private const string Sql = "SELECT set_config('app.tenant_id', @tenant_id, false)";

    public override void ConnectionOpened(DbConnection connection, ConnectionEndEventData eventData)
    {
        using var command = CreateCommand(connection);
        command.ExecuteNonQuery();
    }

    public override async Task ConnectionOpenedAsync(
        DbConnection connection,
        ConnectionEndEventData eventData,
        CancellationToken cancellationToken = default)
    {
        await using var command = CreateCommand(connection);
        await command.ExecuteNonQueryAsync(cancellationToken);
    }

    private DbCommand CreateCommand(DbConnection connection)
    {
        var command = connection.CreateCommand();
        command.CommandText = Sql;

        var parameter = command.CreateParameter();
        parameter.ParameterName = "tenant_id";
        parameter.Value = tenantContext.IsResolved ? tenantContext.TenantId.ToString() : string.Empty;
        command.Parameters.Add(parameter);

        return command;
    }
}
