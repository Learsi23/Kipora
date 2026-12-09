using System.Security.Cryptography;

using Tiendaza.Api.Shared.MultiTenancy;
using Tiendaza.Api.Shared.Persistence;

namespace Tiendaza.Api.Shared.Security;

/// <summary>
/// dotnet run -- setup-keys (development only): creates the two API keys the other parts need and
/// writes each one where it is read, without printing it and without anyone's password.
///
///   agents\.env      SHOP_API_KEY  orders, refunds, sales, emails, documents, AI inbox, signals
///   web\.env.local   SHOP_WEB_KEY  only bots:read (the bot's instructions, for the chat route)
///
/// Running it again creates new keys and replaces the lines (the old keys stay valid until revoked in the panel).
/// </summary>
public static class DevKeySetup
{
    public static async Task RunAsync(WebApplication app)
    {
        if (!app.Environment.IsDevelopment())
        {
            throw new InvalidOperationException("setup-keys is for development only. In production create keys in the panel.");
        }

        using var scope = app.Services.CreateScope();
        scope.ServiceProvider.GetRequiredService<ITenantContext>().SetTenant(TenantConstants.SystemTenantId);
        var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();

        var agentsKey = Create(db, "kipora-agents",
        [
            AppPolicies.OrdersRead, AppPolicies.OrdersWrite, AppPolicies.RefundsWrite, AppPolicies.SalesRead, AppPolicies.EmailsSend,
            AppPolicies.KnowledgeRead, AppPolicies.TasksWrite, AppPolicies.InsightsRead
        ]);
        var webKey = Create(db, "website", [AppPolicies.BotsRead]);
        await db.SaveChangesAsync();

        var root = Path.GetFullPath(Path.Combine(app.Environment.ContentRootPath, "..", ".."));
        WriteLine(Path.Combine(root, "agents", ".env"), "SHOP_API_KEY", agentsKey);
        WriteLine(Path.Combine(root, "web", ".env.local"), "SHOP_WEB_KEY", webKey);
        Console.WriteLine("Done: SHOP_API_KEY in agents\\.env and SHOP_WEB_KEY in web\\.env.local (not shown). Restart the agents and the website.");
    }

    /// <summary>dotnet run -- import-pdf "path.pdf" "Title": adds a document for the bots without the panel (development).</summary>
    public static async Task ImportPdfAsync(WebApplication app, string path, string? title)
    {
        if (!app.Environment.IsDevelopment())
        {
            throw new InvalidOperationException("import-pdf is for development only. In production upload documents in the panel.");
        }

        using var scope = app.Services.CreateScope();
        scope.ServiceProvider.GetRequiredService<ITenantContext>().SetTenant(TenantConstants.SystemTenantId);
        var knowledge = scope.ServiceProvider.GetRequiredService<Modules.Assistants.Services.KnowledgeService>();
        await using var file = File.OpenRead(path);
        var result = await knowledge.AddPdfAsync(title ?? "", Path.GetFileName(path), file, file.Length, CancellationToken.None);
        Console.WriteLine(result.IsSuccess
            ? $"Added \"{result.Value.Title}\": {result.Value.Pages} pages, {result.Value.Chunks} pieces."
            : $"Not added: {result.Error.Description}");
    }

    private static string Create(AppDbContext db, string name, string[] scopes)
    {
        var prefix = "tz" + Convert.ToHexStringLower(RandomNumberGenerator.GetBytes(5));
        var secret = SecureHash.GenerateToken();
        db.ApiKeys.Add(new ApiKey { Name = name, Prefix = prefix, KeyHash = SecureHash.Hash(secret), Scopes = string.Join(' ', scopes) });
        return $"{prefix}.{secret}";
    }

    /// <summary>Replaces (or adds) one NAME=value line and keeps every other line as it was.</summary>
    private static void WriteLine(string file, string name, string value)
    {
        var lines = File.Exists(file) ? File.ReadAllLines(file).Where(l => !l.StartsWith(name + "=", StringComparison.Ordinal)).ToList() : [];
        lines.Add($"{name}={value}");
        File.WriteAllLines(file, lines);
    }
}
