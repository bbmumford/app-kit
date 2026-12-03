# @bbmumford/teams-app

A Teams app from a typed definition:

- **Manifest:** one schema version.
- **Lint for the traps already hit:**
  - a custom engine agent next to a bot (1:1 chats stopped delivering);
  - a declarative agent beside a bot (read-only chat);
  - resource-specific consent (updates stall);
  - no personal tab (no left-rail pin);
  - wide valid domains.
- **Icons:** sizes checked.
- **Version:** a content hash, kept above the catalog's.
- **Zip:** a stored zip with no dependency.
- **Publishing:** decided by reading the catalog back, so a Graph error with the version stored is `updated_despite_error`. Dry run unless told otherwise; the catalog is a port, so the app brings its own Graph calls.

MIT licensed. Not published: apps consume it as a vendored copy until the repository owner decides otherwise.
