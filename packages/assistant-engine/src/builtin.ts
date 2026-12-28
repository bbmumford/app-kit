// The agent's own built-in tools: the person's memory ("what do you remember about me", "remember that", "forget that",
// "forget everything"). They act on the person's own data only, so they run at once (internal, no confirmation).
import type { ToolSource } from '@bbmumford/bot-contracts';
import type { ReceiptService } from '@bbmumford/mcp';
import { createToolSource, ToolRefusal } from '@bbmumford/mcp';
import type { MemoryStore } from './memory.js';

const who = (oid: string | undefined) => { if (!oid) throw new ToolRefusal('This needs a person.', 'denied'); return oid.toLowerCase(); };

export function memoryToolSource(o: { key?: string; agent: string; memory: MemoryStore; receipts: ReceiptService }): ToolSource {
  return createToolSource({
    key: o.key ?? 'memory', kind: 'local', receipts: o.receipts,
    tools: [
      { spec: { name: 'list_my_notes', title: 'What I remember about you', description: 'The notes and preferences this person asked you to keep.', risk: 'read', confirm: 'none',
          input: { type: 'object', additionalProperties: false, properties: {} }, trustedOutput: true },
        async run(_i, x) { return (await o.memory.notes(o.agent, who(x.caller.person?.oid))).map(n => ({ id: n.id, text: n.text, at: n.at })); } },
      { spec: { name: 'remember_note', title: 'Remember a note', description: 'Keep a preference or fact the person asked you to remember (never a password, PIN or code).', risk: 'internal', confirm: 'none',
          input: { type: 'object', additionalProperties: false, required: ['text'], properties: { text: { type: 'string', minLength: 1, maxLength: 500 } } } },
        async run(i: { text: string }, x) { const n = await o.memory.remember(o.agent, who(x.caller.person?.oid), i.text); return { id: n.id, kept: n.text }; } },
      { spec: { name: 'forget_note', title: 'Forget a note', description: 'Forget one of the person\'s notes by its id (from list_my_notes).', risk: 'internal', confirm: 'none',
          input: { type: 'object', additionalProperties: false, required: ['id'], properties: { id: { type: 'string', maxLength: 64 } } } },
        async run(i: { id: string }, x) { return { forgotten: await o.memory.forget(o.agent, who(x.caller.person?.oid), i.id) }; } },
      { spec: { name: 'forget_everything', title: 'Forget everything about me', description: 'Forget all of the person\'s notes and conversation history with you.', risk: 'internal', confirm: 'none',
          input: { type: 'object', additionalProperties: false, properties: {} } },
        async run(_i, x) { return { forgotten: await o.memory.forget(o.agent, who(x.caller.person?.oid)) }; } }
    ]
  });
}
