// Tests run against the packages' sources: each @bbmumford/<pkg> import resolves to packages/<pkg>/src/index.ts.
import { readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig } from 'vitest/config';

const root = import.meta.dirname;
const packages = readdirSync(resolve(root, 'packages'));

export default defineConfig({
  resolve: { alias: packages.map(p => ({ find: `@bbmumford/${p}`, replacement: resolve(root, `packages/${p}/src/index.ts`) })) },
  test: { include: ['packages/*/test/**/*.test.ts'], testTimeout: 20_000 }
});
