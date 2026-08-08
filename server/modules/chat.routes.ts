import { aiIsConfigured, activeModel, applyAiKey, config, persistAiKey } from '../config.ts';
import { all, get, now, parseJson, run, toJson, uid } from '../db/index.ts';
import type { Router } from '../http/http.ts';
import { HttpError, badRequest, notFound } from '../http/http.ts';
import { asRecord, oneOf, str, strArray } from '../lib/validate.ts';
import { findFile, readFileBytes, saveImage } from '../lib/storage.ts';
import {
  KINDS, KIND_LABELS, archiveMemory, assignPhotosToMemory, attachPhoto, createMemory,
  deleteMemory, listMemories, memoryStats, requireMemory, restoreMemory, updateMemory,
} from '../memory/service.ts';
import { runAgent } from '../ai/agent.ts';
import type { VisionImage } from '../ai/providers.ts';

function titleFor(message: string): string {
  const clean = message.replace(/\s+/g, ' ').trim();
  return clean.length <= 50 ? clean || 'New chat' : `${clean.slice(0, 47)}…`;
}

/** Pulls the memory ids an assistant reply cited, so the UI can link them. */
function citedIds(text: string): string[] {
  return [...text.matchAll(/\[([0-9a-f-]{36})\]/gi)].map((match) => match[1]);
}

export function registerChatRoutes(router: Router): void {
  // ------------------------------------------------------------------- chat

  router.post('/api/chat', async (ctx) => {
    const user = ctx.requireUser();
    const body = asRecord(await ctx.body());

    const message = str(body, 'message', { max: 6000 });
    const photoIds = strArray(body, 'photoIds', { max: 4, itemMax: 64 });

    if (!message && photoIds.length === 0) {
      throw badRequest('Say something, or attach a photo.');
    }

    if (!aiIsConfigured()) {
      throw new HttpError(
        503,
        'No AI key is set up yet. Open Settings — it takes two minutes and is free.',
      );
    }

    let conversationId = str(body, 'conversationId', { max: 64 });
    if (conversationId) {
      const owned = await get<{ id: string }>(
        'SELECT id FROM conversations WHERE id = ? AND user_id = ?',
        [conversationId, user.id],
      );
      if (!owned) throw notFound('That chat does not exist.');
    } else {
      conversationId = uid();
      await run(
        'INSERT INTO conversations (id, user_id, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
        [conversationId, user.id, titleFor(message), now(), now()],
      );
    }

    const history = (
      await all<{ role: string; content: string }>(
        'SELECT role, content FROM messages WHERE conversation_id = ? ORDER BY created_at LIMIT 40',
        [conversationId],
      )
    ).map((row) => ({
      role: row.role === 'assistant' ? ('assistant' as const) : ('user' as const),
      content: row.content,
    }));

    // Load any attached photos as base64 for the vision model.
    const images: VisionImage[] = [];
    for (const photoId of photoIds) {
      const link = await get<{ file_id: string }>(
        'SELECT file_id FROM memory_photos WHERE id = ? AND user_id = ?',
        [photoId, user.id],
      );
      if (!link) continue;
      const record = await findFile(user.id, link.file_id);
      if (!record) continue;
      const bytes = await readFileBytes(user.id, record.id);
      if (bytes) images.push({ mime: record.mime, base64: bytes.toString('base64') });
    }

    const reply = await runAgent({
      userId: user.id,
      message: message || 'Here is a photo of something of mine.',
      history,
      images,
    });

    // Photos that led to a new memory get filed against it.
    const created = reply.memoryOps.find((op) => op.op === 'remember');
    if (created && photoIds.length > 0) {
      await assignPhotosToMemory(user.id, photoIds, created.id);
    }

    const timestamp = now();
    await run(
      `INSERT INTO messages (id, conversation_id, user_id, role, content, memory_ops, photo_ids, created_at)
       VALUES (?, ?, ?, 'user', ?, '[]', ?, ?)`,
      [uid(), conversationId, user.id, message, toJson(photoIds), timestamp],
    );
    await run(
      `INSERT INTO messages (id, conversation_id, user_id, role, content, memory_ops, photo_ids, created_at)
       VALUES (?, ?, ?, 'assistant', ?, ?, '[]', ?)`,
      [
        uid(), conversationId, user.id, reply.text, toJson(reply.memoryOps),
        new Date(Date.now() + 1).toISOString(),
      ],
    );
    await run('UPDATE conversations SET updated_at = ? WHERE id = ?', [timestamp, conversationId]);

    const ids = citedIds(reply.text);
    const referenced = ids.length
      ? (await listMemories(user.id, { includeArchived: true })).filter((m) => ids.includes(m.id))
      : [];

    return {
      conversationId,
      reply: reply.text,
      memoryOps: reply.memoryOps,
      referencedMemories: referenced,
      provider: reply.provider,
      model: reply.model,
    };
  });

  router.get('/api/chats', async (ctx) => {
    const user = ctx.requireUser();
    const rows = await all<{ id: string; title: string; updated_at: string }>(
      'SELECT id, title, updated_at FROM conversations WHERE user_id = ? ORDER BY updated_at DESC LIMIT 60',
      [user.id],
    );
    return {
      chats: rows.map((row) => ({ id: row.id, title: row.title, updatedAt: row.updated_at })),
    };
  });

  router.get('/api/chats/:id', async (ctx) => {
    const user = ctx.requireUser();
    const owned = await get<{ id: string; title: string }>(
      'SELECT id, title FROM conversations WHERE id = ? AND user_id = ?',
      [ctx.params.id, user.id],
    );
    if (!owned) throw notFound('That chat does not exist.');

    const rows = await all<{
      id: string; role: string; content: string; memory_ops: string;
      photo_ids: string; created_at: string;
    }>(
      `SELECT id, role, content, memory_ops, photo_ids, created_at
       FROM messages WHERE conversation_id = ? ORDER BY created_at`,
      [ctx.params.id],
    );

    const ids = new Set(rows.flatMap((row) => citedIds(row.content)));
    const referenced = ids.size
      ? (await listMemories(user.id, { includeArchived: true })).filter((m) => ids.has(m.id))
      : [];

    return {
      chat: { id: owned.id, title: owned.title },
      messages: rows.map((row) => ({
        id: row.id,
        role: row.role,
        content: row.content,
        memoryOps: parseJson<unknown[]>(row.memory_ops, []),
        photoIds: parseJson<string[]>(row.photo_ids, []),
        createdAt: row.created_at,
      })),
      referencedMemories: referenced,
    };
  });

  router.delete('/api/chats/:id', async (ctx) => {
    const user = ctx.requireUser();
    const owned = await get<{ id: string }>(
      'SELECT id FROM conversations WHERE id = ? AND user_id = ?',
      [ctx.params.id, user.id],
    );
    if (!owned) throw notFound('That chat does not exist.');
    await run('DELETE FROM messages WHERE conversation_id = ?', [ctx.params.id]);
    await run('DELETE FROM conversations WHERE id = ? AND user_id = ?', [ctx.params.id, user.id]);
    return { ok: true };
  });

  // --------------------------------------------------------------- memories

  router.get('/api/memories', async (ctx) => {
    const user = ctx.requireUser();
    const memories = await listMemories(user.id, {
      kind: ctx.query.get('kind') ?? undefined,
      search: ctx.query.get('search') ?? undefined,
      includeArchived: ctx.query.get('archived') === 'true',
    });
    return {
      memories,
      stats: await memoryStats(user.id),
      kinds: KINDS,
      kindLabels: KIND_LABELS,
    };
  });

  router.get('/api/memories/:id', async (ctx) => {
    const user = ctx.requireUser();
    return { memory: await requireMemory(user.id, ctx.params.id) };
  });

  router.post('/api/memories', async (ctx) => {
    const user = ctx.requireUser();
    const body = asRecord(await ctx.body());

    const memory = await createMemory(user.id, {
      kind: oneOf(body, 'kind', KINDS, 'note'),
      title: str(body, 'title', { required: true, max: 200 }),
      body: str(body, 'body', { max: 4000 }),
      attrs: (body.attrs && typeof body.attrs === 'object' ? body.attrs : {}) as Record<string, unknown>,
      pinned: body.pinned === true,
      source: 'manual',
    });

    const photoIds = strArray(body, 'photoIds', { max: 6, itemMax: 64 });
    if (photoIds.length > 0) await assignPhotosToMemory(user.id, photoIds, memory.id);

    return { memory: await requireMemory(user.id, memory.id) };
  });

  router.patch('/api/memories/:id', async (ctx) => {
    const user = ctx.requireUser();
    const body = asRecord(await ctx.body());

    return {
      memory: await updateMemory(user.id, ctx.params.id, {
        ...('kind' in body ? { kind: oneOf(body, 'kind', KINDS, 'note') } : {}),
        ...('title' in body ? { title: str(body, 'title', { max: 200 }) } : {}),
        ...('body' in body ? { body: str(body, 'body', { max: 4000 }) } : {}),
        ...('pinned' in body ? { pinned: body.pinned === true } : {}),
        ...(body.attrs && typeof body.attrs === 'object'
          ? { attrs: body.attrs as Record<string, unknown> }
          : {}),
      }),
    };
  });

  router.post('/api/memories/:id/archive', async (ctx) => {
    const user = ctx.requireUser();
    return { memory: await archiveMemory(user.id, ctx.params.id) };
  });

  router.post('/api/memories/:id/restore', async (ctx) => {
    const user = ctx.requireUser();
    return { memory: await restoreMemory(user.id, ctx.params.id) };
  });

  router.delete('/api/memories/:id', async (ctx) => {
    const user = ctx.requireUser();
    await deleteMemory(user.id, ctx.params.id);
    return { ok: true };
  });

  // ----------------------------------------------------------------- photos

  /** Raw image bytes in, photo id out. Resizing already happened in the browser. */
  router.post('/api/uploads', async (ctx) => {
    const user = ctx.requireUser();
    const buffer = await ctx.rawBody();
    const record = await saveImage(user.id, buffer);
    const memoryId = ctx.query.get('memoryId');
    const photoId = await attachPhoto(user.id, memoryId || null, record.id, null);

    return { photoId, fileId: record.id, url: `/api/files/${record.id}` };
  });

  router.get('/api/files/:id', async (ctx) => {
    const user = ctx.requireUser();
    const record = await findFile(user.id, ctx.params.id);
    if (!record) throw notFound('File not found.');

    const bytes = await readFileBytes(user.id, record.id);
    if (!bytes) throw notFound('That file is missing from storage.');

    ctx.res.writeHead(200, {
      'content-type': record.mime,
      'content-length': bytes.length,
      'cache-control': 'private, max-age=31536000, immutable',
      'x-content-type-options': 'nosniff',
    });
    ctx.res.end(bytes);
    return undefined;
  });

  // ------------------------------------------------------------------ meta

  router.get('/api/status', async (ctx) => {
    const user = ctx.user;
    return {
      aiConfigured: aiIsConfigured(),
      provider: config.ai.provider,
      model: activeModel(),
      memories: user ? await memoryStats(user.id) : null,
    };
  });

  /**
   * Saves an AI key pasted into the Settings page, then immediately proves it
   * works by making one real call. Telling someone "saved!" and letting them
   * discover it was wrong on their next message would be worse than useless.
   */
  router.post('/api/settings/ai-key', async (ctx) => {
    const user = ctx.requireUser();

    // Anyone signed in may do the initial setup — otherwise a fresh install can
    // deadlock if the first account created isn't the one being used. Once a
    // key exists, only the instance owner may replace it.
    if (aiIsConfigured()) {
      const owner = await get<{ id: string }>('SELECT id FROM users ORDER BY created_at LIMIT 1', []);
      if (owner && owner.id !== user.id) {
        throw new HttpError(403, 'Only the owner of this instance can change the AI key.');
      }
    }

    const body = asRecord(await ctx.body());
    const provider = oneOf(body, 'provider', ['gemini', 'anthropic', 'openai'] as const, 'gemini');
    const key = str(body, 'key', { required: true, max: 400 });

    // Only reject what is unambiguously a bad paste. Guessing at key formats
    // (e.g. "Gemini keys start with AIza") rejects perfectly valid keys when a
    // provider changes what it issues — and the live check below is the real
    // authority anyway, so a format guess buys nothing.
    if (/\s/.test(key)) throw badRequest('That key has a space in it — copy it again.');

    // Try the key for real before writing it anywhere.
    const revert = applyAiKey(provider, key);

    try {
      const { complete } = await import('../ai/providers.ts');
      await complete({
        system: 'Reply with the single word: ok',
        turns: [{ role: 'user', text: 'Say ok.' }],
        maxTokens: 10,
      });
    } catch (error) {
      revert();
      throw new HttpError(
        400,
        `That key did not work: ${(error as Error).message.replace(/^AI provider error \(\d+\): /, '')}`,
      );
    }

    persistAiKey(provider, key);
    return { ok: true, provider, model: activeModel() };
  });

  router.get('/api/export', async (ctx) => {
    const user = ctx.requireUser();
    return {
      exportedAt: now(),
      account: { email: user.email, name: user.name },
      memories: await listMemories(user.id, { includeArchived: true }),
      chats: await all('SELECT * FROM conversations WHERE user_id = ?', [user.id]),
      messages: await all('SELECT * FROM messages WHERE user_id = ?', [user.id]),
      note: 'Photos are not embedded here. Copy the data/uploads folder to keep them.',
    };
  });
}
