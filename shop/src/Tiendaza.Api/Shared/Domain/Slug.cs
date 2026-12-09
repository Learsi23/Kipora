using System.Globalization;
using System.Text;
using System.Text.RegularExpressions;

namespace Tiendaza.Api.Shared.Domain;

public static partial class Slug
{
    /// <summary>
    /// Builds a URL-safe slug. Accents are stripped rather than dropped, so "Camión"
    /// becomes "camion" and not "camn", which matters for Spanish and Swedish names.
    /// </summary>
    public static string From(string value)
    {
        var normalized = value.Trim().ToLowerInvariant().Normalize(NormalizationForm.FormD);

        var builder = new StringBuilder(normalized.Length);

        foreach (var character in normalized)
        {
            if (CharUnicodeInfo.GetUnicodeCategory(character) != UnicodeCategory.NonSpacingMark)
            {
                builder.Append(character);
            }
        }

        var stripped = NonSlugCharacters().Replace(builder.ToString().Normalize(NormalizationForm.FormC), "-");

        return CollapsedDashes().Replace(stripped, "-").Trim('-');
    }

    [GeneratedRegex(@"[^a-z0-9]+")]
    private static partial Regex NonSlugCharacters();

    [GeneratedRegex(@"-{2,}")]
    private static partial Regex CollapsedDashes();
}