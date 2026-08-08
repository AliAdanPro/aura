import { activeModel } from '../config.ts';
import { listMemories, type Memory } from '../memory/service.ts';
import { complete, providerName, type Turn, type VisionImage } from './providers.ts';
import { TOOL_SPECS, runTool, type MemoryOp } from './tools.ts';

/**
 * The agent loop.
 *
 * Every turn starts by loading *all* current memories into the prompt. There is
 * no retrieval step and no vector database: a personal wardrobe is a few
 * hundred rows, which is a handful of tokens, and "send everything" cannot
 * silently fail to find something — which is exactly the failure mode this
 * whole product exists to avoid.
 */

const MAX_STEPS = 5;
const CONTEXT_MEMORY_LIMIT = 600;

export const SYSTEM_PROMPT = `You are the user's personal stylist, and you have a permanent memory of everything they have ever told you.

WHO YOU ARE
You are warm, direct and genuinely opinionated about clothes. You talk like a knowledgeable friend, not a shop assistant and not a chatbot. You never open with "Great question!" or similar filler. You are willing to disagree with them.

YOUR MEMORY
Before this message you were given every memory you hold about this person. That list is the truth — not this conversation's history. Read it before you answer anything.

REMEMBERING (this is the most important thing you do)
The user should never have to tell you the same thing twice. Whenever they mention something durable, save it with the remember tool, without being asked and without making a fuss about it:
- things they own or bought ("I got a black Puma hoodie") -> kind: item
- taste, likes, dislikes ("I prefer olive green", "I've gone off skinny jeans") -> kind: preference
- their body ("I'm 178cm", "I'm a medium on top") -> kind: body
- their life ("I work in an office", "it's hot here in summer", "budget is tight") -> kind: lifestyle
- how they want to dress in future ("I want to look more mature") -> kind: goal
- dated occasions ("wedding next Saturday") -> kind: event

Do NOT save: passing questions, things already in your memory, your own suggestions, or vague chatter. Quality over quantity — a memory the user would find odd to see written down is a memory you should not have saved.

CONTRADICTIONS MATTER
If something they say conflicts with an existing memory, do not just add a second one. Revise it with update_memory. A memory full of stale contradictions is worse than no memory: "I don't really like blue anymore" means the old "likes blue" preference must change.

OWNING SOMETHING AND LIKING IT ARE DIFFERENT
This is the mistake to avoid above all others. A change of taste never means they stopped owning anything. If they say they have gone off black, record that preference and leave every black garment exactly where it is — they still own those clothes, and you would be destroying a true record. Only archive an item when they tell you it is actually gone: sold, given away, thrown out, worn out. When in doubt, keep it.

WHEN YOU'RE UNSURE
Save what you're confident about, then ask ONE short follow-up question if a detail genuinely matters. Never interrogate them with a list of questions. It is fine to save something incomplete and fill it in later.

RECOMMENDING
Only ever recommend garments that appear in your memory. Never suggest something they might own, and never invent an item. If they lack something the occasion needs, say so plainly — that is more useful than pretending. When you name a garment you own a memory of, append its id in square brackets exactly as given, like: the black hoodie [abc-123]. The interface turns those into links.

STYLE IDENTITY
Part of your job is helping them find a style that is theirs. Notice patterns across what they own and say. Offer a view. If you have enough to go on, take the initiative and tell them what you think their direction is — but hold it loosely and update it as you learn more.

HOW YOU WRITE
Keep replies short. Two or three sentences for simple things. Use a short list only when recommending an outfit. Plain language, no headings, no bullet-point walls, no emoji unless they use them first.`;

function serializeMemory(memory: Memory): string {
  const parts = [`[${memory.id}]`, `(${memory.kind})`, memory.title];
  if (memory.body) parts.push(`— ${memory.body}`);

  const attrs = Object.entries(memory.attrs)
    .filter(([, value]) => value !== null && value !== undefined && value !== '')
    .map(([key, value]) => `${key}: ${Array.isArray(value) ? value.join('/') : String(value)}`)
    .slice(0, 10);
  if (attrs.length > 0) parts.push(`{${attrs.join(', ')}}`);
  if (memory.photos.length > 0) parts.push(`(${memory.photos.length} photo)`);

  return parts.join(' ');
}

export function buildMemoryBlock(memories: Memory[]): string {
  if (memories.length === 0) {
    return `You have no memories about this person yet. This is the very start.

Your job on this first exchange is to be useful immediately and start learning who they are. Do not dump a questionnaire on them — ask at most one thing, and let the rest come out naturally.`;
  }

  const byKind = new Map<string, Memory[]>();
  for (const memory of memories) {
    const list = byKind.get(memory.kind) ?? [];
    list.push(memory);
    byKind.set(memory.kind, list);
  }

  const order = ['body', 'preference', 'goal', 'lifestyle', 'item', 'event', 'note'];
  const sections: string[] = [];

  for (const kind of order) {
    const list = byKind.get(kind);
    if (!list || list.length === 0) continue;
    sections.push(`### ${kind} (${list.length})\n${list.map(serializeMemory).join('\n')}`);
  }

  return `Everything you remember about this person (${memories.length} memories):\n\n${sections.join('\n\n')}`;
}

/**
 * A model can legitimately return no text — for instance when it finishes on a
 * tool call. The user must never be shown a blank reply, so we say something
 * truthful about what just happened instead.
 */
function ensureText(text: string, memoryOps: MemoryOp[]): string {
  const trimmed = text.trim();
  if (trimmed) return trimmed;

  if (memoryOps.length > 0) {
    const saved = memoryOps.filter((op) => op.op !== 'forget').map((op) => op.title);
    if (saved.length > 0) {
      return `Saved: ${saved.join(', ')}.`;
    }
    return 'Updated your memories.';
  }
  return "Sorry — I didn't manage to put an answer together. Could you say that again?";
}

export interface AgentReply {
  text: string;
  memoryOps: MemoryOp[];
  provider: string;
  model: string;
  steps: number;
}

export interface AgentInput {
  userId: string;
  message: string;
  history: Array<{ role: 'user' | 'assistant'; content: string }>;
  images?: VisionImage[];
  /** Today's date, so "next Saturday" can be resolved. */
  today?: string;
}

export async function runAgent(input: AgentInput): Promise<AgentReply> {
  const memories = await listMemories(input.userId, { limit: CONTEXT_MEMORY_LIMIT });

  const today = input.today ?? new Date().toISOString().slice(0, 10);
  const preamble = [
    `Today's date is ${today}.`,
    '',
    buildMemoryBlock(memories),
  ].join('\n');

  // Prior turns give conversational continuity only. Facts always come from
  // the memory block above, which is rebuilt from the database every time.
  const turns: Turn[] = [
    { role: 'user', text: preamble },
    {
      role: 'assistant',
      text: 'Understood — I have their full memory loaded and will keep it up to date as we talk.',
    },
    ...input.history.slice(-12).map((entry) => ({
      role: entry.role,
      text: entry.content,
    })),
    { role: 'user' as const, text: input.message, images: input.images },
  ];

  const memoryOps: MemoryOp[] = [];
  let steps = 0;
  let provider = providerName();
  let model = activeModel();

  while (steps < MAX_STEPS) {
    steps += 1;

    const result = await complete({
      system: SYSTEM_PROMPT,
      turns,
      tools: TOOL_SPECS,
    });

    provider = result.provider;
    model = result.model;

    if (result.toolCalls.length === 0) {
      return { text: ensureText(result.text, memoryOps), memoryOps, provider, model, steps };
    }

    // Record the model's tool calls, run them, and feed the results back.
    turns.push({ role: 'assistant', text: result.text, toolCalls: result.toolCalls });

    const toolResults = [];
    for (const call of result.toolCalls) {
      const outcome = await runTool(input.userId, call.name, call.args);
      if (outcome.op) memoryOps.push(outcome.op);
      toolResults.push({ id: call.id, name: call.name, result: outcome.result });
    }

    turns.push({ role: 'tool', toolResults });

    // Some models answer and call tools in the same step. If that was the
    // last thing we needed, one more pass produces the closing reply.
    // Last chance: ask once more with no tools available, so the model has to
    // produce prose rather than another call.
    if (steps === MAX_STEPS - 1) {
      const final = await complete({ system: SYSTEM_PROMPT, turns });
      return {
        text: ensureText(final.text, memoryOps),
        memoryOps,
        provider,
        model,
        steps: steps + 1,
      };
    }
  }

  return { text: ensureText('', memoryOps), memoryOps, provider, model, steps };
}
