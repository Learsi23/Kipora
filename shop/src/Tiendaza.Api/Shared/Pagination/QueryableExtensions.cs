using System.Linq.Expressions;

using Microsoft.EntityFrameworkCore;

namespace Tiendaza.Api.Shared.Pagination;

public static class QueryableExtensions
{
    public static async Task<PagedResult<TResult>> ToPagedResultAsync<TSource, TResult>(
        this IQueryable<TSource> query,
        PageRequest request,
        Expression<Func<TSource, TResult>> selector,
        CancellationToken cancellationToken = default)
    {
        var totalCount = await query.CountAsync(cancellationToken);

        if (totalCount == 0)
        {
            return PagedResult.Empty<TResult>(request.Page, request.PageSize);
        }

        var items = await query
            .Skip(request.Skip)
            .Take(request.PageSize)
            .Select(selector)
            .ToListAsync(cancellationToken);

        return new PagedResult<TResult>(items, request.Page, request.PageSize, totalCount);
    }

    /// <summary>
    /// Applies a client-supplied sort against an explicit whitelist.
    /// <para>
    /// The whitelist is the security boundary: building an ordering from a raw query
    /// string, whether through raw SQL or a dynamic LINQ provider, hands the caller a way
    /// to order by — and therefore probe — columns that were never meant to be exposed.
    /// </para>
    /// </summary>
    public static IQueryable<TSource> ApplySort<TSource>(
        this IQueryable<TSource> query,
        string? sort,
        IReadOnlyDictionary<string, Expression<Func<TSource, object?>>> allowedFields,
        Expression<Func<TSource, object?>> defaultOrder)
    {
        if (string.IsNullOrWhiteSpace(sort))
        {
            return query.OrderBy(defaultOrder);
        }

        var descending = sort.StartsWith('-');
        var field = descending ? sort[1..] : sort;

        return allowedFields.TryGetValue(field, out var expression)
            ? descending ? query.OrderByDescending(expression) : query.OrderBy(expression)
            : query.OrderBy(defaultOrder);
    }
}