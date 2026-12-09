using Tiendaza.Api.Modules.Identity.Domain;
using Tiendaza.Api.Shared.MultiTenancy;
using Tiendaza.Api.Shared.Security;

using Microsoft.AspNetCore.Identity;
using Microsoft.EntityFrameworkCore;

namespace Tiendaza.Api.Shared.Persistence;

/// <summary>
/// Brings a fresh database to a usable state: one tenant, the standard roles, an
/// administrator and the default tax rates. Idempotent, so it is safe on every start.
/// </summary>
public sealed class DatabaseSeeder(
    AppDbContext dbContext,
    UserManager<ApplicationUser> userManager,
    RoleManager<ApplicationRole> roleManager,
    IConfiguration configuration,
    ITenantContext tenantContext,
    DemoDataSeeder demoData,
    ILogger<DatabaseSeeder> logger)
{
    public async Task SeedAsync(CancellationToken cancellationToken = default)
    {
        await SeedTenantAsync(cancellationToken);

        // From here on the rows belong to the shop: Row-Level Security needs to know which.
        tenantContext.SetTenant(TenantConstants.SystemTenantId);

        await SeedRolesAsync();
        await SeedAdminAsync();
        await SeedBotAsync(cancellationToken);

        if (configuration.GetValue<bool>("Seed:DemoData"))
        {
            var demoEmail = configuration["Seed:DemoCustomerEmail"] ?? "customer1@example.com";
            await demoData.SeedAsync(demoEmail, cancellationToken);
            await SeedDemoCustomerAsync(demoEmail, cancellationToken);
        }
    }

    /// <summary>The shop's own chatbot ("tienda"), so the website has one from the first start. Change it in Panel → Bots.</summary>
    private async Task SeedBotAsync(CancellationToken cancellationToken)
    {
        if (await dbContext.Bots.IgnoreQueryFilters().AnyAsync(b => b.TenantId == TenantConstants.SystemTenantId, cancellationToken))
        {
            return;
        }

        dbContext.Bots.Add(new Modules.Assistants.Domain.Bot
        {
            Slug = "tienda",
            Name = "Asistente de Tiendaza",
            Color = "#7c3aed",
            Greeting = "¡Hola! Soy el asistente de Tiendaza. Puedo buscar productos, mirar tu pedido (con el número y tu email) o contarte cómo funcionan los envíos y las devoluciones.",
            Instructions = "Habla de tú, con un tono cercano y breve. Si no sabes algo, dilo y ofrece pasar la conversación a una persona."
        });
        await dbContext.SaveChangesAsync(cancellationToken);
    }

    /// <summary>
    /// A customer account that owns the first seeded customer's orders, so "My orders" has
    /// a history to show. Only with Seed:DemoCustomerPassword set: no default passwords.
    /// </summary>
    private async Task SeedDemoCustomerAsync(string email, CancellationToken cancellationToken)
    {
        var password = configuration["Seed:DemoCustomerPassword"];
        if (string.IsNullOrWhiteSpace(password) || await userManager.FindByEmailAsync(email) is not null)
        {
            return;
        }

        var customer = new ApplicationUser
        {
            UserName = email, Email = email, FirstName = "Demo", LastName = "Customer", EmailConfirmed = true,
            PreferredLanguage = "sv-SE", TimeZone = "Europe/Stockholm", TenantId = TenantConstants.SystemTenantId
        };

        if ((await userManager.CreateAsync(customer, password)).Succeeded)
        {
            await userManager.AddToRoleAsync(customer, AppRoles.Customer);
            var normalized = email.ToLowerInvariant();
            await dbContext.Orders.Where(o => o.Email == normalized && o.CustomerId == null)
                .ExecuteUpdateAsync(s => s.SetProperty(o => o.CustomerId, customer.Id), cancellationToken);
            logger.LogInformation("Seeded demo customer {Email}.", email);
        }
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
