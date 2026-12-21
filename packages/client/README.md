# @kipora/client

A small client for the [Kipora](https://github.com/Learsi23/Kipora) HTTP API, with no dependencies. It runs in Node, browsers, Deno and Bun.

```sh
npm install @kipora/client
```

## Example

```ts
import { KiporaClient } from "@kipora/client";

const kipora = new KiporaClient({
  baseUrl: "https://agents.example.com",
  apiKey: process.env.KIPORA_API_KEY!, // keep server keys on your server, never in a web page
});

const run = await kipora.run("support", "Where is my order 1234?");
console.log(run.status, run.output);

// Or see the answer as it is written:
for await (const message of kipora.stream("support", "And order 5678?")) {
  console.log(message);
}
```

## What is in it

- `KiporaClient`: runs, streaming, approvals, costs.
- `KiporaWidgetChat`: the chat of a public widget key, for your own chat interface.
- `verifyWebhook()` and `readWebhook()`: check the signature of Kipora's webhooks.

## License

MIT
