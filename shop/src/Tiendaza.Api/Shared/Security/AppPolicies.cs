namespace Tiendaza.Api.Shared.Security;

/// <summary>
/// Endpoints authorise against policies rather than role names, so that changing who
/// may do something is one edit here instead of a search across every endpoint.
/// <para>
/// The back-office policies accept two kinds of caller: an administrator signed in through
/// the website, or a service (the Kipora agents) presenting an API key with the right scope.
/// A key only ever gets the scopes it needs, so the agents cannot do what nobody gave them.
/// </para>
/// </summary>
public static class AppPolicies
{
    /// <summary>Shop administrators only (never an API key).</summary>
    public const string AdminOnly = "AdminOnly";

    /// <summary>Read orders and customers' order history.</summary>
    public const string OrdersRead = "orders:read";

    /// <summary>Change an order: ship, deliver, cancel.</summary>
    public const string OrdersWrite = "orders:write";

    /// <summary>Give money back. Kept apart from orders:write on purpose.</summary>
    public const string RefundsWrite = "refunds:write";

    /// <summary>Aggregated sales figures.</summary>
    public const string SalesRead = "sales:read";

    /// <summary>Send an email to a customer about their order.</summary>
    public const string EmailsSend = "emails:send";

    /// <summary>Read the bots' settings, including the owner's instructions (the website's server).</summary>
    public const string BotsRead = "bots:read";

    /// <summary>Search the documents the bots answer from.</summary>
    public const string KnowledgeRead = "knowledge:read";

    /// <summary>Put proposals in the AI inbox (never change anything else).</summary>
    public const string TasksWrite = "tasks:write";

    /// <summary>Read the signals the staff agents work from: low stock, catalogue issues, risky orders, reviews.</summary>
    public const string InsightsRead = "insights:read";

    public static readonly IReadOnlyList<string> Scopes = [OrdersRead, OrdersWrite, RefundsWrite, SalesRead, EmailsSend, BotsRead, KnowledgeRead, TasksWrite, InsightsRead];
}
