// Secrets by name from Azure Key Vault, as the app's own identity (the HTTP client adds its token). Settings hold vault
// and secret names only; values are read when needed and never logged.
import type { HttpClient } from './http.js';

export interface Secret { value: string; expiresOnMs?: number; tags?: Record<string, string> }
export interface SecretReader { get(name: string): Promise<Secret | null> }

export const KEY_VAULT_SCOPE = 'https://vault.azure.net/.default';

/** A missing or empty secret is null (a refused read too, so callers say "not available" rather than leak a status). */
export function keyVaultSecrets(http: HttpClient, vault: string, o: { apiVersion?: string; suffix?: string } = {}): SecretReader {
  const base = `https://${vault}.${o.suffix ?? 'vault.azure.net'}`;
  return {
    async get(name) {
      const r = await http.send<{ value?: string; attributes?: { exp?: number }; tags?: Record<string, string> }>({
        method: 'GET', url: `${base}/secrets/${encodeURIComponent(name)}?api-version=${o.apiVersion ?? '7.4'}`, scope: KEY_VAULT_SCOPE });
      if (r.status !== 200 || !r.body?.value) return null;
      return { value: r.body.value, ...(r.body.attributes?.exp ? { expiresOnMs: r.body.attributes.exp * 1000 } : {}), ...(r.body.tags ? { tags: r.body.tags } : {}) };
    }
  };
}
