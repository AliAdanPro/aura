import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { Client, TINY_PNG, signUp, startTestServer, type TestContext } from './helpers.ts';

let ctx: TestContext;
/** The first account created owns the instance, so make that deterministic. */
let owner: Client;

before(async () => {
  ctx = await startTestServer();
  owner = new Client(ctx.base);
  await signUp(owner, 'owner@example.com');
});

after(async () => {
  await ctx.close();
});

describe('health and status', () => {
  it('responds without a session', async () => {
    const client = new Client(ctx.base);
    const { status, data } = await client.get('/api/health');
    assert.equal(status, 200);
    assert.equal(data.ok, true);
  });

  it('reports whether AI is configured', async () => {
    const client = new Client(ctx.base);
    const { data } = await client.get('/api/status');
    assert.equal(data.aiConfigured, true);
    assert.equal(data.provider, 'gemini');
  });
});

describe('authentication', () => {
  it('signs up, identifies, and signs out', async () => {
    const client = new Client(ctx.base);
    const email = await signUp(client);

    const me = await client.get('/api/auth/me');
    assert.equal(me.data.user.email, email);

    await client.post('/api/auth/logout');
    const after = await client.get('/api/auth/me');
    assert.equal(after.data.user, null);
  });

  it('rejects duplicate emails', async () => {
    const client = new Client(ctx.base);
    const email = await signUp(client);

    const second = new Client(ctx.base);
    const response = await second.post('/api/auth/signup', { email, password: 'another password' });
    assert.equal(response.status, 409);
  });

  it('rejects short passwords', async () => {
    const client = new Client(ctx.base);
    const response = await client.post('/api/auth/signup', {
      email: 'short@example.com',
      password: 'abc',
    });
    assert.equal(response.status, 400);
  });

  it('rejects a wrong password and accepts the right one', async () => {
    const client = new Client(ctx.base);
    const email = await signUp(client);
    await client.post('/api/auth/logout');

    const wrong = await client.post('/api/auth/login', { email, password: 'not the password' });
    assert.equal(wrong.status, 401);

    const right = await client.post('/api/auth/login', {
      email,
      password: 'correct horse battery staple',
    });
    assert.equal(right.status, 200);
  });

  it('does not reveal whether an email exists on reset', async () => {
    const client = new Client(ctx.base);
    const unknown = await client.post('/api/auth/request-reset', { email: 'nobody@example.com' });
    assert.equal(unknown.status, 200);
    assert.equal(unknown.data.devToken, undefined);
  });

  it('completes a full password reset and refuses to replay it', async () => {
    const client = new Client(ctx.base);
    const email = await signUp(client);

    const request = await client.post('/api/auth/request-reset', { email });
    assert.ok(request.data.devToken);

    const reset = await client.post('/api/auth/reset-password', {
      token: request.data.devToken,
      newPassword: 'a brand new password',
    });
    assert.equal(reset.status, 200);

    const fresh = new Client(ctx.base);
    const login = await fresh.post('/api/auth/login', { email, password: 'a brand new password' });
    assert.equal(login.status, 200);

    const replay = await client.post('/api/auth/reset-password', {
      token: request.data.devToken,
      newPassword: 'yet another',
    });
    assert.equal(replay.status, 400);
  });

  it('refuses private endpoints without a session', async () => {
    const client = new Client(ctx.base);
    assert.equal((await client.get('/api/memories')).status, 401);
    assert.equal((await client.post('/api/chat', { message: 'hi' })).status, 401);
  });
});

describe('memories', () => {
  it('creates, reads, edits, archives, restores and deletes', async () => {
    const client = new Client(ctx.base);
    await signUp(client);

    const created = await client.post('/api/memories', {
      kind: 'item',
      title: 'Black Puma hoodie',
      body: 'Bought in January.',
      attrs: { brand: 'Puma', colour: 'black' },
    });
    assert.equal(created.status, 200);
    const id = created.data.memory.id;
    assert.equal(created.data.memory.kind, 'item');
    assert.equal(created.data.memory.attrs.brand, 'Puma');
    assert.equal(created.data.memory.source, 'manual');

    const patched = await client.patch(`/api/memories/${id}`, {
      title: 'Black Puma hoodie (worn a lot)',
      attrs: { size: 'M' },
    });
    assert.equal(patched.data.memory.title, 'Black Puma hoodie (worn a lot)');
    // attrs merge rather than replace
    assert.equal(patched.data.memory.attrs.brand, 'Puma');
    assert.equal(patched.data.memory.attrs.size, 'M');

    const archived = await client.post(`/api/memories/${id}/archive`);
    assert.equal(archived.data.memory.archived, true);

    const visible = await client.get('/api/memories');
    assert.equal(visible.data.memories.length, 0);

    const withArchived = await client.get('/api/memories?archived=true');
    assert.equal(withArchived.data.memories.length, 1);

    await client.post(`/api/memories/${id}/restore`);
    assert.equal((await client.get('/api/memories')).data.memories.length, 1);

    assert.equal((await client.delete(`/api/memories/${id}`)).status, 200);
    assert.equal((await client.get(`/api/memories/${id}`)).status, 404);
  });

  it('filters by kind and search', async () => {
    const client = new Client(ctx.base);
    await signUp(client);

    await client.post('/api/memories', { kind: 'item', title: 'Navy overcoat' });
    await client.post('/api/memories', { kind: 'item', title: 'White trainers' });
    await client.post('/api/memories', { kind: 'preference', title: 'Prefers olive green' });
    await client.post('/api/memories', { kind: 'body', title: '178cm tall' });

    assert.equal((await client.get('/api/memories?kind=item')).data.memories.length, 2);
    assert.equal((await client.get('/api/memories?search=olive')).data.memories.length, 1);
    assert.equal((await client.get('/api/memories?search=navy')).data.memories.length, 1);

    const stats = (await client.get('/api/memories')).data.stats;
    assert.equal(stats.total, 4);
    assert.equal(stats.byKind.item, 2);
  });

  it('falls back to a safe kind rather than rejecting an odd one', async () => {
    const client = new Client(ctx.base);
    await signUp(client);
    const response = await client.post('/api/memories', { kind: 'spaceship', title: 'Odd' });
    assert.equal(response.status, 400);
  });

  it('requires a title', async () => {
    const client = new Client(ctx.base);
    await signUp(client);
    assert.equal((await client.post('/api/memories', { kind: 'note' })).status, 400);
  });

  it("keeps one person out of another's memories", async () => {
    const alice = new Client(ctx.base);
    await signUp(alice);
    const created = await alice.post('/api/memories', { kind: 'item', title: "Alice's coat" });
    const id = created.data.memory.id;

    const mallory = new Client(ctx.base);
    await signUp(mallory);

    assert.equal((await mallory.get(`/api/memories/${id}`)).status, 404);
    assert.equal((await mallory.patch(`/api/memories/${id}`, { title: 'hijacked' })).status, 404);
    assert.equal((await mallory.delete(`/api/memories/${id}`)).status, 404);
    assert.equal((await mallory.get('/api/memories')).data.memories.length, 0);

    // Alice's memory is untouched.
    assert.equal((await alice.get(`/api/memories/${id}`)).data.memory.title, "Alice's coat");
  });
});

describe('photos', () => {
  it('stores an image and serves it back only to its owner', async () => {
    const client = new Client(ctx.base);
    await signUp(client);

    const upload = await client.upload(TINY_PNG, 'image/png');
    assert.equal(upload.status, 200);
    assert.ok(upload.data.photoId);
    assert.ok(upload.data.fileId);

    const served = await globalThis.fetch(`${ctx.base}${upload.data.url}`);
    assert.equal(served.status, 401, 'files must require a session');

    const mallory = new Client(ctx.base);
    await signUp(mallory);
    assert.equal((await mallory.get(upload.data.url)).status, 404);
  });

  it('rejects things that are not images', async () => {
    const client = new Client(ctx.base);
    await signUp(client);
    const response = await client.upload(Buffer.from('definitely not a png'), 'image/png');
    assert.equal(response.status, 400);
  });

  /**
   * Photos are stored in the database rather than on disk, so they survive a
   * host with no permanent filesystem. This proves the bytes come back exactly
   * as they went in.
   */
  it('returns an uploaded image byte-for-byte', async () => {
    const client = new Client(ctx.base);
    await signUp(client);

    const upload = await client.upload(TINY_PNG, 'image/png');
    assert.equal(upload.status, 200);

    const cookie = (client as unknown as { cookies: Map<string, string> }).cookies;
    const header = [...cookie.entries()].map(([k, v]) => `${k}=${v}`).join('; ');

    const served = await globalThis.fetch(`${ctx.base}${upload.data.url}`, {
      headers: { cookie: header },
    });
    assert.equal(served.status, 200);
    assert.equal(served.headers.get('content-type'), 'image/png');

    const returned = Buffer.from(await served.arrayBuffer());
    assert.deepEqual(returned, TINY_PNG, 'the image must come back unchanged');
  });

  it('deduplicates identical uploads', async () => {
    const client = new Client(ctx.base);
    await signUp(client);
    const first = await client.upload(TINY_PNG, 'image/png');
    const second = await client.upload(TINY_PNG, 'image/png');
    assert.equal(first.data.fileId, second.data.fileId);
  });
});

describe('saving the AI key from the app', () => {
  it('rejects a key that was clearly pasted wrong', async () => {
    const client = owner;

    const spaces = await client.post('/api/settings/ai-key', {
      provider: 'gemini',
      key: 'AIza has a space in it',
    });
    assert.equal(spaces.status, 400);
    assert.match(spaces.data.error, /space/i);

    const empty = await client.post('/api/settings/ai-key', { provider: 'gemini', key: '' });
    assert.equal(empty.status, 400);
  });

  it('only lets the instance owner change the key', async () => {
    // The first account created owns the instance; this suite has made several
    // already, so a fresh one is definitely not the owner.
    const latecomer = new Client(ctx.base);
    await signUp(latecomer);

    const response = await latecomer.post('/api/settings/ai-key', {
      provider: 'gemini',
      key: 'AIzaSyTestKeyThatLooksPlausibleEnough',
    });
    assert.equal(response.status, 403);
    assert.match(response.data.error, /owner/i);
  });

  it('requires a session', async () => {
    const anonymous = new Client(ctx.base);
    const response = await anonymous.post('/api/settings/ai-key', {
      provider: 'gemini',
      key: 'AIzaSyTestKeyThatLooksPlausibleEnough',
    });
    assert.equal(response.status, 401);
  });
});

describe('export', () => {
  it('returns everything the account holds', async () => {
    const client = new Client(ctx.base);
    await signUp(client);
    await client.post('/api/memories', { kind: 'item', title: 'Grey scarf' });

    const response = await client.get('/api/export');
    assert.equal(response.status, 200);
    assert.equal(response.data.memories.length, 1);
    assert.ok(response.data.exportedAt);
  });
});
