namespace Starter.Api.Shared.Storage;

/// <summary>
/// Development storage backed by the local disk. Swap the registration for an S3 or
/// Blob implementation in production; nothing outside this class needs to change.
/// </summary>
public sealed class LocalFileStorage(IWebHostEnvironment environment, IConfiguration configuration) : IFileStorage
{
    private static readonly string[] AllowedContentTypes =
        ["image/jpeg", "image/png", "image/webp", "image/avif", "image/gif", "application/pdf"];

    private string RootPath => Path.Combine(environment.ContentRootPath, "wwwroot", "uploads");

    public async Task<string> SaveAsync(
        Stream content,
        string fileName,
        string contentType,
        CancellationToken cancellationToken = default)
    {
        if (!AllowedContentTypes.Contains(contentType, StringComparer.OrdinalIgnoreCase))
        {
            throw new InvalidOperationException($"Content type '{contentType}' is not allowed.");
        }

        // The stored name is generated, never taken from the upload: a caller-supplied
        // name can contain path separators, traversal sequences or a second extension,
        // and any of the three turns an upload into a write wherever the attacker likes.
        var extension = Path.GetExtension(fileName);
        var key = $"{DateTime.UtcNow:yyyy/MM}/{Guid.CreateVersion7()}{extension}";
        var target = Path.Combine(RootPath, key.Replace('/', Path.DirectorySeparatorChar));

        Directory.CreateDirectory(Path.GetDirectoryName(target)!);

        await using var file = File.Create(target);
        await content.CopyToAsync(file, cancellationToken);

        return key;
    }

    public Task<Stream?> OpenAsync(string storageKey, CancellationToken cancellationToken = default)
    {
        var path = Resolve(storageKey);

        return Task.FromResult<Stream?>(File.Exists(path) ? File.OpenRead(path) : null);
    }

    public Task DeleteAsync(string storageKey, CancellationToken cancellationToken = default)
    {
        var path = Resolve(storageKey);

        if (File.Exists(path))
        {
            File.Delete(path);
        }

        return Task.CompletedTask;
    }

    public string GetPublicUrl(string storageKey) =>
        $"{configuration["Storage:PublicBaseUrl"]?.TrimEnd('/') ?? string.Empty}/uploads/{storageKey}";

    /// <summary>
    /// Resolves a key inside the upload root and refuses anything that escapes it, so a
    /// key like "../../appsettings.json" cannot be read back through this class.
    /// </summary>
    private string Resolve(string storageKey)
    {
        var root = Path.GetFullPath(RootPath);
        var path = Path.GetFullPath(Path.Combine(root, storageKey.Replace('/', Path.DirectorySeparatorChar)));

        if (!path.StartsWith(root, StringComparison.Ordinal))
        {
            throw new InvalidOperationException("The storage key resolves outside the upload root.");
        }

        return path;
    }
}