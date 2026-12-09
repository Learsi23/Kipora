using System.ComponentModel.DataAnnotations;

namespace Tiendaza.Api.Shared.Persistence.Providers;

public sealed class DatabaseOptions
{
    public const string SectionName = "Database";

    /// <summary>
    /// Which engine to talk to. Everything provider-specific in the codebase hangs off
    /// this one value, so moving between engines is a configuration change rather than a
    /// hunt through the source.
    /// </summary>
    public DatabaseProvider Provider { get; set; } = DatabaseProvider.PostgreSql;

    [Required(AllowEmptyStrings = false, ErrorMessage = "A connection string is required.")]
    public string ConnectionString { get; set; } = string.Empty;

    /// <summary>
    /// Retries transient failures. Both providers implement this, and a managed database
    /// that briefly drops connections during failover is normal rather than exceptional.
    /// </summary>
    [Range(0, 10)]
    public int MaxRetryCount { get; set; } = 3;

    [Range(1, 300)]
    public int CommandTimeoutSeconds { get; set; } = 30;
}