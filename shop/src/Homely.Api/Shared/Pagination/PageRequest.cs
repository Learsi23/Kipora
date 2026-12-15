namespace Tiendaza.Api.Shared.Pagination;

/// <summary>
/// Paging input with the page size clamped server-side. Trusting the client's page size
/// is how one request asks for a million rows and takes the database with it.
/// </summary>
public sealed record PageRequest
{
    public const int MaxPageSize = 100;
    public const int DefaultPageSize = 20;

    public PageRequest(int? page = null, int? pageSize = null, string? sort = null, string? search = null)
    {
        Page = page is null or < 1 ? 1 : page.Value;
        PageSize = pageSize is null or < 1 ? DefaultPageSize : Math.Min(pageSize.Value, MaxPageSize);
        Sort = sort;
        Search = search;
    }

    public int Page { get; }

    public int PageSize { get; }

    /// <summary>Field name, optionally prefixed with '-' for descending, e.g. "-createdAt".</summary>
    public string? Sort { get; }

    public string? Search { get; }

    public int Skip => (Page - 1) * PageSize;
}