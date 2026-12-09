using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;

using Tiendaza.Api.Modules.Assistants.Domain;
using Tiendaza.Api.Shared.Persistence;

namespace Tiendaza.Api.Modules.Assistants.Persistence;

public sealed class BotConfiguration : IEntityTypeConfiguration<Bot>
{
    public void Configure(EntityTypeBuilder<Bot> builder)
    {
        builder.ToTable("bots");
        builder.HasIndex(b => new { b.TenantId, b.Slug }).IsUnique().HasFilter(IndexFilters.NotDeleted);
        builder.Property(b => b.Shape).HasConversion<string>().HasMaxLength(10);
        builder.ToTable(t => t.HasCheckConstraint("ck_bots_color", "color ~ '^#[0-9a-fA-F]{6}$'"));
        builder.ToTable(t => t.HasCheckConstraint("ck_bots_logo_size", "logo IS NULL OR octet_length(logo) <= 204800"));
    }
}

public sealed class KnowledgeDocumentConfiguration : IEntityTypeConfiguration<KnowledgeDocument>
{
    public void Configure(EntityTypeBuilder<KnowledgeDocument> builder) => builder.ToTable("knowledge_documents");
}

public sealed class KnowledgeChunkConfiguration : IEntityTypeConfiguration<KnowledgeChunk>
{
    public void Configure(EntityTypeBuilder<KnowledgeChunk> builder)
    {
        builder.ToTable("knowledge_chunks");

        // The search vector is computed by PostgreSQL ("simple": no stemming, so it works the same
        // in Spanish, Swedish or English), and a GIN index finds the words without reading every row.
        builder.HasGeneratedTsVectorColumn(c => c.Search, "simple", c => new { c.SearchText })
            .HasIndex(c => c.Search).HasMethod("GIN");

        builder.HasIndex(c => new { c.TenantId, c.DocumentId });
        builder.HasOne<KnowledgeDocument>().WithMany().HasForeignKey(c => c.DocumentId).OnDelete(DeleteBehavior.Cascade);
    }
}

public sealed class AiTaskConfiguration : IEntityTypeConfiguration<AiTask>
{
    public void Configure(EntityTypeBuilder<AiTask> builder)
    {
        builder.ToTable("ai_tasks");
        builder.Property(t => t.Kind).HasConversion<string>().HasMaxLength(20);
        builder.Property(t => t.Status).HasConversion<string>().HasMaxLength(10);

        // The inbox lists the open ones, newest first.
        builder.HasIndex(t => new { t.TenantId, t.Status, t.CreatedAt });

        // An agent that retries does not create the task twice.
        builder.HasIndex(t => new { t.TenantId, t.DedupKey }).IsUnique().HasFilter("dedup_key IS NOT NULL AND deleted_at IS NULL");
    }
}
