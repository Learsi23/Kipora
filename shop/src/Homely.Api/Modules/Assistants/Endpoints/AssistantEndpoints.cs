using System.Text.RegularExpressions;

using Microsoft.AspNetCore.OutputCaching;
using Microsoft.EntityFrameworkCore;

using Tiendaza.Api.Modules.Assistants.Domain;
using Tiendaza.Api.Modules.Assistants.Services;
using Tiendaza.Api.Modules.Catalog.Endpoints;
using Tiendaza.Api.Shared.Errors;
using Tiendaza.Api.Shared.Persistence;
using Tiendaza.Api.Shared.RateLimiting;
using Tiendaza.Api.Shared.Results;
using Tiendaza.Api.Shared.Security;

namespace Tiendaza.Api.Modules.Assistants.Endpoints;

public sealed record BotRequest(
    string Slug, string Name, BotShape Shape, string Color, string Position, string Greeting, string Instructions,
    bool CanSearchProducts, bool CanLookUpOrders, bool UseKnowledge, bool CanHandOff, string AllowedOrigins, bool IsActive);

public sealed record BotView(
    Guid Id, string Slug, string Name, BotShape Shape, string Color, string Position, string Greeting, string Instructions,
    bool CanSearchProducts, bool CanLookUpOrders, bool UseKnowledge, bool CanHandOff, string AllowedOrigins, bool IsActive,
    bool HasLogo, string Agent);

/// <summary>What anyone may see: the look and the greeting. Never the instructions.</summary>
public sealed record BotLook(string Slug, string Name, BotShape Shape, string Color, string Position, string Greeting, bool HasLogo);

public sealed record CreateTaskRequest(
    AiTaskKind Kind, string Title, string Body, string Agent, long? OrderNumber, Guid? ProductId,
    string? ProposedText, string? CustomerEmail, string? DedupKey);

public sealed record CloseTaskRequest(AiTaskStatus Status);

/// <summary>
/// The assistants: chatbots (with their look), the documents they answer from, the AI inbox, and the
/// signals the staff agents work from. Administrators manage everything; API keys get only their scope.
/// </summary>
public static partial class AssistantEndpoints
{
    public static IEndpointRouteBuilder MapAssistantEndpoints(this IEndpointRouteBuilder app)
    {
        MapAdmin(app.MapGroup("/api/admin/assistants").WithTags("Assistants (admin)")
            .RequireAuthorization(AppPolicies.AdminOnly).RequireRateLimiting(RateLimitPolicies.BackOffice));
        MapPublic(app.MapGroup("/api/bots").WithTags("Bots (public)").AllowAnonymous());
        MapForAgents(app.MapGroup("/api/assistants").WithTags("Assistants (agents)"));
        return app;
    }

    // ------------------------------------------------------------------ admin

    private static void MapAdmin(RouteGroupBuilder group)
    {
        group.MapGet("/bots", async (AppDbContext db, CancellationToken ct) =>
                TypedResults.Ok((await db.Bots.AsNoTracking().OrderBy(b => b.Name).ToListAsync(ct)).Select(ToView)))
            .WithSummary("Every bot of the shop.");

        group.MapPost("/bots", async (BotRequest request, AppDbContext db, CancellationToken ct) =>
            {
                if (Validate(request) is { } invalid) return invalid.ToProblem();
                var slug = request.Slug.Trim().ToLowerInvariant();
                if (await db.Bots.AnyAsync(b => b.Slug == slug, ct))
                {
                    return Error.Conflict("bot.slug", "Another bot already uses that name in the code (slug).").ToProblem();
                }

                var bot = new Bot { Slug = slug, Name = request.Name.Trim() };
                Apply(bot, request);
                db.Bots.Add(bot);
                await db.SaveChangesAsync(ct);
                return TypedResults.Ok(ToView(bot));
            })
            .WithSummary("Creates a bot.");

        group.MapPut("/bots/{id:guid}", async (Guid id, BotRequest request, AppDbContext db, CancellationToken ct) =>
            {
                if (Validate(request) is { } invalid) return invalid.ToProblem();
                var bot = await db.Bots.FirstOrDefaultAsync(b => b.Id == id, ct);
                if (bot is null) return Error.NotFound("bot.not_found", "No such bot.").ToProblem();
                var slug = request.Slug.Trim().ToLowerInvariant();
                if (slug != bot.Slug && await db.Bots.AnyAsync(b => b.Slug == slug, ct))
                {
                    return Error.Conflict("bot.slug", "Another bot already uses that name in the code (slug).").ToProblem();
                }

                bot.Slug = slug;
                Apply(bot, request);
                await db.SaveChangesAsync(ct);
                return TypedResults.Ok(ToView(bot));
            })
            .WithSummary("Changes a bot.");

        group.MapDelete("/bots/{id:guid}", async (Guid id, AppDbContext db, CancellationToken ct) =>
            {
                var bot = await db.Bots.FirstOrDefaultAsync(b => b.Id == id, ct);
                if (bot is null) return Error.NotFound("bot.not_found", "No such bot.").ToProblem();
                db.Bots.Remove(bot); // soft delete: the auditing interceptor keeps the row, marked deleted
                await db.SaveChangesAsync(ct);
                return TypedResults.NoContent();
            })
            .WithSummary("Removes a bot.");

        group.MapPost("/bots/{id:guid}/logo", async (Guid id, IFormFile file, AppDbContext db, CancellationToken ct) =>
            {
                var bot = await db.Bots.FirstOrDefaultAsync(b => b.Id == id, ct);
                if (bot is null) return Error.NotFound("bot.not_found", "No such bot.").ToProblem();
                if (file.Length is <= 0 or > 200 * 1024)
                {
                    return Error.Validation("bot.logo", "The logo must be at most 200 KB.").ToProblem();
                }

                using var buffer = new MemoryStream();
                await file.CopyToAsync(buffer, ct);
                var bytes = buffer.ToArray();

                // By content, not by name or by what the browser claims. SVG is refused: it can carry script.
                var type = ImageType(bytes);
                if (type is null)
                {
                    return Error.Validation("bot.logo", "The logo must be a PNG, JPEG or WebP image.").ToProblem();
                }

                bot.Logo = bytes;
                bot.LogoContentType = type;
                await db.SaveChangesAsync(ct);
                return TypedResults.NoContent();
            })
            .DisableAntiforgery() // a bearer token, not a cookie: there is no cross-site form to forge
            .WithSummary("Uploads the bot's logo (PNG, JPEG or WebP, max 200 KB).");

        group.MapDelete("/bots/{id:guid}/logo", async (Guid id, AppDbContext db, CancellationToken ct) =>
            {
                var bot = await db.Bots.FirstOrDefaultAsync(b => b.Id == id, ct);
                if (bot is null) return Error.NotFound("bot.not_found", "No such bot.").ToProblem();
                bot.Logo = null;
                bot.LogoContentType = null;
                await db.SaveChangesAsync(ct);
                return TypedResults.NoContent();
            });

        group.MapGet("/knowledge", async (AppDbContext db, CancellationToken ct) =>
                TypedResults.Ok(await db.KnowledgeDocuments.AsNoTracking().OrderByDescending(d => d.CreatedAt)
                    .Select(d => new { d.Id, d.Title, d.FileName, d.Pages, d.Chunks, d.SizeBytes, d.CreatedAt }).ToListAsync(ct)))
            .WithSummary("The documents the bots answer from.");

        group.MapPost("/knowledge", async (IFormFile file, [Microsoft.AspNetCore.Mvc.FromForm] string? title, KnowledgeService knowledge, CancellationToken ct) =>
            {
                await using var stream = file.OpenReadStream();
                var result = await knowledge.AddPdfAsync(title ?? "", file.FileName, stream, file.Length, ct);
                return result.ToHttpResult(d => TypedResults.Ok(new { d.Id, d.Title, d.Pages, d.Chunks }));
            })
            .DisableAntiforgery()
            .WithSummary("Adds a PDF (max 10 MB). Its text is read once and cut into pieces.");

        group.MapDelete("/knowledge/{id:guid}", async (Guid id, AppDbContext db, CancellationToken ct) =>
            {
                var doc = await db.KnowledgeDocuments.FirstOrDefaultAsync(d => d.Id == id, ct);
                if (doc is null) return Error.NotFound("knowledge.not_found", "No such document.").ToProblem();

                // The pieces go for good (they are only a copy of the PDF's text); the document row is kept, marked deleted.
                await db.KnowledgeChunks.Where(c => c.DocumentId == id).ExecuteDeleteAsync(ct);
                db.KnowledgeDocuments.Remove(doc);
                await db.SaveChangesAsync(ct);
                return TypedResults.NoContent();
            });

        group.MapGet("/knowledge/search", async (string q, KnowledgeService knowledge, CancellationToken ct) =>
                TypedResults.Ok(await knowledge.SearchAsync(q, 4, ct)))
            .WithSummary("Try a question: the pieces a bot would get.");

        group.MapGet("/tasks", async (string? status, AppDbContext db, CancellationToken ct) =>
            {
                var wanted = Enum.TryParse<AiTaskStatus>(status, true, out var s) ? s : AiTaskStatus.Open;
                return TypedResults.Ok(await db.AiTasks.AsNoTracking().Where(t => t.Status == wanted)
                    .OrderByDescending(t => t.CreatedAt).Take(200).ToListAsync(ct));
            })
            .WithSummary("The AI inbox.");

        group.MapPost("/tasks/{id:guid}/close", async (Guid id, CloseTaskRequest request, AppDbContext db, ICurrentUser user, TimeProvider clock, CancellationToken ct) =>
            {
                if (request.Status == AiTaskStatus.Open)
                {
                    return Error.Validation("task.status", "Close it as Done or Dismissed.").ToProblem();
                }

                var task = await db.AiTasks.FirstOrDefaultAsync(t => t.Id == id, ct);
                if (task is null) return Error.NotFound("task.not_found", "No such task.").ToProblem();
                Close(task, request.Status, user, clock);
                await db.SaveChangesAsync(ct);
                return TypedResults.NoContent();
            });

        group.MapPost("/tasks/{id:guid}/apply", async (
                Guid id, AppDbContext db, ICurrentUser user, TimeProvider clock, IOutputCacheStore cache, CancellationToken ct) =>
            {
                var task = await db.AiTasks.FirstOrDefaultAsync(t => t.Id == id, ct);
                if (task is null) return Error.NotFound("task.not_found", "No such task.").ToProblem();
                if (task.Status != AiTaskStatus.Open)
                {
                    return Error.Conflict("task.closed", "That task is already closed.").ToProblem();
                }

                // Only a new description can be applied by a click; everything else is done by a person.
                if (task is not { Kind: AiTaskKind.ProductText, ProductId: { } productId, ProposedText: { Length: > 0 } text })
                {
                    return Error.Validation("task.apply", "Only a product text can be applied from here.").ToProblem();
                }

                var product = await db.Products.FirstOrDefaultAsync(p => p.Id == productId, ct);
                if (product is null) return Error.NotFound("product.not_found", "The product no longer exists.").ToProblem();

                product.Description = text.Length > 2000 ? text[..2000] : text;
                Close(task, AiTaskStatus.Done, user, clock);
                await db.SaveChangesAsync(ct);
                await cache.EvictByTagAsync(CatalogEndpoints.CachePolicy, ct);
                return TypedResults.NoContent();
            })
            .WithSummary("Applies a proposed product description.");
    }

    // ------------------------------------------------------------------ public

    private static void MapPublic(RouteGroupBuilder group)
    {
        group.MapGet("/{slug}", async (string slug, AppDbContext db, CancellationToken ct) =>
            {
                var bot = await db.Bots.AsNoTracking().FirstOrDefaultAsync(b => b.Slug == slug && b.IsActive, ct);
                return bot is null
                    ? Error.NotFound("bot.not_found", "No such bot.").ToProblem()
                    : TypedResults.Ok(new BotLook(bot.Slug, bot.Name, bot.Shape, bot.Color, bot.Position, bot.Greeting, bot.Logo is not null));
            })
            .RequireRateLimiting(RateLimitPolicies.Search)
            .WithSummary("A bot's look and greeting, for the chat button.");

        group.MapGet("/{slug}/logo", async (string slug, AppDbContext db, HttpContext http, CancellationToken ct) =>
            {
                var logo = await db.Bots.AsNoTracking().Where(b => b.Slug == slug && b.IsActive && b.Logo != null)
                    .Select(b => new { b.Logo, b.LogoContentType }).FirstOrDefaultAsync(ct);
                if (logo is null) return Error.NotFound("bot.logo", "No logo.").ToProblem();
                http.Response.Headers.CacheControl = "public, max-age=300";
                return TypedResults.File(logo.Logo!, logo.LogoContentType);
            })
            .RequireRateLimiting(RateLimitPolicies.Search);
    }

    // ------------------------------------------------------------------ agents (API keys)

    private static void MapForAgents(RouteGroupBuilder group)
    {
        group.MapGet("/bots/{slug}", async (string slug, AppDbContext db, CancellationToken ct) =>
            {
                var bot = await db.Bots.AsNoTracking().FirstOrDefaultAsync(b => b.Slug == slug && b.IsActive, ct);
                return bot is null ? Error.NotFound("bot.not_found", "No such bot.").ToProblem() : TypedResults.Ok(ToView(bot));
            })
            .RequireAuthorization(AppPolicies.BotsRead)
            .WithSummary("A bot with its instructions and its agent (the website's server).");

        group.MapGet("/knowledge/search", async (string q, int? top, KnowledgeService knowledge, CancellationToken ct) =>
                TypedResults.Ok(await knowledge.SearchAsync(q, top ?? 4, ct)))
            .RequireAuthorization(AppPolicies.KnowledgeRead)
            .WithSummary("The best pieces of the shop's documents for a question.");

        group.MapPost("/tasks", async (CreateTaskRequest request, AppDbContext db, CancellationToken ct) =>
            {
                if (string.IsNullOrWhiteSpace(request.Title) || request.Title.Length > 200 || string.IsNullOrWhiteSpace(request.Body)
                    || request.Body.Length > 4000 || string.IsNullOrWhiteSpace(request.Agent) || request.Agent.Length > 60
                    || request.ProposedText?.Length > 2000 || request.DedupKey?.Length > 120)
                {
                    return Error.Validation("task", "Give a title (max 200), a body (max 4000) and the agent's name.").ToProblem();
                }

                var email = request.CustomerEmail?.Trim().ToLowerInvariant();

                // A return is only taken for a real order with the email it was bought with: a customer
                // (or a prompt injection) cannot file returns for someone else's orders.
                if (request.Kind == AiTaskKind.Return)
                {
                    if (request.OrderNumber is not { } number || string.IsNullOrEmpty(email)
                        || !await db.Orders.AnyAsync(o => o.Number == number && o.Email == email, ct))
                    {
                        return Error.NotFound("order.not_found", "No order with that number and email.").ToProblem();
                    }
                }

                if (request.ProductId is { } productId && !await db.Products.AnyAsync(p => p.Id == productId, ct))
                {
                    return Error.NotFound("product.not_found", "No such product.").ToProblem();
                }

                if (request.DedupKey is { Length: > 0 } key
                    && await db.AiTasks.AsNoTracking().FirstOrDefaultAsync(t => t.DedupKey == key, ct) is { } existing)
                {
                    return TypedResults.Ok(new { existing.Id, Duplicate = true });
                }

                var task = new AiTask
                {
                    Kind = request.Kind,
                    Title = request.Title.Trim(),
                    Body = request.Body.Trim(),
                    Agent = request.Agent.Trim(),
                    OrderNumber = request.OrderNumber,
                    ProductId = request.ProductId,
                    ProposedText = request.ProposedText?.Trim(),
                    CustomerEmail = email,
                    DedupKey = request.DedupKey
                };
                db.AiTasks.Add(task);
                await db.SaveChangesAsync(ct);
                return TypedResults.Ok(new { task.Id, Duplicate = false });
            })
            .RequireAuthorization(AppPolicies.TasksWrite)
            .WithSummary("Puts a proposal in the AI inbox. A person decides.");

        group.MapGet("/insights/low-stock", async (int? days, InsightService insights, CancellationToken ct) =>
                TypedResults.Ok(await insights.LowStockAsync(Math.Clamp(days ?? 30, 7, 90), ct)))
            .RequireAuthorization(AppPolicies.InsightsRead)
            .WithSummary("Products that will run out soon, with what sold in the last days.");

        group.MapGet("/insights/catalog-issues", async (InsightService insights, CancellationToken ct) =>
                TypedResults.Ok(await insights.CatalogIssuesAsync(ct)))
            .RequireAuthorization(AppPolicies.InsightsRead)
            .WithSummary("Products with a missing description, out of stock but visible, or duplicated names.");

        group.MapGet("/insights/risky-orders", async (int? days, InsightService insights, CancellationToken ct) =>
                TypedResults.Ok(await insights.RiskyOrdersAsync(Math.Clamp(days ?? 3, 1, 30), ct)))
            .RequireAuthorization(AppPolicies.InsightsRead)
            .WithSummary("Paid orders not shipped yet with signals worth a look. The rules are code; the agent only explains.");

        group.MapGet("/insights/reviews", async (int? days, int? maxRating, InsightService insights, CancellationToken ct) =>
                TypedResults.Ok(await insights.ReviewsAsync(Math.Clamp(days ?? 14, 1, 90), Math.Clamp(maxRating ?? 5, 1, 5), ct)))
            .RequireAuthorization(AppPolicies.InsightsRead)
            .WithSummary("Recent reviews with a comment.");

        group.MapGet("/insights/products/{sku}", async (string sku, AppDbContext db, CancellationToken ct) =>
            {
                var product = await db.Products.AsNoTracking().Include(p => p.Category).Include(p => p.Brand)
                    .FirstOrDefaultAsync(p => p.Sku == sku, ct);
                return product is null
                    ? Error.NotFound("product.not_found", "No product with that SKU.").ToProblem()
                    : TypedResults.Ok(new
                    {
                        product.Id, product.Sku, product.Name, product.Description, product.Price, product.Stock, product.IsActive,
                        Category = product.Category!.Name, Brand = product.Brand!.Name
                    });
            })
            .RequireAuthorization(AppPolicies.InsightsRead)
            .WithSummary("One product, by SKU, for the content agent.");
    }

    // ------------------------------------------------------------------ helpers

    private static Error? Validate(BotRequest r)
    {
        if (!SlugPattern().IsMatch(r.Slug?.Trim().ToLowerInvariant() ?? ""))
            return Error.Validation("bot.slug", "The slug: 2-60 lowercase letters, digits or dashes (it goes in the embed code).");
        if (string.IsNullOrWhiteSpace(r.Name) || r.Name.Length > 80) return Error.Validation("bot.name", "A name of at most 80 characters.");
        if (!ColorPattern().IsMatch(r.Color ?? "")) return Error.Validation("bot.color", "The colour as #rrggbb.");
        if (r.Position is not ("right" or "left")) return Error.Validation("bot.position", "Position: right or left.");
        if (string.IsNullOrWhiteSpace(r.Greeting) || r.Greeting.Length > 300) return Error.Validation("bot.greeting", "A greeting of at most 300 characters.");
        if (r.Instructions?.Length > 4000) return Error.Validation("bot.instructions", "Instructions: at most 4000 characters.");
        if (r.AllowedOrigins?.Length > 1000) return Error.Validation("bot.origins", "Allowed sites: at most 1000 characters.");
        foreach (var origin in Origins(r.AllowedOrigins))
        {
            if (!Uri.TryCreate(origin, UriKind.Absolute, out var uri) || uri.Scheme is not ("https" or "http")
                || uri.AbsolutePath != "/" || origin.EndsWith('/'))
                return Error.Validation("bot.origins", $"\"{origin}\" is not a site: write it as https://example.com (no path, no slash at the end).");
        }

        return null;
    }

    private static void Apply(Bot bot, BotRequest r)
    {
        bot.Name = r.Name.Trim();
        bot.Shape = r.Shape;
        bot.Color = r.Color;
        bot.Position = r.Position;
        bot.Greeting = r.Greeting.Trim();
        bot.Instructions = (r.Instructions ?? "").Trim();
        bot.CanSearchProducts = r.CanSearchProducts;
        bot.CanLookUpOrders = r.CanLookUpOrders;
        bot.UseKnowledge = r.UseKnowledge;
        bot.CanHandOff = r.CanHandOff;
        bot.AllowedOrigins = string.Join(' ', Origins(r.AllowedOrigins));
        bot.IsActive = r.IsActive;
    }

    private static IEnumerable<string> Origins(string? text) =>
        (text ?? "").Split([' ', ',', '\n', '\r', '\t'], StringSplitOptions.RemoveEmptyEntries).Distinct();

    private static BotView ToView(Bot b) => new(b.Id, b.Slug, b.Name, b.Shape, b.Color, b.Position, b.Greeting, b.Instructions,
        b.CanSearchProducts, b.CanLookUpOrders, b.UseKnowledge, b.CanHandOff, b.AllowedOrigins, b.IsActive, b.Logo is not null, b.AgentName());

    private static void Close(AiTask task, AiTaskStatus status, ICurrentUser user, TimeProvider clock)
    {
        task.Status = status;
        task.ClosedAt = clock.GetUtcNow();
        task.ClosedBy = user.Email;
    }

    private static string? ImageType(byte[] b) =>
        b.Length > 12 && b[0] == 0x89 && b[1] == 0x50 && b[2] == 0x4E && b[3] == 0x47 ? "image/png"
        : b.Length > 3 && b[0] == 0xFF && b[1] == 0xD8 && b[2] == 0xFF ? "image/jpeg"
        : b.Length > 12 && b[0] == 'R' && b[1] == 'I' && b[2] == 'F' && b[3] == 'F' && b[8] == 'W' && b[9] == 'E' && b[10] == 'B' && b[11] == 'P' ? "image/webp"
        : null;

    [GeneratedRegex("^[a-z0-9][a-z0-9-]{1,59}$")]
    private static partial Regex SlugPattern();

    [GeneratedRegex("^#[0-9a-fA-F]{6}$")]
    private static partial Regex ColorPattern();
}
