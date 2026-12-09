using Microsoft.EntityFrameworkCore.Migrations;

namespace Tiendaza.Api.Shared.Persistence;

/// <summary>
/// SQL for Row-Level Security, used from migrations. Kept in one place so every tenant
/// table gets exactly the same policy.
/// </summary>
public static class RowLevelSecurity
{
    /// <summary>The login role the API runs as. It must not own the tables and must not have BYPASSRLS.</summary>
    public const string AppRole = "tiendaza_app";

    private const string CurrentTenant = "NULLIF(current_setting('app.tenant_id', true), '')::uuid";

    public static void EnableFor(MigrationBuilder migrationBuilder, params string[] tables)
    {
        foreach (var table in tables)
        {
            migrationBuilder.Sql($"ALTER TABLE {table} ENABLE ROW LEVEL SECURITY;");

            // FORCE: the policy applies to the table owner too, not only to other roles.
            migrationBuilder.Sql($"ALTER TABLE {table} FORCE ROW LEVEL SECURITY;");

            migrationBuilder.Sql($"""
                CREATE POLICY tenant_isolation ON {table}
                    USING (tenant_id = {CurrentTenant})
                    WITH CHECK (tenant_id = {CurrentTenant});
                """);
        }
    }

    public static void DisableFor(MigrationBuilder migrationBuilder, params string[] tables)
    {
        foreach (var table in tables)
        {
            migrationBuilder.Sql($"DROP POLICY IF EXISTS tenant_isolation ON {table};");
            migrationBuilder.Sql($"ALTER TABLE {table} NO FORCE ROW LEVEL SECURITY;");
            migrationBuilder.Sql($"ALTER TABLE {table} DISABLE ROW LEVEL SECURITY;");
        }
    }

    /// <summary>The audit log is append-only for the app: it may add and read, never change or remove.</summary>
    public static void MakeAppendOnly(MigrationBuilder migrationBuilder, string table) =>
        migrationBuilder.Sql($"""
            DO $$
            BEGIN
                IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '{AppRole}') THEN
                    REVOKE UPDATE, DELETE, TRUNCATE ON {table} FROM {AppRole};
                END IF;
            END $$;
            """);
}
