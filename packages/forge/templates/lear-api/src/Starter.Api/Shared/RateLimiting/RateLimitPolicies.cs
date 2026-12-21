namespace Starter.Api.Shared.RateLimiting;

public static class RateLimitPolicies
{
    /// <summary>Applied to every endpoint unless a stricter policy is requested.</summary>
    public const string Global = "global";

    /// <summary>Credential endpoints: login, register, password reset, token refresh.</summary>
    public const string Authentication = "authentication";
}
