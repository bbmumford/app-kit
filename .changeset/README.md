# Changesets

Every change to a package comes with a changeset: `npm run changeset`, pick the packages, the bump (patch / minor /
major) and a one-line summary written for the people who use the package. Packages version independently; while a
package is 0.x a breaking change is a minor bump.

`changeset version` turns the pending changesets into version bumps and CHANGELOG entries. Nothing is published from
this repository until its owner says so; until then apps consume the packages as vendored copies
(`scripts/sync-vendor.mjs`).
