# @bbmumford/teams-app

Builds a Teams app package from a typed definition (one manifest schema version), lints for known traps, zips it, publishes to the organisation catalog and decides the outcome by reading the catalog back (a Graph error with the version stored is `updated_despite_error`), upgrades existing installs with pacing and Retry-After, and emits the availability / pinning steps that are not a Graph surface. Every tenant-affecting step is dry-run unless asked.

Seeded from: Yard `publish-teams-app.mjs`, `teams-manifest.mjs`, `build-teams-app.mjs`; OpsDeck `manifest.ts`, `pack.ts`. Status: contracts only (types, ports and factory signatures); the implementation is extracted with its tests.

MIT licensed. Not published: apps consume it as a vendored copy until the repository owner decides otherwise.
