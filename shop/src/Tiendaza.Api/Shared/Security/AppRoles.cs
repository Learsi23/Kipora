namespace Tiendaza.Api.Shared.Security;

public static class AppRoles
{
    /// <summary>Runs the shop: orders, refunds, catalogue, sales figures, the AI team's approvals.</summary>
    public const string Admin = "Admin";

    /// <summary>Someone who registered to buy: sees their own orders and nothing else.</summary>
    public const string Customer = "Customer";

    public static readonly IReadOnlyList<string> All = [Admin, Customer];
}
