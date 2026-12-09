using System.ComponentModel.DataAnnotations;

using Tiendaza.Api.Shared.Domain;

namespace Tiendaza.Api.Shared.MultiTenancy;

/// <summary>Per-shop configuration that has to be data rather than appsettings.</summary>
public sealed class TenantSettings : AuditableEntity
{
    /// <summary>ISO 4217, e.g. "SEK". One currency per tenant keeps prices comparable.</summary>
    [MaxLength(3)]
    public string Currency { get; set; } = "SEK";

    /// <summary>BCP 47 tag used for emails and default content, e.g. "sv-SE".</summary>
    [MaxLength(16)]
    public string DefaultLanguage { get; set; } = "sv-SE";

    /// <summary>ISO 3166-1 alpha-2 home country, used to pick the default tax rate.</summary>
    [MaxLength(2)]
    public string CountryCode { get; set; } = "SE";

    [MaxLength(64)]
    public string TimeZone { get; set; } = "Europe/Stockholm";

    /// <summary>
    /// Whether the storefront shows prices with tax included. Storage stays net either
    /// way; this only decides what the customer is shown.
    /// </summary>
    public bool DisplayPricesWithTax { get; set; } = true;

    [MaxLength(200)]
    public string? ContactEmail { get; set; }

    [MaxLength(2048)]
    public string? LogoUrl { get; set; }
}