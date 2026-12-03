// E-mail out through Azure Communication Services, as the app's own identity (no keys). One call is one message; ACS
// takes at most 50 recipients a message, so a longer list is refused here rather than cut short (callers batch).
import type { KitError, MailMessage, MailPort } from '@bbmumford/bot-contracts';
import { kitError } from '@bbmumford/bot-contracts';
import type { HttpClient } from '@bbmumford/core';

export const ACS_SCOPE = 'https://communication.azure.com/.default';
export const ACS_MAX_RECIPIENTS = 50;

export interface AcsMailOptions {
  http: HttpClient;
  /** The Communication Services resource, e.g. https://<name>.<region>.communication.azure.com */
  endpoint: string;
  /** A sender address on a domain linked to the resource. */
  sender: string;
  apiVersion?: string;
}

export function acsMail(o: AcsMailOptions): MailPort {
  const base = o.endpoint.replace(/\/$/, '');
  return {
    async send(m: MailMessage): Promise<{ id: string } | KitError> {
      const n = m.to.length + (m.bcc?.length ?? 0);
      if (!n) return kitError('invalid_input', { message: 'no recipients' });
      if (n > ACS_MAX_RECIPIENTS) return kitError('invalid_input', { message: `at most ${ACS_MAX_RECIPIENTS} recipients a message` });
      const body = {
        senderAddress: o.sender,
        recipients: { to: m.to.map(address => ({ address })), ...(m.bcc?.length ? { bcc: m.bcc.map(address => ({ address })) } : {}) },
        content: { subject: m.subject, plainText: m.text, html: m.html },
        ...(m.replyTo ? { replyTo: [{ address: m.replyTo }] } : {}),
        ...(m.inline?.length ? { attachments: m.inline.map(i => ({ name: i.name, contentType: i.contentType, contentInBase64: i.base64, contentId: i.id })) } : {})
      };
      const r = await o.http.send<{ id?: string; error?: { code?: string } }>({ method: 'POST', url: `${base}/emails:send?api-version=${o.apiVersion ?? '2024-07-01'}`, scope: ACS_SCOPE, body });
      if (r.status === 202 || r.status === 200) return { id: String(r.body?.id ?? '') };
      if (r.status === 429) return kitError('rate_limited');
      return kitError(r.status >= 500 ? 'upstream_unavailable' : 'upstream_rejected', { detail: `HTTP ${r.status} ${r.body?.error?.code ?? ''}`.trim() });
    }
  };
}
