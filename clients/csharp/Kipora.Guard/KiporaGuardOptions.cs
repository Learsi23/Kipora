namespace Kipora.Guard;

/// <summary>
/// Settings, from the "KiporaGuard" section (or KIPORA_GUARD_URL, KIPORA_GUARD_SOURCE, KIPORA_GUARD_SECRET).
/// With no Url, Guard is off and the middleware does nothing.
/// </summary>
public sealed class KiporaGuardOptions
{
    public const string Section = "KiporaGuard";

    /// <summary>Kipora's address, for example http://localhost:4400.</summary>
    public string? Url { get; set; }

    /// <summary>The source id Kipora gave this system (src_...).</summary>
    public string? Source { get; set; }

    /// <summary>The source's secret (kgs_...). Keep it in user secrets or environment variables, never in Git.</summary>
    public string? Secret { get; set; }

    /// <summary>Where the pop-up's main button goes; "{id}" becomes the incident id. Default: Kipora Studio.</summary>
    public string? AlertLink { get; set; }

    /// <summary>Where the widget and the alerts are served. Default "/kipora-guard".</summary>
    public string MountPath { get; set; } = "/kipora-guard";

    /// <summary>Only users in this role get the alerts. Default "Admin". Or set AdminPolicy.</summary>
    public string AdminRole { get; set; } = "Admin";

    /// <summary>An authorization policy for the alerts instead of the role.</summary>
    public string? AdminPolicy { get; set; }

    public int BlockRefreshSeconds { get; set; } = 30;

    /// <summary>
    /// Look at form and JSON fields (bodies up to MaxBodyBytes) and send Guard only those that look like an attack.
    /// Password-like fields are never read. Default true.
    /// </summary>
    public bool InspectBodies { get; set; } = true;

    public int MaxBodyBytes { get; set; } = 64 * 1024;

    /// <summary>Serve the browser sensor ({mount}/sensor.js) and accept its reports ({mount}/sensor). Default true.</summary>
    public bool Sensor { get; set; } = true;

    public bool Enabled => !string.IsNullOrWhiteSpace(Url) && !string.IsNullOrWhiteSpace(Source) && !string.IsNullOrWhiteSpace(Secret);
}
