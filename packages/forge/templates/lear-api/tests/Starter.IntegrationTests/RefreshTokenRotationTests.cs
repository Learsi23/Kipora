using Starter.Api.Modules.Identity.Domain;
using Starter.Api.Modules.Identity.Services;
using Starter.Api.Shared.Persistence;

using Microsoft.AspNetCore.Identity;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

using Shouldly;

namespace Starter.IntegrationTests;

/// <summary>
/// Rotation with replay detection is the part of refresh-token handling that is usually
/// skipped, and the part that decides what a stolen token is worth.
/// </summary>
[Collection(nameof(IntegrationTestCollection))]
public sealed class RefreshTokenRotationTests(IntegrationTestFactory factory)
{
    [Fact]
    public async Task Refreshing_rotates_the_token_and_retires_the_old_one()
    {
        var first = await LoginAsync();

        var second = await factory.WithScopeAsync(provider =>
            provider.GetRequiredService<IAuthService>().RefreshAsync(first));

        second.IsSuccess.ShouldBeTrue();
        second.Value.RefreshToken.ShouldNotBe(first);

        // The token just used must not work a second time.
        var replay = await factory.WithScopeAsync(provider =>
            provider.GetRequiredService<IAuthService>().RefreshAsync(first));

        replay.IsFailure.ShouldBeTrue();
    }

    [Fact]
    public async Task Replaying_a_used_token_revokes_the_whole_chain()
    {
        var first = await LoginAsync();

        var second = await factory.WithScopeAsync(provider =>
            provider.GetRequiredService<IAuthService>().RefreshAsync(first));

        var live = second.Value.RefreshToken;

        // An attacker replays the token the real client already rotated away from.
        await factory.WithScopeAsync(provider =>
            provider.GetRequiredService<IAuthService>().RefreshAsync(first));

        // The real client's still-valid token has to die too: we cannot tell which of the
        // two parties is the thief, so the session ends for both.
        var afterReplay = await factory.WithScopeAsync(provider =>
            provider.GetRequiredService<IAuthService>().RefreshAsync(live));

        afterReplay.IsFailure.ShouldBeTrue();
    }

    [Fact]
    public async Task Refresh_tokens_are_never_stored_in_plaintext()
    {
        var token = await LoginAsync();

        var stored = await factory.WithScopeAsync(provider =>
            provider.GetRequiredService<AppDbContext>()
                .RefreshTokens
                .IgnoreQueryFilters()
                .Select(t => t.TokenHash)
                .ToListAsync());

        stored.ShouldNotContain(token);
        stored.ShouldAllBe(hash => hash.Length == 64);
    }

    [Fact]
    public async Task Changing_the_password_revokes_every_outstanding_token()
    {
        var token = await LoginAsync();

        await factory.WithScopeAsync(async provider =>
        {
            var users = provider.GetRequiredService<UserManager<ApplicationUser>>();
            var user = await users.FindByEmailAsync("admin@tests.local");

            return await users.ChangePasswordAsync(user!, "AdminPassword1", "AdminPassword2");
        });

        var afterChange = await factory.WithScopeAsync(provider =>
            provider.GetRequiredService<IAuthService>().RefreshAsync(token));

        // Restore the seeded password so the rest of the suite is unaffected.
        await factory.WithScopeAsync(async provider =>
        {
            var users = provider.GetRequiredService<UserManager<ApplicationUser>>();
            var user = await users.FindByEmailAsync("admin@tests.local");

            return await users.ChangePasswordAsync(user!, "AdminPassword2", "AdminPassword1");
        });

        afterChange.IsFailure.ShouldBeTrue();
    }

    private Task<string> LoginAsync() =>
        factory.WithScopeAsync(async provider =>
        {
            var result = await provider.GetRequiredService<IAuthService>()
                .LoginAsync(new Api.Modules.Identity.Contracts.LoginRequest("admin@tests.local", "AdminPassword1"));

            result.IsSuccess.ShouldBeTrue();

            return result.Value.RefreshToken;
        });
}