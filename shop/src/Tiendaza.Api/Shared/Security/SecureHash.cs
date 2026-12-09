using System.Security.Cryptography;
using System.Text;

namespace Tiendaza.Api.Shared.Security;

/// <summary>
/// Hashing for high-entropy secrets we generate ourselves (refresh tokens, API keys).
/// <para>
/// Plain SHA-256 is correct here and a password hash (Argon2/PBKDF2) is not: these
/// secrets are 256 bits of CSPRNG output, so there is no dictionary to attack and the
/// work factor would only slow down every legitimate request. User passwords go
/// through ASP.NET Core Identity's hasher instead.
/// </para>
/// </summary>
public static class SecureHash
{
    /// <summary>Generates a URL-safe secret with 256 bits of entropy.</summary>
    public static string GenerateToken(int bytes = 32) =>
        Base64UrlEncode(RandomNumberGenerator.GetBytes(bytes));

    public static string Hash(string value) =>
        Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(value)));

    /// <summary>
    /// Constant-time comparison. A plain string equality leaks, through timing, how many
    /// leading characters of a guess were right, which turns brute force into a
    /// character-by-character search.
    /// </summary>
    public static bool Verify(string value, string expectedHash)
    {
        var actual = Encoding.UTF8.GetBytes(Hash(value));
        var expected = Encoding.UTF8.GetBytes(expectedHash);

        return CryptographicOperations.FixedTimeEquals(actual, expected);
    }

    private static string Base64UrlEncode(byte[] bytes) =>
        Convert.ToBase64String(bytes).TrimEnd('=').Replace('+', '-').Replace('/', '_');
}