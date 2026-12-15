using System.Linq.Expressions;

namespace Tiendaza.Api.Shared.Pagination;

/// <summary>
/// Case-insensitive "contains" that every provider can translate.
/// <para>
/// <c>EF.Functions.ILike</c> is Npgsql-only, and plain <c>LIKE</c> means different things
/// on different engines — case-sensitive under PostgreSQL's default collation,
/// case-insensitive under SQL Server's. Lowering both sides gives the same answer
/// everywhere, at the cost of not using a plain B-tree index on the column. For a small
/// shop's catalogue that trade is fine; when a table grows past it, add a functional index
/// (<c>CREATE INDEX ... ON products (lower(name))</c>) or a case-insensitive collation, and
/// nothing here has to change.
/// </para>
/// </summary>
public static class SearchExtensions
{
    /// <summary>Normalises a raw search term, returning null when there is nothing to search for.</summary>
    public static string? Normalize(string? term) =>
        string.IsNullOrWhiteSpace(term) ? null : term.Trim().ToLowerInvariant();

    /// <summary>
    /// Applies a case-insensitive contains over one or more columns, OR-ed together.
    /// </summary>
    public static IQueryable<T> Search<T>(
        this IQueryable<T> query,
        string? term,
        params Expression<Func<T, string?>>[] columns)
    {
        var normalized = Normalize(term);

        if (normalized is null || columns.Length == 0)
        {
            return query;
        }

        var parameter = Expression.Parameter(typeof(T), "e");
        var toLower = typeof(string).GetMethod(nameof(string.ToLower), Type.EmptyTypes)!;
        var contains = typeof(string).GetMethod(nameof(string.Contains), [typeof(string)])!;
        var value = Expression.Constant(normalized, typeof(string));

        Expression? predicate = null;

        foreach (var column in columns)
        {
            var member = new ParameterReplacer(column.Parameters[0], parameter).Visit(column.Body)!;

            // Null columns must not blow up the whole query, so each term is guarded.
            var comparison = Expression.AndAlso(
                Expression.NotEqual(member, Expression.Constant(null, typeof(string))),
                Expression.Call(Expression.Call(member, toLower), contains, value));

            predicate = predicate is null ? comparison : Expression.OrElse(predicate, comparison);
        }

        return query.Where(Expression.Lambda<Func<T, bool>>(predicate!, parameter));
    }

    private sealed class ParameterReplacer(ParameterExpression from, ParameterExpression to) : ExpressionVisitor
    {
        protected override Expression VisitParameter(ParameterExpression node) =>
            node == from ? to : base.VisitParameter(node);
    }
}