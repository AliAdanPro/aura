import type { ToolSpec } from './providers.ts';
import { KINDS } from '../memory/service.ts';
import {
  archiveMemory, createMemory, listMemories, requireMemory, updateMemory,
} from '../memory/service.ts';

/**
 * The tools the assistant uses to write to the database.
 *
 * This is the mechanism behind "AI first, database second": there is no
 * parsing code that turns sentences into rows. The model reads what you said
 * and decides what is worth keeping, and these four functions are the only way
 * anything is ever written.
 *
 * Note there is no hard-delete tool. `forget` archives. Handing a model an
 * irreversible destructive action, in an app whose entire promise is "it never
 * forgets", would be reckless — permanent deletion stays a human action on the
 * Memories page.
 */

export const TOOL_SPECS: ToolSpec[] = [
  {
    name: 'remember',
    description:
      'Save a new, durable fact about the user. Use for anything worth recalling weeks or months from now: a garment they acquired, a preference, a body measurement, a lifestyle detail, a goal. Do NOT use for passing conversational remarks, questions, or anything already stored.',
    parameters: {
      type: 'object',
      properties: {
        kind: {
          type: 'string',
          enum: [...KINDS],
          description:
            "item = something they own or plan to buy. preference = taste, likes, dislikes. body = measurements, sizing, colouring. lifestyle = job, climate, budget, habits. goal = how they want to dress in future. event = a dated occasion. note = anything else.",
        },
        title: {
          type: 'string',
          description: 'Short label they would recognise, e.g. "Black Puma hoodie" or "Prefers olive green".',
        },
        body: {
          type: 'string',
          description: 'One or two sentences of useful detail. Keep it factual.',
        },
        attrs: {
          type: 'object',
          description:
            'Optional structured details worth filtering on later, e.g. {"brand":"Puma","colour":"black","category":"hoodie","size":"M","price":45}. Only include what you actually know.',
        },
      },
      required: ['kind', 'title'],
    },
  },
  {
    name: 'update_memory',
    description:
      'Revise an existing memory when the user corrects it or adds detail. Prefer this over creating a near-duplicate. Only pass the fields that change.',
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'The id of the memory to change.' },
        title: { type: 'string' },
        body: { type: 'string' },
        attrs: { type: 'object', description: 'Merged into the existing attributes.' },
        kind: { type: 'string', enum: [...KINDS] },
      },
      required: ['id'],
    },
  },
  {
    name: 'forget',
    description:
      'Archive a memory ONLY when the underlying fact has stopped being true: they sold or threw away an item, or a detail was simply wrong. ' +
      'NEVER use this because their taste changed. Disliking a colour does not mean they no longer own the clothes in it — someone who says "I have gone off black" still owns their black hoodie, and archiving it would destroy a real record. ' +
      'In that situation, save or update a preference instead and leave every item alone. ' +
      'If you are not certain the thing is genuinely gone, do nothing.',
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        reason: {
          type: 'string',
          description: 'How you know this is genuinely gone or was wrong — not merely disliked.',
        },
      },
      required: ['id'],
    },
  },
  {
    name: 'search_memory',
    description:
      'Search stored memories by keyword. You are already given the full list each turn, so use this only for archived items or when you need to double-check something specific.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string' },
        include_archived: { type: 'boolean' },
      },
      required: ['query'],
    },
  },
];

/** A record of what a turn changed, shown back to the user as receipts. */
export interface MemoryOp {
  op: 'remember' | 'update' | 'forget';
  id: string;
  kind: string;
  title: string;
}

export interface ToolOutcome {
  result: unknown;
  op?: MemoryOp;
}

function asString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

function asAttrs(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  return value as Record<string, unknown>;
}

/**
 * Executes one tool call. Errors are returned to the model as data rather than
 * thrown, so a bad argument becomes something it can correct on the next step
 * instead of a failed request.
 */
export async function runTool(
  userId: string,
  name: string,
  args: Record<string, unknown>,
): Promise<ToolOutcome> {
  try {
    switch (name) {
      case 'remember': {
        const title = asString(args.title).trim();
        if (!title) return { result: { error: 'title is required' } };

        const memory = await createMemory(userId, {
          kind: asString(args.kind, 'note'),
          title,
          body: asString(args.body),
          attrs: asAttrs(args.attrs) ?? {},
          source: 'chat',
        });

        return {
          result: { ok: true, id: memory.id, saved: memory.title },
          op: { op: 'remember', id: memory.id, kind: memory.kind, title: memory.title },
        };
      }

      case 'update_memory': {
        const id = asString(args.id);
        if (!id) return { result: { error: 'id is required' } };

        const memory = await updateMemory(userId, id, {
          ...(args.title !== undefined ? { title: asString(args.title) } : {}),
          ...(args.body !== undefined ? { body: asString(args.body) } : {}),
          ...(args.kind !== undefined ? { kind: asString(args.kind) } : {}),
          ...(asAttrs(args.attrs) ? { attrs: asAttrs(args.attrs) } : {}),
        });

        return {
          result: { ok: true, id: memory.id, updated: memory.title },
          op: { op: 'update', id: memory.id, kind: memory.kind, title: memory.title },
        };
      }

      case 'forget': {
        const id = asString(args.id);
        if (!id) return { result: { error: 'id is required' } };

        const existing = await requireMemory(userId, id);
        await archiveMemory(userId, id);

        return {
          result: { ok: true, archived: existing.title },
          op: { op: 'forget', id: existing.id, kind: existing.kind, title: existing.title },
        };
      }

      case 'search_memory': {
        const results = await listMemories(userId, {
          search: asString(args.query),
          includeArchived: args.include_archived === true,
          limit: 40,
        });
        return {
          result: {
            count: results.length,
            memories: results.map((memory) => ({
              id: memory.id,
              kind: memory.kind,
              title: memory.title,
              body: memory.body,
              archived: memory.archived,
            })),
          },
        };
      }

      default:
        return { result: { error: `Unknown tool "${name}"` } };
    }
  } catch (error) {
    return { result: { error: (error as Error).message } };
  }
}
