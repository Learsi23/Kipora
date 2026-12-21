using Starter.Api.Modules.Identity.Domain;
using Starter.Api.Shared.MultiTenancy;
using Starter.Api.Shared.Security;

using Microsoft.AspNetCore.Identity;
using Microsoft.EntityFrameworkCore;

namespace Starter.Api.Shared.Persistence;

/// <summary>
/// Brings a fresh database to a usable state: one tenant, the standard roles, an
/// administrator and the default tax rates. Idempotent, so it is safe on every start.
/// </summary>
public sealed class DatabaseSeeder(
    AppDbContext dbContext,
    UserManager<ApplicationUser> userManager,
    RoleManager<ApplicationRole> roleManager,
    IConfiguration configuration,
    ILogger<DatabaseSeeder> logger)
{
    public async Task SeedAsync(CancellationToken cancellationToken = default)
    {
        await SeedTenantAsync(cancellationToken);
        await SeedRolesAsync();
        await SeedAdminAsync();
    }

    /// <summary>
    /// The default tenant deliberately reuses the system tenant id, so a single-shop
    /// deployment needs no tenant header anywhere while the multi-tenant machinery stays
    /// switched on underneath.
    /// </summary>
    private async Task SeedTenantAsync(CancellationToken cancellationToken)
    {
        if (await dbContext.Tenants.AnyAsync(t => t.Id == TenantConstants.SystemTenantId, cancellationToken))
        {
            return;
        }

        dbContext.Tenants.Add(new Tenant
        {
            Id = TenantConstants.SystemTenantId,
            Slug = "default",
            Name = configuration["Seed:TenantName"] ?? "Default shop"
        });

        dbContext.Set<TenantSettings>().Add(new TenantSettings
        {
            TenantId = TenantConstants.SystemTenantId
        });

        await dbContext.SaveChangesAsync(cancellationToken);

        logger.LogInformation("Seeded the default tenant.");
    }

    private async Task SeedRolesAsync()
    {
        foreach (var role in AppRoles.All)
        {
            if (await roleManager.RoleExistsAsync(role))
            {
                continue;
            }

            await roleManager.CreateAsync(new ApplicationRole
            {
                Name = role,
                TenantId = TenantConstants.SystemTenantId
            });
        }
    }

    private async Task SeedAdminAsync()
    {
        var email = configuration["Seed:AdminEmail"];
        var password = configuration["Seed:AdminPassword"];

        if (string.IsNullOrWhiteSpace(email) || string.IsNullOrWhiteSpace(password))
        {
            // No fallback credentials on purpose. A boilerplate that ships a known default
            // administrator password ends up deployed with that password still in place.
            logger.LogWarning(
                "Skipping admin seeding: set Seed:AdminEmail and Seed:AdminPassword (user-secrets or environment).");
            return;
        }

        if (await userManager.FindByEmailAsync(email) is not null)
        {
            return;
        }

        var admin = new ApplicationUser
        {
            UserName = email,
            Email = email,
            FirstName = configuration["Seed:AdminFirstName"] ?? "System",
            LastName = configuration["Seed:AdminLastName"] ?? "Administrator",
            EmailConfirmed = true,
            TenantId = TenantConstants.SystemTenantId
        };

        var created = await userManager.CreateAsync(admin, password);

        if (!created.Succeeded)
        {
            logger.LogError(
                "Failed to seed the administrator: {Errors}",
                string.Join("; ", created.Errors.Select(e => e.Description)));
            return;
        }

        await userManager.AddToRoleAsync(admin, AppRoles.Admin);

        logger.LogInformation("Seeded administrator {Email}.", email);
    }
}
