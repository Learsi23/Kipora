namespace Tiendaza.Api.Shared.RateLimiting;

public static class RateLimitPolicies
{
    /// <summary>Applied to every endpoint unless a stricter policy is requested.</summary>
    public const string Global = "global";

    /// <summary>Credential endpoints: login, register, password reset, token refresh.</summary>
    public const string Authentication = "authentication";

    /// <summary>Catalogue search: generous, but a scraper hammering it is slowed down.</summary>
    public const string Search = "search";

    /// <summary>Creating orders: a person does not check out 10 times a minute; a bot does.</summary>
    public const string Checkout = "checkout";

    /// <summary>Anonymous lookups by number (orders, payments, reviews): stops walking through numbers.</summary>
    public const string Lookup = "lookup";

    /// <summary>The back office, per administrator or per API key (the AI agents).</summary>
    public const string BackOffice = "backoffice";
}
