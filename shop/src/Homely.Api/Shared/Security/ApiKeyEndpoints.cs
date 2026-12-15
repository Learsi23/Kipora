using System.Security.Cryptography;

using Microsoft.EntityFrameworkCore;

using Tiendaza.Api.Shared.Errors;
using Tiendaza.Api.Shared.Persistence;
using Tiendaza.Api.Shared.Results;

namespace Tiendaza.Api.Shared.Security;

public sealed record CreateApiKeyRequest(string Name, IReadOnlyList<string> Scopes, int? ExpiresInDays);

public sealed record CreatedApiKey(Guid Id, string Name, string Key, IReadOnlyCollection<string> Scopes, DateTimeOffset? ExpiresAt);

public sealed record ApiKeyItem(Guid Id, string Name, string Prefix, IReadOnlyCollection<string> Scopes, DateTimeOffset? ExpiresAt,
    DateTimeOffset? LastUsedAt, bool Revoked);

/// <summary>
/// Keys for services, such as the Kipora agents. Administrators create them with exactly the
/// scopes the service needs; the full key is shown ONCE, only its hash is stored.
/// </summary>
public static class ApiKeyEndpoints
{
    public static IEndpointRouteBuilder MapApiKeyEndpoints(this IEndpointRouteBuilder app)
    {
        var group = app.MapGroup("/api/admin/api-keys").WithTags("API keys").RequireAuthorization(AppPolicies.AdminOnly);

        group.MapPost("/", async (CreateApiKeyRequest request, AppDbContext db, TimeProvider clock, CancellationToken ct) =>
            {
                var unknown = request.Scopes.Except(AppPolicies.Scopes).ToList();
                if (string.IsNullOrWhiteSpace(request.Name) || request.Scopes.Count == 0 || unknown.Count > 0)
                {
                    return Error.Validation("api_key.scopes",
                        $"Give a name and at least one scope of: {string.Join(", ", AppPolicies.Scopes)}.").ToProblem();
                }

                var prefix = "tz" + Convert.ToHexStringLower(RandomNumberGenerator.GetBytes(5));
                var secret = SecureHash.GenerateToken();
                var key = new ApiKey
                {
                    Name = request.Name.Trim(),
                    Prefix = prefix,
                    KeyHash = SecureHash.Hash(secret),
                    Scopes = string.Join(' ', request.Scopes.Distinct()),
                    ExpiresAt = request.ExpiresInDays is { } days ? clock.GetUtcNow().AddDays(days) : null
                };
                db.ApiKeys.Add(key);
                await db.SaveChangesAsync(ct);

                return TypedResults.Ok(new CreatedApiKey(key.Id, key.Name, $"{prefix}.{secret}", key.GetScopes(), key.ExpiresAt));
            })
            .WithSummary("Creates a key. The response is the only time the full key is visible.");

        group.MapGet("/", async (AppDbContext db, CancellationToken ct) =>
                TypedResults.Ok((await db.ApiKeys.AsNoTracking().OrderBy(k => k.Name).ToListAsync(ct))
                    .Select(k => new ApiKeyItem(k.Id, k.Name, k.Prefix, k.GetScopes(), k.ExpiresAt, k.LastUsedAt, k.RevokedAt is not null))))
            .WithSummary("The keys, without their secrets.");

        group.MapDelete("/{id:guid}", async (Guid id, AppDbContext db, TimeProvider clock, CancellationToken ct) =>
            {
                var key = await db.ApiKeys.FirstOrDefaultAsync(k => k.Id == id, ct);
                if (key is null)
                {
                    return Error.NotFound("api_key.not_found", "No such key.").ToProblem();
                }

                key.RevokedAt = clock.GetUtcNow();
                await db.SaveChangesAsync(ct);
                return TypedResults.NoContent();
            })
            .WithSummary("Revokes a key at once.");

        return app;
    }
}
