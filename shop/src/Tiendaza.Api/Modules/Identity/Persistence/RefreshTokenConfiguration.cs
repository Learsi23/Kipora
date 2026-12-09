using Tiendaza.Api.Modules.Identity.Domain;

using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;

namespace Tiendaza.Api.Modules.Identity.Persistence;

public sealed class RefreshTokenConfiguration : IEntityTypeConfiguration<RefreshToken>
{
    public void Configure(EntityTypeBuilder<RefreshToken> builder)
    {
        // Every refresh is a lookup by hash, so this index is on the hot path. Unique
        // because two rows sharing a hash would make rotation ambiguous.
        builder.HasIndex(t => t.TokenHash).IsUnique();

        // Replay detection revokes a whole chain at once.
        builder.HasIndex(t => t.ChainId);

        builder.HasIndex(t => new { t.UserId, t.RevokedAt });

        builder.HasOne(t => t.User)
            .WithMany(u => u.RefreshTokens)
            .HasForeignKey(t => t.UserId)
            .OnDelete(DeleteBehavior.Cascade);
    }
}