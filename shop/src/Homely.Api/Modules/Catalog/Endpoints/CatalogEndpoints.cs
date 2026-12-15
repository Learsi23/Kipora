using Microsoft.AspNetCore.OutputCaching;
using Microsoft.EntityFrameworkCore;

using Tiendaza.Api.Modules.Catalog.Domain;
using Tiendaza.Api.Shared.Errors;
using Tiendaza.Api.Shared.Pagination;
using Tiendaza.Api.Shared.Persistence;
using Tiendaza.Api.Shared.RateLimiting;
using Tiendaza.Api.Shared.Results;
using Tiendaza.Api.Shared.Security;
using Tiendaza.Api.Shared.Validation;

namespace Tiendaza.Api.Modules.Catalog.Endpoints;

public sealed record ProductListItem(Guid Id, string Sku, string Name, string Slug, decimal Price, bool InStock, string Category, string Brand);

public sealed record ProductDetail(
    Guid Id, string Sku, string Name, string Slug, string Description, decimal Price, int Stock,
    string Category, string CategorySlug, string Brand);

public sealed record CategoryItem(string Name, string Slug, int Products);

public sealed record ProductQuery(
    string? Search, string? Category, string? Brand, decimal? MinPrice, decimal? MaxPrice, bool? InStock,
    string? Sort, int? Page, int? PageSize);

public sealed record UpdateProductRequest(decimal? Price, int? Stock, bool? IsActive);

public static class CatalogEndpoints
{
    /// <summary>Output-cache policy and tag of the public catalogue: an admin change evicts it.</summary>
    public const string CachePolicy = "catalog";

    public static IEndpointRouteBuilder MapCatalogEndpoints(this IEndpointRouteBuilder app)
    {
        var group = app.MapGroup("/api/catalog").WithTags("Catalog");

        group.MapGet("/products", async ([AsParameters] ProductQuery query, AppDbContext db, CancellationToken ct) =>
            {
                var page = new PageRequest(query.Page, query.PageSize, query.Sort, query.Search);
                var products = db.Products.AsNoTracking().Where(p => p.IsActive);

                if (SearchExtensions.Normalize(query.Search) is { } term)
                {
                    // ILIKE '%term%' uses the trigram index (see the CatalogSearch migration),
                    // so a search over thousands of products stays fast. The user's % and _
                    // are escaped: they are text to find, not wildcards to run.
                    var pattern = $"%{EscapeLike(term)}%";
                    products = products.Where(p => EF.Functions.ILike(p.Name, pattern) || EF.Functions.ILike(p.Sku, pattern));
                }

                if (!string.IsNullOrWhiteSpace(query.Category))
                {
                    products = products.Where(p => p.Category!.Slug == query.Category);
                }

                if (!string.IsNullOrWhiteSpace(query.Brand))
                {
                    products = products.Where(p => p.Brand!.Slug == query.Brand);
                }

                if (query.MinPrice is { } min)
                {
                    products = products.Where(p => p.Price >= min);
                }

                if (query.MaxPrice is { } max)
                {
                    products = products.Where(p => p.Price <= max);
                }

                if (query.InStock == true)
                {
                    products = products.Where(p => p.Stock > 0);
                }

                var result = await products
                    .ApplySort(page.Sort, SortFields, p => p.Name)
                    .ToPagedResultAsync(page, p => new ProductListItem(
                        p.Id, p.Sku, p.Name, p.Slug, p.Price, p.Stock > 0, p.Category!.Name, p.Brand!.Name), ct);

                return TypedResults.Ok(result);
            })
            .AllowAnonymous()
            .CacheOutput(CachePolicy)
            .RequireRateLimiting(RateLimitPolicies.Search)
            .WithSummary("Searches the catalogue: text, category, brand, price range, sorting and paging.");

        group.MapGet("/products/{slug}", async (string slug, AppDbContext db, CancellationToken ct) =>
            {
                var product = await db.Products.AsNoTracking()
                    .Where(p => p.Slug == slug && p.IsActive)
                    .Select(p => new ProductDetail(p.Id, p.Sku, p.Name, p.Slug, p.Description, p.Price, p.Stock,
                        p.Category!.Name, p.Category.Slug, p.Brand!.Name))
                    .FirstOrDefaultAsync(ct);

                return product is null
                    ? Error.NotFound("product.not_found", "No product with that address.").ToProblem()
                    : TypedResults.Ok(product);
            })
            .AllowAnonymous()
            .CacheOutput(CachePolicy)
            .WithSummary("One product by its slug.");

        group.MapGet("/categories", async (AppDbContext db, CancellationToken ct) =>
                TypedResults.Ok(await db.Categories.AsNoTracking()
                    .OrderBy(c => c.Name)
                    .Select(c => new CategoryItem(c.Name, c.Slug, db.Products.Count(p => p.CategoryId == c.Id && p.IsActive)))
                    .ToListAsync(ct)))
            .AllowAnonymous()
            .CacheOutput(CachePolicy)
            .WithSummary("Categories with how many products each one has.");

        group.MapPatch("/products/{id:guid}", async (
                Guid id, UpdateProductRequest request, AppDbContext db, IOutputCacheStore cache, CancellationToken ct) =>
            {
                var product = await db.Products.FirstOrDefaultAsync(p => p.Id == id, ct);
                if (product is null)
                {
                    return Error.NotFound("product.not_found", "No such product.").ToProblem();
                }

                if (request.Price is { } price)
                {
                    product.Price = price;
                }

                if (request.Stock is { } stock)
                {
                    product.Stock = stock;
                }

                if (request.IsActive is { } active)
                {
                    product.IsActive = active;
                }

                await db.SaveChangesAsync(ct);

                // Customers must not see the old price for another minute.
                await cache.EvictByTagAsync(CachePolicy, ct);
                return TypedResults.NoContent();
            })
            .WithValidation<UpdateProductRequest>()
            .RequireAuthorization(AppPolicies.AdminOnly)
            .WithSummary("Changes a product's price, stock or visibility (administrators).");

        return app;
    }

    private static readonly Dictionary<string, System.Linq.Expressions.Expression<Func<Product, object?>>> SortFields = new()
    {
        ["name"] = p => p.Name,
        ["price"] = p => p.Price,
        ["newest"] = p => p.CreatedAt,
    };

    private static string EscapeLike(string term) =>
        term.Replace(@"\", @"\\", StringComparison.Ordinal)
            .Replace("%", @"\%", StringComparison.Ordinal)
            .Replace("_", @"\_", StringComparison.Ordinal);
}
