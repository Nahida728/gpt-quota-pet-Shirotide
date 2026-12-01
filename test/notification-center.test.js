const test = require('node:test');
const assert = require('node:assert/strict');
const { NotificationCenter } = require('../src/notification-center');
const { AccountProfileReader } = require('../src/account-profile');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');

test('seven notification sources retain read state across restarts and ignore replayed evidence', () => {
  const start = 1800000000000;
  let saved;
  const store = { get: () => saved, set: (_key, state) => { saved = state; } };
  const center = new NotificationCenter(store, null, () => start);
  const report = { available: true, probabilityMode: 'source-experimental', latestAt: start/1000,
    forecast: { checkedAt: start }, probability24: 20, probability48: 45,
    events: [{ at: start/1000 - 60, sourceUrl: 'https://x.com/thsottiaux/status/12345678901' }] };
  center.observeCheckpoints(report);
  assert.equal(center.snapshot().unread, 0);
  const snapshot = { resetCheckpoints: { ...report, forecast: { checkedAt: start + 5000 }, probability24: 23,
    commitment: { at: start + 1000, sourceUrl: 'https://x.com/thsottiaux/status/12345678902' } },
    receivedResetHistory: [{ detectedAt: start/1000 + 1, count: 2 }],
    clientUpdate: { pendingUpdate: true, pendingVersion: '2.5.1', pendingDetectedAt: start,
      installedUpdateDetected: true, currentVersion: '2.5.0', detectedAt: start,
      history: [{ toVersion: '2.5.0', detectedAt: start }] } };
  center.observeSnapshot(snapshot);
  center.observeUpdate({ status: 'available', version: '2.1.0' });
  assert.equal(new Set(center.snapshot().items.map(item => item.kind)).size, 7);
  assert.equal(center.snapshot().unread, 6);
  center.markRead(center.snapshot().items.map(item => item.id));
  const reopened = new NotificationCenter(store, null, () => start + 10000);
  reopened.observeSnapshot(snapshot);
  reopened.observeCheckpoints({ ...report, stale: true, probability24: 90 });
  reopened.observeUpdate({ status: 'available', version: '2.1.0' });
  assert.equal(reopened.snapshot().unread, 0); assert.equal(reopened.snapshot().items.length, 7);
});

test('account projection binds the picture to the signed-in email, with no credentials on the image request', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'quota-profile-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const email = 'fixture@example.com', authPath = path.join(root, 'auth.json');
  const token = 'x.' + Buffer.from(JSON.stringify({ email })).toString('base64url') + '.x';
  await fs.writeFile(authPath, JSON.stringify({ auth_mode: 'chatgpt', tokens: { id_token: token, access_token: 'fixture' } }));
  let account = { type: 'chatgpt', email }, calls = 0;
  const reader = new AccountProfileReader({ authPath, client: { readAccount: async () => account },
    fetchImpl: async (url, options) => {
      calls++;
      if (url === 'https://chatgpt.com/backend-api/wham/profiles/me')
        return Response.json({ profile: { profile_picture_url: 'https://cdn.oaistatic.com/fixture.png' } });
      assert.equal(options.headers, undefined); assert.equal(options.credentials, 'omit'); assert.equal(options.redirect, 'error');
      const pixel = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO5bSZkAAAAASUVORK5CYII=', 'base64');
      return new Response(pixel, { headers: { 'content-type': 'image/png' } });
    } });
  assert.deepEqual(await reader.read(), { email, avatar: null });
  const projection = await reader.read(true);
  assert.deepEqual(Object.keys(projection).sort(), ['avatar', 'email']); assert.match(projection.avatar, /^data:image\/png;base64,/);
  account = { type: 'chatgpt', email: 'other@example.com' };
  assert.equal((await reader.read(true)).avatar, null);
  account = null;
  assert.deepEqual(await reader.read(true), { email: null, avatar: null });
  assert.equal(calls, 2);
});
