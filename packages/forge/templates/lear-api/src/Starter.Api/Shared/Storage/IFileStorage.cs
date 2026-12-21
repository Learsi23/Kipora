namespace Starter.Api.Shared.Storage;

public interface IFileStorage
{
    /// <summary>Stores the stream and returns the opaque key needed to read it back.</summary>
    Task<string> SaveAsync(Stream content, string fileName, string contentType, CancellationToken cancellationToken = default);

    Task<Stream?> OpenAsync(string storageKey, CancellationToken cancellationToken = default);

    Task DeleteAsync(string storageKey, CancellationToken cancellationToken = default);

    /// <summary>Public URL for the stored file, if the backend exposes one.</summary>
    string GetPublicUrl(string storageKey);
}