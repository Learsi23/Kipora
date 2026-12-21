# Kipora.Client

A client for the [Kipora](https://github.com/Learsi23/Kipora) HTTP API, for .NET 8 and later. No dependencies.

Kipora runs AI agents and records every step they take in a tamper-evident ledger. Kipora itself is a server (`npx kipora`, or Docker). This package lets your .NET application talk to it: run an agent, show its answer as it is written, approve or deny what it wants to do, read the costs, erase a person's data, and check that a webhook really comes from Kipora.

```sh
dotnet add package Kipora.Client
```

## Run an agent

```csharp
using Kipora;

// The key comes from your Kipora server: npx kipora key server --name my-app
var kipora = new KiporaClient("http://127.0.0.1:4400", Environment.GetEnvironmentVariable("KIPORA_API_KEY")!);

var run = await kipora.RunAsync("support", "Where is my order 1234?", resourceId: "customer-42");
Console.WriteLine($"{run.Status}: {run.Text}");
```

`resourceId` says who the conversation is about: Kipora keeps that person's memory apart and can erase it later. `threadId` continues an earlier conversation.

## The answer as it is written

```csharp
var final = await kipora.RunStreamingAsync("support", "Hi!", onText: text => Console.Write(text));
```

Or every event, with `await foreach (var message in kipora.StreamAsync("support", "Hi!"))`.

## Approvals

A tool that needs approval (a refund, an email) pauses the run with status `paused`. A person decides:

```csharp
foreach (var approval in await kipora.ApprovalsAsync())
{
    Console.WriteLine($"{approval.Agent} wants {approval.Tool}: {approval.Args}");
    await kipora.DecideAsync(approval.RunId, approval.StepKey, approved: true, onBehalfOf: "ana@example.com");
}
```

## Costs and GDPR

```csharp
var perDay = await kipora.CostsAsync(groupBy: "day");
var erased = await kipora.EraseSubjectAsync("customer-42"); // needs a key with the scope subjects:erase; cannot be undone
```

## Webhooks

When an agent collects something (a booking request, a lead) Kipora can call your application. Check the signature before you trust it:

```csharp
app.MapPost("/kipora/webhook", async (HttpRequest request) =>
{
    var body = await new StreamReader(request.Body).ReadToEndAsync(); // the raw text, as it came
    var notice = KiporaWebhooks.Read(secret, body, request.Headers["Kipora-Signature"]);
    if (notice is null) return Results.Unauthorized();
    // notice.Type: "request.created", "handoff.created", "agent.published" or "ping"
    return Results.Ok();
});
```

## With dependency injection

```csharp
builder.Services.AddHttpClient("kipora");
builder.Services.AddSingleton(sp => new KiporaClient(
    builder.Configuration["Kipora:Url"]!,
    builder.Configuration["Kipora:ApiKey"]!,
    sp.GetRequiredService<IHttpClientFactory>().CreateClient("kipora")));
```

## Errors

A refused call throws `KiporaApiException` with `Status` (401, 403, 404, 429...) and `Code` (`"forbidden"`, `"not_found"`, `"quota_exceeded"`, `"rate_limited"`...).

## Keep the key safe

A server key can run your agents and spend your money: keep it in user secrets, an environment variable or a vault, never in the code and never in a web page. For a chat on a web page, use Kipora's widget and a widget key instead.

## License

MIT
