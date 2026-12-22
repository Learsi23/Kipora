# Contributing to Kipora

Thank you for wanting to help. Bug reports, ideas, documentation fixes and code are all welcome.

Nobody gets write access to this repository. Every change comes in as a pull request from your own fork, the CI runs the tests on it, and the maintainer reviews it before it is merged.

## Before you start

- **Found a bug?** Open an issue with the "Bug report" form. A small example that shows the problem helps the most.
- **Have an idea?** Open an issue with the "Feature request" form before you write the code, so we can agree on the approach first. A large pull request that nobody asked for may be closed.
- **Found a security problem?** Do not open an issue. Follow [SECURITY.md](SECURITY.md).

## Set up

You need [Node.js](https://nodejs.org) 22.5 or later, [pnpm](https://pnpm.io) (the version is in `package.json`, `corepack enable` picks it up) and Docker for the PostgreSQL tests. For the .NET client you also need the .NET 8 SDK or later.

```sh
git clone https://github.com/<you>/Kipora.git
cd Kipora
pnpm install
pnpm db:up        # PostgreSQL in Docker (optional: without it the Postgres tests are skipped)
pnpm db:migrate
```

## Check your change

These are the same steps the CI runs. Run them before you open the pull request:

```sh
pnpm typecheck
pnpm build
pnpm test
```

If you changed the .NET client:

```sh
dotnet test clients/csharp/Kipora.Client.slnx
```

The tests do not need a model or an API key: they use fake models. `pnpm test:live` runs the few tests that call a real model; it is not required.

## How we write code

- **English** in code, comments, commit messages, UI text and docs.
- **TypeScript** with strict types. No new `any` unless there is no other way, with a comment that says why.
- **Tests** for every bug fix and every new feature, next to the code (`packages/<name>/test/`).
- **Safe by default.** Kipora is about agents you can trust. A change must not weaken approvals, the ledger's hash chain, the taint of untrusted data or the redaction of secrets. If your change touches one of them, say so in the pull request.
- **No new dependencies** without a good reason. The packages are meant to stay small.
- **No secrets** in code, tests or examples: no real API keys, no real personal data.

## Pull requests

- One topic per pull request. Small is better.
- Describe what changes and why, and how you tested it.
- Commit messages: one short line in the imperative that says what changes ("Add retries to the Gemini provider"), with more detail below it if needed.
- The CI must be green before a pull request is reviewed.

## License

Kipora is under the [MIT license](LICENSE). By sending a pull request you agree that your contribution is published under the same license.
