using System.Net;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Xunit;

namespace Kipora.Tests;

/// <summary>A fake Kipora server: answers every request with what the test prepared, and remembers what came in.</summary>
sealed class FakeKipora(Func<HttpRequestMessage, HttpResponseMessage> answer) : HttpMessageHandler
{
    public List<(HttpRequestMessage Request, string? Body)> Calls { get; } = [];

    protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
    {
        var body = request.Content is null ? null : await request.Content.ReadAsStringAsync(cancellationToken);
        Calls.Add((request, body));
        return answer(request);
    }

    public static HttpResponseMessage Json(string json, HttpStatusCode status = HttpStatusCode.OK) =>
        new(status) { Content = new StringContent(json, Encoding.UTF8, "application/json") };
}

public class ClientTests
{
    const string Run = """{"id":"run_1","status":"completed","output":"Your order is shipped.","costUsd":0.001,"tokensIn":10,"tokensOut":5}""";

    static (KiporaClient Client, FakeKipora Server) Make(Func<HttpRequestMessage, HttpResponseMessage> answer)
    {
        var server = new FakeKipora(answer);
        return (new KiporaClient("http://kipora.test/", "kip_test_key", new HttpClient(server)), server);
    }

    [Fact]
    public async Task Run_sends_the_key_and_the_question_and_reads_the_answer()
    {
        var (kipora, server) = Make(_ => FakeKipora.Json(Run));

        var run = await kipora.RunAsync("support", "Where is my order 1234?", resourceId: "customer-42");

        Assert.Equal("completed", run.Status);
        Assert.Equal("Your order is shipped.", run.Text);
        var (request, body) = server.Calls.Single();
        Assert.Equal(HttpMethod.Post, request.Method);
        Assert.Equal("http://kipora.test/runs", request.RequestUri!.ToString());
        Assert.Equal("Bearer kip_test_key", request.Headers.Authorization!.ToString());
        var sent = JsonDocument.Parse(body!).RootElement;
        Assert.Equal("support", sent.GetProperty("agent").GetString());
        Assert.Equal("customer-42", sent.GetProperty("resourceId").GetString());
        Assert.False(sent.TryGetProperty("threadId", out _)); // nothing sent for what was not given
    }

    [Fact]
    public async Task A_refusal_becomes_an_exception_with_status_and_code()
    {
        var (kipora, _) = Make(_ => FakeKipora.Json("""{"error":"forbidden","message":"This key may not run that agent"}""", HttpStatusCode.Forbidden));

        var e = await Assert.ThrowsAsync<KiporaApiException>(() => kipora.RunAsync("billing", "hi"));

        Assert.Equal(403, e.Status);
        Assert.Equal("forbidden", e.Code);
        Assert.Equal("This key may not run that agent", e.Message);
    }

    [Fact]
    public async Task Streaming_gives_the_text_piece_by_piece_and_then_the_run()
    {
        var sse = "event: text\ndata: {\"delta\":\"Your order \",\"stepKey\":\"s1\"}\n\n" +
                  ": keep-alive\n\n" +
                  "event: text\ndata: {\"delta\":\"is shipped.\",\"stepKey\":\"s1\"}\n\n" +
                  $"event: done\ndata: {Run}\n\n";
        var (kipora, _) = Make(_ => new HttpResponseMessage(HttpStatusCode.OK) { Content = new StringContent(sse, Encoding.UTF8, "text/event-stream") });

        var text = new StringBuilder();
        var run = await kipora.RunStreamingAsync("support", "Where is my order?", onText: t => text.Append(t));

        Assert.Equal("Your order is shipped.", text.ToString());
        Assert.Equal("run_1", run.Id);
    }

    [Fact]
    public async Task Decide_records_who_decided_and_escapes_the_ids()
    {
        var (kipora, server) = Make(_ => FakeKipora.Json(Run));

        await kipora.DecideAsync("run 1", "step/2", approved: false, note: "Too much", onBehalfOf: "ana@example.com");

        var (request, body) = server.Calls.Single();
        Assert.Equal("http://kipora.test/runs/run%201/approvals/step%2F2", request.RequestUri!.AbsoluteUri);
        var sent = JsonDocument.Parse(body!).RootElement;
        Assert.False(sent.GetProperty("approved").GetBoolean());
        Assert.Equal("ana@example.com", sent.GetProperty("onBehalfOf").GetString());
    }

    [Fact]
    public async Task Erase_and_costs_call_the_right_addresses()
    {
        var (kipora, server) = Make(r => r.Method == HttpMethod.Delete
            ? FakeKipora.Json("""{"ref":"sub_x","keyDeleted":true,"auditRunId":"run_a"}""")
            : FakeKipora.Json("""[{"key":"2026-12-21","costUsd":0.5,"count":3,"tokensIn":100,"tokensOut":50}]"""));

        var erased = await kipora.EraseSubjectAsync("customer-42", tenantId: "acme");
        var costs = await kipora.CostsAsync("agent");

        Assert.True(erased.KeyDeleted);
        Assert.Equal("http://kipora.test/subjects/customer-42?tenantId=acme", server.Calls[0].Request.RequestUri!.ToString());
        Assert.Equal("http://kipora.test/costs?groupBy=agent", server.Calls[1].Request.RequestUri!.ToString());
        Assert.Equal(0.5m, costs.Single().CostUsd);
    }
}

public class WebhookTests
{
    const string Secret = "whsec_test_only";
    const string Body = """{"id":"evt_1","type":"request.created","createdAt":"2026-12-21T10:00:00Z","data":{"name":"Lisa"}}""";

    static string Sign(long t, string body, string secret = Secret)
    {
        using var hmac = new HMACSHA256(Encoding.UTF8.GetBytes(secret));
        return $"t={t},v1={Convert.ToHexString(hmac.ComputeHash(Encoding.UTF8.GetBytes($"{t}.{body}"))).ToLowerInvariant()}";
    }

    [Fact]
    public void A_correct_signature_is_accepted_and_read()
    {
        var now = DateTimeOffset.UtcNow.ToUnixTimeSeconds();
        var notice = KiporaWebhooks.Read(Secret, Body, Sign(now, Body));

        Assert.NotNull(notice);
        Assert.Equal("request.created", notice.Type);
        Assert.Equal("Lisa", notice.Data.GetProperty("name").GetString());
    }

    [Fact]
    public void A_changed_body_a_wrong_secret_or_an_old_notice_is_refused()
    {
        var now = DateTimeOffset.UtcNow.ToUnixTimeSeconds();

        Assert.False(KiporaWebhooks.Verify(Secret, Body.Replace("Lisa", "Mallory"), Sign(now, Body)));
        Assert.False(KiporaWebhooks.Verify(Secret, Body, Sign(now, Body, "another_secret")));
        Assert.False(KiporaWebhooks.Verify(Secret, Body, Sign(now - 3600, Body)));
        Assert.False(KiporaWebhooks.Verify(Secret, Body, null));
    }
}
