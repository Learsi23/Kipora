using System.ComponentModel.DataAnnotations;

namespace Starter.Api.Shared.Domain;

public enum AddressType
{
    Shipping = 0,
    Billing = 1,
    Both = 2
}

/// <summary>
/// A separate entity rather than columns on the user: a shop needs billing and shipping
/// addresses, several saved ones, and addresses for guests who have no account at all.
/// <para>
/// <see cref="UserId"/> is an untyped id on purpose so that Shared does not take a
/// dependency on the Identity module.
/// </para>
/// </summary>
public sealed class Address : AuditableEntity
{
    public Guid? UserId { get; set; }

    /// <summary>Customer-facing label, e.g. "Home" or "Warehouse".</summary>
    [MaxLength(100)]
    public string? Label { get; set; }

    public AddressType Type { get; set; } = AddressType.Both;

    [MaxLength(100)]
    public required string FirstName { get; set; }

    [MaxLength(150)]
    public required string LastName { get; set; }

    [MaxLength(200)]
    public string? Company { get; set; }

    [MaxLength(300)]
    public required string Line1 { get; set; }

    [MaxLength(300)]
    public string? Line2 { get; set; }

    [MaxLength(120)]
    public required string City { get; set; }

    /// <summary>State, province or region. Optional: most of Europe has no such level.</summary>
    [MaxLength(120)]
    public string? Region { get; set; }

    [MaxLength(20)]
    public required string PostalCode { get; set; }

    /// <summary>ISO 3166-1 alpha-2, e.g. "SE".</summary>
    [MaxLength(2)]
    public required string CountryCode { get; set; }

    /// <summary>E.164 format, e.g. "+46701234567".</summary>
    [MaxLength(32)]
    public string? PhoneNumber { get; set; }

    public bool IsDefault { get; set; }
}