using System.Text;

using Tiendaza.Api.Modules.Identity.Domain;
using Tiendaza.Api.Modules.Identity.Services;
using Tiendaza.Api.Shared.Persistence;

using Microsoft.AspNetCore.Authentication.JwtBearer;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.AspNetCore.Identity;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;
using Microsoft.IdentityModel.Tokens;

namespace Tiendaza.Api.Shared.Extensions;

public static class IdentityExtensions
{
    public static IServiceCollection AddCustomIdentity(this IServiceCollection services, IConfiguration configuration)
    {
        services.AddOptions<JwtOptions>()
            .Bind(configuration.GetSection(JwtOptions.SectionName))
            .ValidateDataAnnotations()
            // Fails at startup rather than at the first login. A missing signing key
            // should stop a deployment, not surprise the first user who tries to sign in.
            .ValidateOnStart();

        services.AddIdentityCore<ApplicationUser>(options =>
            {
                options.User.RequireUniqueEmail = true;
                options.SignIn.RequireConfirmedEmail = true;

                // Length carries most of the strength; the composition rules are kept light
                // so that people choose passphrases instead of "Password1!".
                options.Password.RequiredLength = 10;
                options.Password.RequireDigit = true;
                options.Password.RequireLowercase = true;
                options.Password.RequireUppercase = true;
                options.Password.RequireNonAlphanumeric = false;

                // Per-account brute force protection. Works alongside the per-address rate
                // limit: this one follows the account no matter where the attempts come from.
                options.Lockout.MaxFailedAccessAttempts = 5;
                options.Lockout.DefaultLockoutTimeSpan = TimeSpan.FromMinutes(15);
                options.Lockout.AllowedForNewUsers = true;
            })
            .AddRoles<ApplicationRole>()
            .AddEntityFrameworkStores<AppDbContext>()
            .AddDefaultTokenProviders()
            .AddSignInManager();

        services.AddScoped<ITokenService, TokenService>();
        services.AddScoped<IAuthService, AuthService>();

        // Data Protection signs the email-confirmation and password-reset tokens. Without a
        // persistent key ring every restart, and every second instance, makes the links that
        // were already sent stop working. The keys go to a mounted volume, never into the
        // database: a database dump alone must not be enough to forge those links.
        var keysPath = configuration["DataProtection:KeysPath"];
        var dataProtection = services.AddDataProtection().SetApplicationName("Tiendaza");

        if (!string.IsNullOrWhiteSpace(keysPath))
        {
            dataProtection.PersistKeysToFileSystem(new DirectoryInfo(keysPath));
        }

        return services.AddJwtAuthentication(configuration);
    }

    private static IServiceCollection AddJwtAuthentication(this IServiceCollection services, IConfiguration configuration)
    {
        var jwt = configuration.GetSection(JwtOptions.SectionName).Get<JwtOptions>()
            ?? throw new InvalidOperationException("The Jwt configuration section is missing.");

        services
            .AddAuthentication(options =>
            {
                options.DefaultAuthenticateScheme = JwtBearerDefaults.AuthenticationScheme;
                options.DefaultChallengeScheme = JwtBearerDefaults.AuthenticationScheme;
            })
            .AddJwtBearer(options =>
            {
                options.TokenValidationParameters = new TokenValidationParameters
                {
                    ValidateIssuer = true,
                    ValidIssuer = jwt.Issuer,
                    ValidateAudience = true,
                    ValidAudience = jwt.Audience,
                    ValidateIssuerSigningKey = true,
                    IssuerSigningKey = new SymmetricSecurityKey(Encoding.UTF8.GetBytes(jwt.SigningKey)),
                    ValidateLifetime = true,

                    // The default allows five minutes of grace, which quietly extends every
                    // access token past its stated expiry.
                    ClockSkew = TimeSpan.Zero
                };

                options.Events = new JwtBearerEvents
                {
                    OnTokenValidated = ValidateSecurityStampAsync
                };
            });

        return services;
    }

    /// <summary>
    /// Rejects a token whose security stamp no longer matches the user's.
    /// <para>
    /// This is what makes "sign out everywhere" and "revoke on password change" work at
    /// all: a JWT is valid until it expires and cannot otherwise be recalled. It costs one
    /// indexed read per authenticated request, which is the price of revocation.
    /// </para>
    /// </summary>
    private static async Task ValidateSecurityStampAsync(TokenValidatedContext context)
    {
        var identityOptions = context.HttpContext.RequestServices
            .GetRequiredService<IOptions<IdentityOptions>>().Value;

        var stamp = context.Principal?.FindFirst(identityOptions.ClaimsIdentity.SecurityStampClaimType)?.Value;
        var userIdClaim = context.Principal?.FindFirst(System.Security.Claims.ClaimTypes.NameIdentifier)?.Value;

        if (string.IsNullOrEmpty(stamp) || !Guid.TryParse(userIdClaim, out var userId))
        {
            context.Fail("The token is missing the claims required to validate it.");
            return;
        }

        var dbContext = context.HttpContext.RequestServices.GetRequiredService<AppDbContext>();

        var current = await dbContext.Users
            .IgnoreQueryFilters()
            .Where(u => u.Id == userId && u.DeletedAt == null && u.IsActive)
            .Select(u => u.SecurityStamp)
            .FirstOrDefaultAsync(context.HttpContext.RequestAborted);

        if (current is null || !string.Equals(current, stamp, StringComparison.Ordinal))
        {
            context.Fail("The token has been revoked.");
        }
    }
}