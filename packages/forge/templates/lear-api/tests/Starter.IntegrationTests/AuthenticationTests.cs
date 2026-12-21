using System.Net;
using System.Net.Http.Json;

using Starter.Api.Modules.Identity.Contracts;

using Shouldly;

namespace Starter.IntegrationTests;

[Collection(nameof(IntegrationTestCollection))]
public sealed class AuthenticationTests(IntegrationTestFactory factory)
{
    private const string AdminEmail = "admin@tests.local";
    private const string AdminPassword = "AdminPassword1";

    [Fact]
    public async Task Protected_endpoint_rejects_an_anonymous_caller()
    {
        var client = factory.CreateClient();

        var response = await client.GetAsync(new Uri("/api/auth/me", UriKind.Relative));

        response.StatusCode.ShouldBe(HttpStatusCode.Unauthorized);
    }

    [Fact]
    public async Task Login_returns_an_access_token_and_a_refresh_cookie()
    {
        var client = factory.CreateClient();

        var response = await client.PostAsJsonAsync(
            new Uri("/api/auth/login", UriKind.Relative),
            new LoginRequest(AdminEmail, AdminPassword));

        response.StatusCode.ShouldBe(HttpStatusCode.OK);

        var body = await response.Content.ReadFromJsonAsync<AuthResponse>();
        body.ShouldNotBeNull();
        body.AccessToken.ShouldNotBeNullOrWhiteSpace();
        body.User.Email.ShouldBe(AdminEmail);

        var cookie = response.Headers.GetValues("Set-Cookie").Single();

        // The three flags that make the long-lived credential survivable: unreadable from
        // script, never sent in the clear, never attached to a cross-site request.
        cookie.ShouldContain("httponly", Case.Insensitive);
        cookie.ShouldContain("secure", Case.Insensitive);
        cookie.ShouldContain("samesite=strict", Case.Insensitive);
    }

    [Fact]
    public async Task Login_reports_the_same_error_for_a_wrong_password_and_an_unknown_account()
    {
        var client = factory.CreateClient();

        var wrongPassword = await client.PostAsJsonAsync(
            new Uri("/api/auth/login", UriKind.Relative),
            new LoginRequest(AdminEmail, "DefinitelyWrong1"));

        var unknownAccount = await client.PostAsJsonAsync(
            new Uri("/api/auth/login", UriKind.Relative),
            new LoginRequest("nobody@tests.local", "DefinitelyWrong1"));

        // Different answers here would turn login into an account-enumeration oracle.
        // traceId is stripped because it is unique per request by design.
        wrongPassword.StatusCode.ShouldBe(unknownAccount.StatusCode);

        WithoutTraceId(await wrongPassword.Content.ReadAsStringAsync())
            .ShouldBe(WithoutTraceId(await unknownAccount.Content.ReadAsStringAsync()));
    }

    private static string WithoutTraceId(string problemDetails)
    {
        var index = problemDetails.IndexOf("\"traceId\"", StringComparison.Ordinal);

        return index < 0 ? problemDetails : problemDetails[..index];
    }

    [Fact]
    public async Task An_access_token_unlocks_the_profile_endpoint()
    {
        var client = factory.CreateClient();

        var login = await client.PostAsJsonAsync(
            new Uri("/api/auth/login", UriKind.Relative),
            new LoginRequest(AdminEmail, AdminPassword));

        var tokens = await login.Content.ReadFromJsonAsync<AuthResponse>();

        client.DefaultRequestHeaders.Authorization =
            new System.Net.Http.Headers.AuthenticationHeaderValue("Bearer", tokens!.AccessToken);

        var profile = await client.GetFromJsonAsync<UserResponse>(new Uri("/api/auth/me", UriKind.Relative));

        profile.ShouldNotBeNull();
        profile.FirstName.ShouldNotBeNullOrWhiteSpace();
        profile.LastName.ShouldNotBeNullOrWhiteSpace();
        profile.FullName.ShouldBe($"{profile.FirstName} {profile.LastName}");
    }
}