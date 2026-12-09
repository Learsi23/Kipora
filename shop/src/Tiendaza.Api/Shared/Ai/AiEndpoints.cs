using Tiendaza.Api.Shared.Errors;
using Tiendaza.Api.Shared.RateLimiting;
using Tiendaza.Api.Shared.Results;
using Tiendaza.Api.Shared.Security;

namespace Tiendaza.Api.Shared.Ai;

public sealed record DecisionRequest(string RunId, string StepKey, bool Approved, string? Note);

public sealed record TeamChatRequest(string Message, string ThreadId);

/// <summary>
/// The AI team inside the shop's own back office: administrators see what the agents are
/// waiting to do and approve or deny it, and talk to the back-office agent. Only
/// administrators (never an API key), and the decision is recorded with their email.
/// </summary>
public static class AiEndpoints
{
    public static IEndpointRouteBuilder MapAiEndpoints(this IEndpointRouteBuilder app)
    {
        var group = app.MapGroup("/api/admin/ai")
            .WithTags("AI team")
            .RequireAuthorization(AppPolicies.AdminOnly)
            .RequireRateLimiting(RateLimitPolicies.BackOffice);

        group.MapGet("/approvals", async (KiporaClient kipora, CancellationToken ct) => TypedResults.Ok(await kipora.ApprovalsAsync(ct)))
            .WithSummary("What the agents are waiting to do.");

        group.MapPost("/approvals", async (DecisionRequest request, KiporaClient kipora, ICurrentUser user, CancellationToken ct) =>
            {
                var run = await kipora.DecideAsync(request.RunId, request.StepKey, request.Approved, request.Note, user.Email ?? "admin", ct);
                return TypedResults.Ok(new { run.Status, Answer = run.Text });
            })
            .WithSummary("Approve or deny. The agent continues at once.");

        group.MapPost("/chat", async (TeamChatRequest request, KiporaClient kipora, ICurrentUser user, Time.ShopClock clock, CancellationToken ct) =>
            {
                if (string.IsNullOrWhiteSpace(request.Message) || request.Message.Length > 2000)
                {
                    return Error.Validation("chat.message", "Write a message (at most 2000 characters).").ToProblem();
                }

                // A model only knows the date of its training data: without a clock it treats this
                // year as "the future". Every message carries the date and time in the shop's time zone.
                var message = $"[Now: {await clock.DescribeNowAsync(ct)}.]\n{request.Message}";

                // One conversation per admin and browser tab: the thread id is namespaced by the user.
                var run = await kipora.RunAsync("backoffice", message, threadId: $"admin:{user.UserId}:{request.ThreadId}", resourceId: user.Email, ct: ct);
                return TypedResults.Ok(new
                {
                    run.Status,
                    Answer = run.Status == "paused"
                        ? $"I need approval for \"{run.Pause?.Tool}\": it is waiting under \"AI approvals\"."
                        : run.Text
                });
            })
            .WithSummary("Talk to the back-office agent (refunds, cancellations, sales questions).");

        // The staff agents: each one reads the shop's signals and leaves proposals in the AI inbox.
        group.MapPost("/agents/{agent}", async (string agent, AgentRunRequest? request, KiporaClient kipora, ICurrentUser user, Time.ShopClock clock, CancellationToken ct) =>
            {
                if (!StaffAgents.TryGetValue(agent, out var task))
                {
                    return Error.NotFound("agent.not_found", $"Unknown agent. Use one of: {string.Join(", ", StaffAgents.Keys)}.").ToProblem();
                }

                var extra = request?.Message?.Trim();
                if (extra is { Length: > 1000 })
                {
                    return Error.Validation("agent.message", "At most 1000 characters.").ToProblem();
                }

                var message = $"[Now: {await clock.DescribeNowAsync(ct)}.]\n{task}" + (string.IsNullOrEmpty(extra) ? "" : $"\nThe staff member adds: {extra}");
                var run = await kipora.RunAsync(agent, message, resourceId: user.Email, ct: ct);
                return TypedResults.Ok(new { run.Id, run.Status, Answer = run.Text });
            })
            .WithSummary("Runs a staff agent (briefing, restock, content, reviews, risk, catalog).");

        // The bots' conversations: the latest runs of every bot agent, grouped by conversation.
        group.MapGet("/conversations", async (KiporaClient kipora, CancellationToken ct) =>
            {
                var runs = new List<KiporaRunSummary>();
                foreach (var agent in BotAgents)
                {
                    runs.AddRange(await kipora.ListRunsAsync(agent, 100, ct));
                }

                return TypedResults.Ok(runs
                    .Where(r => r.ThreadId is not null)
                    .GroupBy(r => r.ThreadId!)
                    .Select(g => new
                    {
                        Thread = g.Key,
                        Agent = g.First().Agent,
                        Last = g.Max(r => r.CreatedAt),
                        Messages = g.OrderBy(r => r.CreatedAt).Select(r => new { r.CreatedAt, Question = StripPrefix(r.InputText), Answer = r.OutputText, r.Status })
                    })
                    .OrderByDescending(c => c.Last)
                    .Take(50));
            })
            .WithSummary("The latest conversations of the shop's chatbots.");

        return app;
    }

    /// <summary>What each staff agent is asked to do when someone presses its button.</summary>
    private static readonly Dictionary<string, string> StaffAgents = new()
    {
        ["briefing"] = "Write today's briefing for the team.",
        ["restock"] = "Check which products will run out soon and propose what to reorder.",
        ["content"] = "Improve the product descriptions that are missing or too short.",
        ["reviews"] = "Read the recent reviews and propose replies for the ones that need one.",
        ["risk"] = "Check the paid orders that are not shipped yet and flag the ones worth a look.",
        ["catalog"] = "Check the catalogue for problems and report them.",
    };

    /// <summary>Every combination of a bot's abilities is its own agent (see Bot.AgentName).</summary>
    public static readonly string[] BotAgents = BuildBotAgents();

    private static string[] BuildBotAgents()
    {
        var letters = new[] { "p", "o", "k", "h" };
        var names = new List<string> { "bot" };
        for (var mask = 1; mask < 16; mask++)
        {
            names.Add("bot-" + string.Join('-', letters.Where((_, i) => (mask & (1 << i)) != 0)));
        }

        return [.. names];
    }

    /// <summary>The chat route adds "[Now: ...]" in front of the customer's words; the panel shows only their words.</summary>
    private static string StripPrefix(string text) =>
        text.StartsWith("[Now:", StringComparison.Ordinal) && text.IndexOf('\n') is var i and > 0 ? text[(i + 1)..] : text;
}

public sealed record AgentRunRequest(string? Message);
