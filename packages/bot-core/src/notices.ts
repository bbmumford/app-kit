// Notices: one card per notice id, posted to a route's conversations (and named people), e-mailed when asked, and
// updated IN PLACE on a new version, so an edit or a withdrawal changes the cards already posted instead of posting
// again. Same id + same version = no resend. Where each notice went is kept, so changing a route never moves or
// duplicates cards already posted.
import type { Delivery, DeliveryResult, MailPort, Notice, NoticeService, ProactiveSender } from '@bbmumford/bot-contracts';
import type { KeyValueStore, Telemetry } from '@bbmumford/core';

export interface NoticeRecord { version: number; deliveries: Delivery[]; withdrawn?: boolean }

export function createNoticeService(o: { proactive: ProactiveSender; store: KeyValueStore<NoticeRecord>; mail?: MailPort; telemetry: Telemetry }): NoticeService {
  return {
    async publish(n: Notice): Promise<DeliveryResult[]> {
      const cur = (await o.store.get(n.id))?.value;
      if (cur && cur.version >= n.version && !cur.withdrawn) return [];
      const results: DeliveryResult[] = [];
      if (cur?.deliveries.length) {
        for (const d of cur.deliveries) {
          const r = await o.proactive.update(d, { card: n.card });
          results.push(r.ok ? { ok: true, ...d } : { ok: false, error: r.error!, conversationId: d.conversationId });
        }
      } else {
        if (n.to.route) results.push(...await o.proactive.toRoute(n.to.route, { card: n.card }, { onceKey: `${n.id}@${n.version}`, ...(n.to.exclude?.length ? { exclude: n.to.exclude } : {}) }));
        for (const p of n.to.people ?? []) results.push(await o.proactive.toPerson(p, { card: n.card }, { onceKey: `${n.id}@${n.version}` }));
      }
      if (n.to.emails && o.mail && !cur) {
        const e = n.to.emails;
        const r = await o.mail.send({ to: e.to, ...(e.bcc ? { bcc: e.bcc } : {}), subject: e.subject, html: e.html, text: e.text });
        o.telemetry.event('notice.publish', { id: n.id, channel: 'mail', ok: !('code' in r) });
      }
      const deliveries = [...(cur?.deliveries ?? []), ...results.filter((r): r is Extract<DeliveryResult, { ok: true }> => r.ok)
        .filter(r => !(cur?.deliveries ?? []).some(d => d.conversationId === r.conversationId && d.messageId === r.messageId))
        .map(r => ({ channel: r.channel, connection: r.connection, conversationId: r.conversationId, messageId: r.messageId }))];
      await o.store.put(n.id, { version: n.version, deliveries });
      o.telemetry.event('notice.publish', { id: n.id, version: n.version, posted: results.filter(r => r.ok).length, of: results.length });
      return results;
    },
    async withdraw(id) {
      const cur = (await o.store.get(id))?.value;
      if (!cur) return 0;
      let n = 0;
      for (const d of cur.deliveries) if ((await o.proactive.remove(d)).ok) n++;
      await o.store.put(id, { ...cur, withdrawn: true, deliveries: [] });
      return n;
    },
    async posts(id) { return (await o.store.get(id))?.value.deliveries ?? []; }
  };
}
