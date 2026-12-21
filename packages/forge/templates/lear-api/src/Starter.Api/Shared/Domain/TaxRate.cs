using System.ComponentModel.DataAnnotations;


using Microsoft.EntityFrameworkCore;

namespace Starter.Api.Shared.Domain;

/// <summary>
/// Lives in Shared rather than in Catalog because both goods and shipping are taxed.
/// Prices are stored net (excluding tax) and the gross price is derived from this rate.
/// Storing gross instead would make the net price a rounded, lossy back-calculation,
/// which is exactly the number an invoice and a VAT return need to be exact.
/// </summary>
public sealed class TaxRate : AuditableEntity
{
    /// <summary>Display name, e.g. "Moms 25%" or "IVA reducido 10%".</summary>
    [MaxLength(100)]
    public required string Name { get; set; }

    /// <summary>Percentage, e.g. 25.00 for 25%.</summary>
    [Precision(5, 2)]
    public decimal Rate { get; set; }

    /// <summary>ISO 3166-1 alpha-2, e.g. "SE". Null means it applies everywhere.</summary>
    [MaxLength(2)]
    public string? CountryCode { get; set; }

    public bool IsDefault { get; set; }

    public bool IsActive { get; set; } = true;

    /// <summary>Applies the rate to a net amount, rounded half away from zero to 2 decimals.</summary>
    public decimal ToGross(decimal netAmount) =>
        Math.Round(netAmount * (1 + (Rate / 100m)), 2, MidpointRounding.AwayFromZero);
}