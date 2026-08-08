import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  Client, TINY_PNG, installModelDouble, signUp, startTestServer,
  type ModelDouble, type TestContext,
} from './helpers.ts';

/**
 * These exercise the real agent loop end to end — the model's tool calls
 * actually write to the database — with a scripted stand-in for the provider,
 * so no API key or network is involved.
 */

let ctx: TestContext;
let model: ModelDouble;
let client: Client;
/** The first account created owns the instance and may change the AI key. */
let owner: Client;

before(async () => {
  ctx = await startTestServer();
  model = await installModelDouble();
  owner = new Client(ctx.base);
  await signUp(owner, 'owner@example.com');
});

after(async () => {
  await ctx.close();
});

beforeEach(async () => {
  model.reset();
  client = new Client(ctx.base);
  await signUp(client);
});

/** The prompt text the agent sent on its Nth call to the model. */
function promptOf(call: number): string {
  const body = model.requests[call] as {
    contents: Array<{ parts: Array<{ text?: string }> }>;
    systemInstruction?: { parts: Array<{ text?: string }> };
  };
  return [
    body.systemInstruction?.parts?.[0]?.text ?? '',
    ...body.contents.flatMap((c) => c.parts.map((p) => p.text ?? '')),
  ].join('\n');
}

describe('remembering', () => {
  it('saves what the user mentions, and reports it back', async () => {
    model.script([
      {
        calls: [
          {
            name: 'remember',
            args: {
              kind: 'item',
              title: 'Black Puma hoodie',
              body: 'Bought yesterday.',
              attrs: { brand: 'Puma', colour: 'black', category: 'hoodie' },
            },
          },
        ],
      },
      { text: 'Noted — a black Puma hoodie. Good staple.' },
    ]);

    const response = await client.post('/api/chat', {
      message: 'I bought a black Puma hoodie yesterday.',
    });

    assert.equal(response.status, 200);
    assert.match(response.data.reply, /Puma/);

    // The receipt the UI shows.
    assert.equal(response.data.memoryOps.length, 1);
    assert.equal(response.data.memoryOps[0].op, 'remember');
    assert.equal(response.data.memoryOps[0].title, 'Black Puma hoodie');

    // And it is genuinely in the database.
    const memories = await client.get('/api/memories');
    assert.equal(memories.data.memories.length, 1);
    const saved = memories.data.memories[0];
    assert.equal(saved.kind, 'item');
    assert.equal(saved.attrs.brand, 'Puma');
    assert.equal(saved.source, 'chat');
  });

  it('handles several memories in one message', async () => {
    model.script([
      {
        calls: [
          { name: 'remember', args: { kind: 'body', title: '178cm tall' } },
          { name: 'remember', args: { kind: 'preference', title: 'Prefers olive green' } },
        ],
      },
      { text: 'Got both.' },
    ]);

    const response = await client.post('/api/chat', {
      message: "I'm 178cm and I prefer olive green.",
    });

    assert.equal(response.data.memoryOps.length, 2);
    assert.equal((await client.get('/api/memories')).data.memories.length, 2);
  });

  it('is not required to save anything', async () => {
    model.script([{ text: 'Jeans and a tee would be fine for that.' }]);

    const response = await client.post('/api/chat', { message: 'What should I wear to the shops?' });
    assert.equal(response.data.memoryOps.length, 0);
    assert.equal((await client.get('/api/memories')).data.memories.length, 0);
  });
});

describe('recall', () => {
  it('puts every stored memory into the prompt', async () => {
    await client.post('/api/memories', { kind: 'item', title: 'Navy overcoat' });
    await client.post('/api/memories', { kind: 'preference', title: 'Dislikes skinny jeans' });
    await client.post('/api/memories', { kind: 'body', title: '178cm tall' });

    model.script([{ text: 'The overcoat.' }]);
    await client.post('/api/chat', { message: 'What should I wear?' });

    const prompt = promptOf(0);
    assert.match(prompt, /Navy overcoat/);
    assert.match(prompt, /Dislikes skinny jeans/);
    assert.match(prompt, /178cm tall/);
  });

  it('recalls across separate conversations, not just within one', async () => {
    model.script([
      { calls: [{ name: 'remember', args: { kind: 'item', title: 'Brown suede boots' } }] },
      { text: 'Saved.' },
    ]);
    await client.post('/api/chat', { message: 'I got brown suede boots.' });

    // A brand new chat, with no shared history at all.
    model.script([{ text: 'Your brown suede boots would work.' }]);
    await client.post('/api/chat', { message: 'What shoes do I own?' });

    // The second call is index 2 (calls 0 and 1 were the first exchange).
    assert.match(promptOf(2), /Brown suede boots/);
  });

  it('excludes archived memories from the prompt', async () => {
    const created = await client.post('/api/memories', { kind: 'item', title: 'Old grey coat' });
    await client.post(`/api/memories/${created.data.memory.id}/archive`);

    model.script([{ text: 'Nothing much.' }]);
    await client.post('/api/chat', { message: 'What do I own?' });

    assert.doesNotMatch(promptOf(0), /Old grey coat/);
  });

  it('tells the model the date, so "next Saturday" is resolvable', async () => {
    model.script([{ text: 'Sure.' }]);
    await client.post('/api/chat', { message: 'I have a wedding next Saturday.' });
    assert.match(promptOf(0), /Today's date is \d{4}-\d{2}-\d{2}/);
  });
});

describe('changing its mind', () => {
  it('updates an existing memory rather than duplicating it', async () => {
    const created = await client.post('/api/memories', {
      kind: 'preference',
      title: 'Likes blue',
      attrs: { colour: 'blue' },
    });
    const id = created.data.memory.id;

    model.script([
      {
        calls: [
          {
            name: 'update_memory',
            args: { id, title: 'Prefers olive green over blue', attrs: { colour: 'olive' } },
          },
        ],
      },
      { text: 'Updated — olive it is.' },
    ]);

    const response = await client.post('/api/chat', {
      message: "I think I like olive green more than blue now.",
    });

    assert.equal(response.data.memoryOps[0].op, 'update');

    const memories = (await client.get('/api/memories')).data.memories;
    assert.equal(memories.length, 1, 'must not create a second, contradictory memory');
    assert.equal(memories[0].title, 'Prefers olive green over blue');
    assert.equal(memories[0].attrs.colour, 'olive');
  });

  /**
   * A live model archived a black hoodie when told "I've gone off black".
   * Disliking a colour is not the same as no longer owning the clothes, and in
   * an app whose promise is permanent memory, silently dropping a real item is
   * the worst failure available. The prompt now says so explicitly; this pins
   * down that the instruction is actually present.
   */
  it('tells the model that taste changes must not archive items', async () => {
    const { SYSTEM_PROMPT } = await import('../ai/agent.ts');
    const { TOOL_SPECS } = await import('../ai/tools.ts');

    assert.match(SYSTEM_PROMPT, /never means they stopped owning/i);
    assert.match(SYSTEM_PROMPT, /sold, given away, thrown out/i);

    const forget = TOOL_SPECS.find((tool) => tool.name === 'forget');
    assert.ok(forget);
    assert.match(forget.description, /NEVER use this because their taste changed/i);
    assert.match(forget.description, /still owns their black hoodie/i);
  });

  it('archives rather than destroys when told to forget', async () => {
    const created = await client.post('/api/memories', { kind: 'item', title: 'Skinny jeans' });
    const id = created.data.memory.id;

    model.script([
      { calls: [{ name: 'forget', args: { id, reason: 'no longer wears them' } }] },
      { text: 'Removed those from your rotation.' },
    ]);

    await client.post('/api/chat', { message: "I don't wear skinny jeans anymore." });

    assert.equal((await client.get('/api/memories')).data.memories.length, 0);

    // Archived, not deleted — the record survives.
    const archived = (await client.get('/api/memories?archived=true')).data.memories;
    assert.equal(archived.length, 1);
    assert.equal(archived[0].archived, true);
  });
});

describe('tool robustness', () => {
  it('reports a bad tool argument back to the model instead of failing', async () => {
    model.script([
      { calls: [{ name: 'remember', args: { kind: 'item' } }] },   // no title
      { calls: [{ name: 'remember', args: { kind: 'item', title: 'Grey scarf' } }] },
      { text: 'Saved the scarf.' },
    ]);

    const response = await client.post('/api/chat', { message: 'I got a grey scarf.' });

    assert.equal(response.status, 200);
    assert.equal(response.data.memoryOps.length, 1);
    assert.equal((await client.get('/api/memories')).data.memories.length, 1);
  });

  it('ignores an unknown tool name', async () => {
    model.script([
      { calls: [{ name: 'delete_everything', args: {} }] },
      { text: 'Nothing to do.' },
    ]);

    const response = await client.post('/api/chat', { message: 'hello' });
    assert.equal(response.status, 200);
    assert.equal(response.data.memoryOps.length, 0);
  });

  it('will not let a tool call touch another account', async () => {
    const alice = new Client(ctx.base);
    await signUp(alice);
    const created = await alice.post('/api/memories', { kind: 'item', title: "Alice's coat" });

    // `client` is a different account; the model tries to edit Alice's row.
    model.script([
      { calls: [{ name: 'update_memory', args: { id: created.data.memory.id, title: 'hijacked' } }] },
      { text: 'Done.' },
    ]);
    await client.post('/api/chat', { message: 'change it' });

    const check = await alice.get(`/api/memories/${created.data.memory.id}`);
    assert.equal(check.data.memory.title, "Alice's coat");
  });

  it('stops rather than looping forever', async () => {
    // A model that only ever calls tools and never answers.
    model.script(
      Array.from({ length: 12 }, () => ({
        calls: [{ name: 'search_memory', args: { query: 'x' } }],
      })),
    );

    const response = await client.post('/api/chat', { message: 'loop please' });
    assert.equal(response.status, 200);
    assert.ok(response.data.reply.length > 0, 'must still return something to the user');
  });
});

describe('saving a verified AI key', () => {
  it('does not persist a key that the provider rejects', async () => {
    const { existsSync, readFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    const settingsPath = join(ctx.dataDir, 'settings.json');

    model.failNext(400, 'API key not valid. Please pass a valid API key.');

    const response = await owner.post('/api/settings/ai-key', {
      provider: 'gemini',
      key: 'AIzaSyThisKeyLooksRightButIsRejected',
    });

    assert.equal(response.status, 400);
    assert.match(response.data.error, /did not work/i);

    // The important part: nothing was written. Persisting first and rolling
    // back only in memory left a broken key on disk that survived a restart.
    const saved = existsSync(settingsPath)
      ? (JSON.parse(readFileSync(settingsPath, 'utf8')) as { geminiKey?: string })
      : {};
    assert.notEqual(saved.geminiKey, 'AIzaSyThisKeyLooksRightButIsRejected');
  });

  it('persists a key the provider accepts', async () => {
    const { existsSync, readFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    const settingsPath = join(ctx.dataDir, 'settings.json');

    model.script([{ text: 'ok' }]);

    const response = await owner.post('/api/settings/ai-key', {
      provider: 'gemini',
      key: 'AIzaSyAGoodKeyThatTheProviderAccepts',
    });

    assert.equal(response.status, 200);
    assert.equal(response.data.provider, 'gemini');

    assert.ok(existsSync(settingsPath), 'a verified key should be written to disk');
    const saved = JSON.parse(readFileSync(settingsPath, 'utf8')) as { geminiKey?: string };
    assert.equal(saved.geminiKey, 'AIzaSyAGoodKeyThatTheProviderAccepts');
  });
});

describe('conversations', () => {
  it('persists both sides and lists the chat', async () => {
    model.script([{ text: 'First answer.' }]);
    const first = await client.post('/api/chat', { message: 'Hello there' });
    const chatId = first.data.conversationId;

    model.script([{ text: 'Second answer.' }]);
    await client.post('/api/chat', { message: 'And again', conversationId: chatId });

    const loaded = await client.get(`/api/chats/${chatId}`);
    assert.equal(loaded.data.messages.length, 4);
    assert.equal(loaded.data.messages[0].role, 'user');
    assert.equal(loaded.data.messages[1].role, 'assistant');

    const chats = await client.get('/api/chats');
    assert.equal(chats.data.chats.length, 1);
    assert.match(chats.data.chats[0].title, /Hello there/);
  });

  it('stores the memory receipts alongside the message', async () => {
    model.script([
      { calls: [{ name: 'remember', args: { kind: 'item', title: 'Linen shirt' } }] },
      { text: 'Saved.' },
    ]);
    const response = await client.post('/api/chat', { message: 'I bought a linen shirt.' });

    const loaded = await client.get(`/api/chats/${response.data.conversationId}`);
    const assistantMessage = loaded.data.messages.find((m: { role: string }) => m.role === 'assistant');
    assert.equal(assistantMessage.memoryOps.length, 1);
    assert.equal(assistantMessage.memoryOps[0].title, 'Linen shirt');
  });

  it("will not open another account's chat", async () => {
    model.script([{ text: 'ok' }]);
    const mine = await client.post('/api/chat', { message: 'private' });

    const mallory = new Client(ctx.base);
    await signUp(mallory);

    assert.equal((await mallory.get(`/api/chats/${mine.data.conversationId}`)).status, 404);
    assert.equal(
      (await mallory.post('/api/chat', { message: 'hi', conversationId: mine.data.conversationId }))
        .status,
      404,
    );
  });

  it('links referenced memories so the UI can render chips', async () => {
    const created = await client.post('/api/memories', { kind: 'item', title: 'Navy overcoat' });
    const id = created.data.memory.id;

    model.script([{ text: `Wear the navy overcoat [${id}] — it suits the weather.` }]);
    const response = await client.post('/api/chat', { message: 'what coat?' });

    assert.equal(response.data.referencedMemories.length, 1);
    assert.equal(response.data.referencedMemories[0].id, id);
  });
});

describe('photos in chat', () => {
  it('passes an uploaded photo to the model and files it against the new memory', async () => {
    const upload = await client.upload(TINY_PNG, 'image/png');

    model.script([
      {
        calls: [
          { name: 'remember', args: { kind: 'item', title: 'Burgundy shirt', attrs: { colour: 'burgundy' } } },
        ],
      },
      { text: 'Nice — saved the burgundy shirt.' },
    ]);

    const response = await client.post('/api/chat', {
      message: 'Remember this',
      photoIds: [upload.data.photoId],
    });

    assert.equal(response.status, 200);
    assert.equal(response.data.memoryOps.length, 1);

    // The image actually reached the model.
    const body = model.requests[0] as {
      contents: Array<{ parts: Array<Record<string, unknown>> }>;
    };
    const hasImage = body.contents.some((c) => c.parts.some((p) => 'inline_data' in p));
    assert.ok(hasImage, 'the photo should be attached to the model request');

    // And the photo is now attached to the memory it produced.
    const memory = (await client.get('/api/memories')).data.memories[0];
    assert.equal(memory.photos.length, 1);
  });

  it('accepts a photo with no accompanying text', async () => {
    const upload = await client.upload(TINY_PNG, 'image/png');
    model.script([{ text: 'That looks like a navy jumper.' }]);

    const response = await client.post('/api/chat', { photoIds: [upload.data.photoId] });
    assert.equal(response.status, 200);
  });

  it('rejects an empty message with no photo', async () => {
    const response = await client.post('/api/chat', { message: '   ' });
    assert.equal(response.status, 400);
  });
});
