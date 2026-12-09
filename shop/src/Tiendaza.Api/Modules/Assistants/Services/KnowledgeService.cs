using System.Globalization;
using System.Text;
using System.Text.RegularExpressions;

using Microsoft.EntityFrameworkCore;

using Npgsql;

using Tiendaza.Api.Modules.Assistants.Domain;
using Tiendaza.Api.Shared.Persistence;
using Tiendaza.Api.Shared.Results;

using UglyToad.PdfPig;
using UglyToad.PdfPig.DocumentLayoutAnalysis.TextExtractor;

namespace Tiendaza.Api.Modules.Assistants.Services;

public sealed record KnowledgeHit(Guid DocumentId, string Title, int Page, string Text, double Score);

/// <summary>
/// The bots' documents. A PDF is read once, cut into pieces of about a paragraph, and each piece is
/// searched with PostgreSQL full-text search. No embedding model is needed: it works the same with
/// any language model, and every answer can say exactly which document and page it came from.
/// </summary>
public sealed partial class KnowledgeService(AppDbContext db)
{
    public const long MaxBytes = 10 * 1024 * 1024;
    private const int MaxPages = 300;
    private const int ChunkSize = 900;
    private const int Overlap = 150;

    public async Task<Result<KnowledgeDocument>> AddPdfAsync(string title, string fileName, Stream pdf, long size, CancellationToken ct)
    {
        if (size is <= 0 or > MaxBytes)
        {
            return Error.Validation("knowledge.size", "The PDF must be at most 10 MB.");
        }

        using var buffer = new MemoryStream();
        await pdf.CopyToAsync(buffer, ct);
        var bytes = buffer.ToArray();

        // Trust the content, not the file name: a PDF starts with "%PDF-".
        if (bytes.Length < 5 || Encoding.ASCII.GetString(bytes, 0, 5) != "%PDF-")
        {
            return Error.Validation("knowledge.type", "That file is not a PDF.");
        }

        List<(int Page, string Text)> pages;
        try
        {
            pages = ReadPages(bytes);
        }
        catch (Exception)
        {
            return Error.Validation("knowledge.unreadable", "The PDF could not be read (is it password-protected?).");
        }

        var chunks = pages.SelectMany(p => Split(p.Text).Select(t => (p.Page, Text: t))).ToList();
        if (chunks.Count == 0)
        {
            return Error.Validation("knowledge.empty", "The PDF has no text (a scanned PDF is an image: it needs OCR first).");
        }

        var document = new KnowledgeDocument
        {
            Title = string.IsNullOrWhiteSpace(title) ? Path.GetFileNameWithoutExtension(fileName) : title.Trim(),
            FileName = Path.GetFileName(fileName),
            Pages = pages.Count,
            Chunks = chunks.Count,
            SizeBytes = bytes.Length
        };
        db.KnowledgeDocuments.Add(document);
        db.KnowledgeChunks.AddRange(chunks.Select(c => new KnowledgeChunk
        {
            DocumentId = document.Id,
            Page = c.Page,
            Text = c.Text,
            SearchText = Normalize(c.Text)
        }));
        await db.SaveChangesAsync(ct);
        return document;
    }

    /// <summary>The best pieces for a question. Words are OR-ed: the more of them a piece has, the higher it ranks.</summary>
    public async Task<IReadOnlyList<KnowledgeHit>> SearchAsync(string question, int top, CancellationToken ct)
    {
        var query = ToQuery(question);
        if (query is null)
        {
            return [];
        }

        // The query is a parameter, built only from letters and digits: nothing can be injected.
        // Row-level security keeps the search inside the current shop.
        const string sql = """
            SELECT c.document_id AS document_id, d.title AS title, c.page AS page, c.text AS text,
                   ts_rank(c.search, q)::float8 AS score
            FROM knowledge_chunks c
            JOIN knowledge_documents d ON d.id = c.document_id AND d.deleted_at IS NULL,
                 to_tsquery('simple', @query) q
            WHERE c.search @@ q
            ORDER BY score DESC
            LIMIT @top
            """;
        return await db.Database
            .SqlQueryRaw<KnowledgeHit>(sql, new NpgsqlParameter("query", query), new NpgsqlParameter("top", Math.Clamp(top, 1, 8)))
            .ToListAsync(ct);
    }

    private static List<(int Page, string Text)> ReadPages(byte[] bytes)
    {
        using var pdf = PdfDocument.Open(bytes);
        var pages = new List<(int, string)>();
        foreach (var page in pdf.GetPages().Take(MaxPages))
        {
            var text = ContentOrderTextExtractor.GetText(page);
            text = Spaces().Replace(text, " ").Trim();
            if (text.Length > 0)
            {
                pages.Add((page.Number, text));
            }
        }

        return pages;
    }

    /// <summary>Pieces of about 900 characters, cut at a space, repeating the last 150 so an idea cut in two is not lost.</summary>
    public static IEnumerable<string> Split(string text)
    {
        var start = 0;
        while (start < text.Length)
        {
            var end = Math.Min(start + ChunkSize, text.Length);
            if (end < text.Length)
            {
                var space = text.LastIndexOf(' ', end, end - start);
                if (space > start + ChunkSize / 2)
                {
                    end = space;
                }
            }

            yield return text[start..end].Trim();
            if (end >= text.Length)
            {
                yield break;
            }

            start = Math.Max(end - Overlap, start + 1);
            var next = text.IndexOf(' ', start);
            if (next > 0 && next < end)
            {
                start = next + 1;
            }
        }
    }

    /// <summary>Lowercase, without accents: "Devolución" and "devolucion" are the same word.</summary>
    public static string Normalize(string text)
    {
        var decomposed = text.ToLowerInvariant().Normalize(NormalizationForm.FormD);
        var sb = new StringBuilder(decomposed.Length);
        foreach (var ch in decomposed)
        {
            if (CharUnicodeInfo.GetUnicodeCategory(ch) != UnicodeCategory.NonSpacingMark)
            {
                sb.Append(ch);
            }
        }

        return sb.ToString().Normalize(NormalizationForm.FormC);
    }

    /// <summary>"¿Cuánto tarda el envío?" becomes "cuanto:* | tarda:* | envio:*". Null if nothing is left.</summary>
    public static string? ToQuery(string question)
    {
        var words = Words().Matches(Normalize(question))
            .Select(m => m.Value)
            .Where(w => w.Length >= 3 && !StopWords.Contains(w))
            .Distinct()
            .Take(12)
            .ToList();
        return words.Count == 0 ? null : string.Join(" | ", words.Select(w => w + ":*"));
    }

    // Very common words in Spanish, English and Swedish: they would match everything.
    private static readonly HashSet<string> StopWords =
    [
        "que", "los", "las", "del", "con", "por", "para", "una", "uno", "como", "mas", "pero", "sus", "este", "esta", "eso", "esa",
        "hay", "puedo", "tengo", "quiero", "cual", "cuales", "donde", "cuando", "sobre", "the", "and", "for", "you", "can", "what",
        "how", "does", "with", "och", "att", "det", "som", "har", "jag", "kan", "vad", "hur", "med", "for", "till", "fran"
    ];

    [GeneratedRegex(@"\s+")]
    private static partial Regex Spaces();

    [GeneratedRegex(@"[a-z0-9]+")]
    private static partial Regex Words();
}
