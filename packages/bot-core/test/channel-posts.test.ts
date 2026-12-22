// A channel's posts handed to the app before the mention filter (resource-specific consent): a root post, its edit and
// its delete reach channelPosts, with a reply in the post's thread; a reply in a thread, the bot's own message and
// anything outside a channel don't; an edit is never taken for a repeat of the post.
import { describe, expect, it } from 'vitest';
import type { TurnContext } from '@bbmumford/bot-contracts';
import { memoryClaimStore, memoryStore, memoryTelemetry } from '@bbmumford/core';
import { BOT_APP, botToken, fakeConnector, fakeIssuer, TEST_TENANT } from '@bbmumford/bot-testing';
import { channelPostOf, createBotFrameworkVerifier, createTeamsChannel, downloadPictures, kvConversationStore, type Activity, type ChannelAgent, type ChannelPost, type TeamsConversation } from '../src/index.js';

const CH = '19:news0001@thread.tacv2';
const post = (o: { type?: string; id?: string; root?: string; event?: string; from?: string; mention?: boolean; conversationType?: string; pictures?: boolean } = {}): Activity => ({
  type: o.type ?? 'message', id: o.id ?? '1700000000001', channelId: 'msteams', timestamp: '2026-12-22T03:00:00.000Z', serviceUrl: 'https://smba.trafficmanager.net/test/',
  from: { id: o.from ?? '29:person-0001', aadObjectId: o.from ? undefined : 'Person-0001', name: 'Pat' }, recipient: { id: `28:${BOT_APP}` },
  conversation: { id: `${CH};messageid=${o.root ?? o.id ?? '1700000000001'}`, conversationType: o.conversationType ?? 'channel', tenantId: TEST_TENANT },
  channelData: { tenant: { id: TEST_TENANT }, team: { id: '19:team0001@thread.tacv2' }, channel: { id: CH }, ...(o.event ? { eventType: o.event } : {}) },
  text: o.mention ? '<p><at>Agent</at> Safety week</p>' : '<p>Safety week</p>',
  ...(o.mention ? { entities: [{ type: 'mention', mentioned: { id: `28:${BOT_APP}` } }] } : {}),
  attachments: [{ contentType: 'text/html', content: '<p>Safety week at Ballarat</p>' },
    ...(o.pictures ? [{ contentType: 'image/png', contentUrl: 'https://smba.trafficmanager.net/test/v3/attachments/a1/views/original', name: 'a.png' },
      { contentType: 'image/gif', contentUrl: 'https://smba.trafficmanager.net/test/v3/attachments/a2/views/original' },
      { contentType: 'image/jpeg', contentUrl: 'https://evil.example.test/x.jpg' }] : [])]
});

describe('channel posts', () => {
  it('reads a root post, its edit and its delete; nothing else', () => {
    expect(channelPostOf(post({ pictures: true }), [BOT_APP])).toEqual({ kind: 'post', team: '19:team0001@thread.tacv2', channel: CH, messageId: '1700000000001',
      poster: { oid: 'person-0001', name: 'Pat' }, at: '2026-12-22T03:00:00.000Z', html: '<p>Safety week at Ballarat</p>',
      pictures: [{ name: 'a.png', contentType: 'image/png', url: 'https://smba.trafficmanager.net/test/v3/attachments/a1/views/original', auth: 'bot' }] });
    expect(channelPostOf(post({ type: 'messageUpdate', event: 'editMessage' }), [BOT_APP])?.kind).toBe('edit');
    const del = channelPostOf(post({ type: 'messageDelete', event: 'softDeleteMessage' }), [BOT_APP]);
    expect(del).toMatchObject({ kind: 'delete', pictures: [] }); expect(del).not.toHaveProperty('html');
    expect(channelPostOf(post({ id: '1700000000009', root: '1700000000001' }), [BOT_APP])).toBeNull();          // a reply in the thread
    expect(channelPostOf(post({ from: `28:${BOT_APP}` }), [BOT_APP])).toBeNull();                                // the bot's own
    expect(channelPostOf(post({ conversationType: 'groupChat' }), [BOT_APP])).toBeNull();
    expect(channelPostOf(post({ type: 'messageUpdate', event: 'teamRenamed' }), [BOT_APP])).toBeNull();
  });

  it('hands each to the app before the mention filter, replies in the thread, and still answers a mention', async () => {
    const issuer = fakeIssuer({ endorsements: ['msteams'] });
    const connector = fakeConnector();
    const seen: ChannelPost[] = [], turns: TurnContext[] = [];
    const agent: ChannelAgent = { async respond(turn, emit) { turns.push(turn); await emit({ type: 'text', text: 'hi', final: true }); }, async press() { /* none */ } };
    const ch = createTeamsChannel({
      connection: 'teams', appIds: [BOT_APP], verifier: createBotFrameworkVerifier({ appIds: [BOT_APP], tenants: [TEST_TENANT], keys: issuer.keys }),
      connector, conversations: kvConversationStore(memoryStore<TeamsConversation>()), claims: memoryClaimStore(), posts: memoryStore(), agent,
      render: { universalActions: true, theme: { productName: 'Helper' } }, routes: () => ({}), telemetry: memoryTelemetry(),
      channelPosts: async (p, reply) => { seen.push(p); if (p.kind === 'post') await reply('Published: https://yard.example.test/news/1'); }
    });
    const send = (a: Activity) => ch.http({ headers: { authorization: `Bearer ${botToken(issuer, a as never)}` }, body: a });
    await send(post());
    await send(post());                                                                                   // a repeat: once
    await send(post({ type: 'messageUpdate', event: 'editMessage' }));                                    // an edit of the same id
    await send({ ...post({ type: 'messageUpdate', event: 'editMessage' }), timestamp: '2026-12-22T03:05:00.000Z' });
    await send(post({ type: 'messageDelete', event: 'softDeleteMessage' }));
    await send(post({ id: '1700000000009', root: '1700000000001' }));                                    // a reply: not a post
    expect(seen.map(p => p.kind)).toEqual(['post', 'edit', 'edit', 'delete']);
    expect(connector.sent[0]).toMatchObject({ conversationId: CH, replyToId: '1700000000001', activity: { text: 'Published: https://yard.example.test/news/1' } });
    expect(turns).toHaveLength(0);                                                                        // no mention, no turn
    await send(post({ id: '1700000000002', mention: true }));
    expect(seen.at(-1)?.messageId).toBe('1700000000002');
    expect(turns).toHaveLength(1);                                                                        // a mention is still answered
  });

  it('downloads at most the pictures asked for, each with the bot\'s token, and leaves out what it cannot read', async () => {
    const connector = fakeConnector();
    const p: ChannelPost = { ...channelPostOf(post({ pictures: true }), [BOT_APP])!, pictures: [
      { contentType: 'image/png', url: 'https://smba.trafficmanager.net/test/a', auth: 'bot', name: 'a.png' },
      { contentType: 'image/jpeg', url: 'https://contoso.sharepoint.com/b.jpg', auth: 'none' },
      { contentType: 'image/png', url: 'https://smba.trafficmanager.net/test/c', auth: 'bot' }] };
    const http = { request: async <T>(): Promise<T> => { throw new Error('gone'); } };
    const out = await downloadPictures(p, connector, http, { max: 2, maxBytes: 1024 });
    expect(out).toEqual([{ name: 'a.png', contentType: 'image/png', base64: 'AQID' }, { contentType: 'image/png', base64: 'AQID' }]);
    expect(connector.downloads).toEqual(['https://smba.trafficmanager.net/test/a', 'https://smba.trafficmanager.net/test/c']);
  });
});
