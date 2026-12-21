# Kipora Forge: the lear-api template

The boilerplate Kipora Forge starts every lear-api project from, when you do not give your own (`--base`).

An ASP.NET Core 10 multi-tenant API: sign-in with JWT and refresh rotation, users and roles, an audit log,
PostgreSQL Row-Level Security (each tenant only sees its own rows) and integration tests with Testcontainers.
It has no business entities of its own: Forge adds them from your design (forge.json), and renames
`Starter` to your project's name.

Do not edit this folder by hand: it is built by `pnpm forge:template <boilerplate>` in the Kipora repository.

MIT license: the projects you generate from it are yours.
