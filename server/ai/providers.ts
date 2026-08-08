import { config } from '../config.ts';
import { HttpError } from '../http/http.ts';

/**
 * Provider abstraction.
 *
 * The assistant needs *tool calling* — that's how it writes memories — so every
 * adapter here has to translate one internal shape into three different
 * function-calling dialects. Gemini is the default because its free tier makes
 * the whole project free to run.
 *
 * `setFetch` exists so the test suite can drive the full agent loop, including
 * multi-step tool use, without a network or an API key.
 */

export interface ToolSpec {
  name: string;
  description: string;
  /** JSON Schema for the arguments. */
  parameters: Record<string, unknown>;
}

export interface ToolCall {
  id: string;
  name: string;
  args: Record<string, unknown>;
}

export interface ToolResult {
  id: string;
  name: string;
  result: unknown;
}

export interface Turn {
  role: 'user' | 'assistant' | 'tool';
  text?: string;
  toolCalls?: ToolCall[];
  toolResults?: ToolResult[];
  images?: VisionImage[];
}

export interface VisionImage {
  mime: string;
  base64: string;
}

export interface CompletionRequest {
  system: string;
  turns: Turn[];
  tools?: ToolSpec[];
  maxTokens?: number;
}

export interface CompletionResult {
  text: string;
  toolCalls: ToolCall[];
  provider: string;
  model: string;
}

type FetchLike = typeof fetch;
let activeFetch: FetchLike = fetch;

export function setFetch(replacement: FetchLike | null): void {
  activeFetch = replacement ?? fetch;
}

const TIMEOUT_MS = 90_000;

/**
 * One message can cost two model calls (decide + reply), so a burst of typing
 * can clip the free tier's per-minute cap. A single short retry smooths that
 * over; anything worse is genuinely worth telling the user about.
 */
async function postJson(
  url: string,
  headers: Record<string, string>,
  body: unknown,
  attempt = 0,
): Promise<Record<string, unknown>> {
  try {
    return await postJsonOnce(url, headers, body);
  } catch (error) {
    const rateLimited = error instanceof HttpError && error.status === 429;
    if (rateLimited && attempt === 0) {
      await new Promise((resolve) => setTimeout(resolve, 6000));
      return postJson(url, headers, body, attempt + 1);
    }
    throw error;
  }
}

async function postJsonOnce(
  url: string,
  headers: Record<string, string>,
  body: unknown,
): Promise<Record<string, unknown>> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);

  try {
    const response = await activeFetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
      signal: controller.signal,
    });

    const text = await response.text();
    if (!response.ok) {
      let detail = text.slice(0, 400);
      try {
        const parsed = JSON.parse(text) as { error?: { message?: string } };
        if (parsed.error?.message) detail = parsed.error.message;
      } catch {
        // keep the raw body
      }
      // 401/403 almost always means a bad key, which is worth saying plainly.
      if (response.status === 401 || response.status === 403) {
        throw new HttpError(502, `The AI provider rejected the API key: ${detail}`);
      }
      if (response.status === 429) {
        // Google's own wording ("quota exceeded, check your billing details")
        // reads like a bill is coming, which is not true on the free tier.
        // Per-minute and per-day caps need completely different advice, so
        // work out which one was hit.
        const daily = /per ?day|PerDay|daily/i.test(text);
        throw new HttpError(
          429,
          daily
            ? "You've used up today's free allowance from Google. It resets every 24 hours, and there is nothing to pay. Nothing you told it was lost."
            : "That's the free tier's per-minute limit — you're sending faster than Google allows. Wait a minute and send it again. Nothing was lost, and there is nothing to pay.",
        );
      }
      throw new HttpError(502, `AI provider error (${response.status}): ${detail}`);
    }
    return JSON.parse(text) as Record<string, unknown>;
  } catch (error) {
    if (error instanceof HttpError) throw error;
    if (error instanceof Error && error.name === 'AbortError') {
      throw new HttpError(504, 'The AI provider timed out.');
    }
    throw new HttpError(502, `Could not reach the AI provider: ${(error as Error).message}`);
  } finally {
    clearTimeout(timer);
  }
}

let callCounter = 0;
const nextCallId = () => `call_${++callCounter}`;

// ------------------------------------------------------------------- Gemini

function geminiContents(turns: Turn[]): Array<Record<string, unknown>> {
  const contents: Array<Record<string, unknown>> = [];

  for (const turn of turns) {
    if (turn.role === 'tool') {
      contents.push({
        role: 'user',
        parts: (turn.toolResults ?? []).map((result) => ({
          functionResponse: {
            name: result.name,
            response: { result: result.result },
          },
        })),
      });
      continue;
    }

    const parts: Array<Record<string, unknown>> = [];
    for (const image of turn.images ?? []) {
      parts.push({ inline_data: { mime_type: image.mime, data: image.base64 } });
    }
    if (turn.text) parts.push({ text: turn.text });
    for (const call of turn.toolCalls ?? []) {
      parts.push({ functionCall: { name: call.name, args: call.args } });
    }
    if (parts.length === 0) parts.push({ text: '' });

    contents.push({ role: turn.role === 'assistant' ? 'model' : 'user', parts });
  }

  return contents;
}

async function callGemini(request: CompletionRequest): Promise<CompletionResult> {
  const { geminiKey, geminiModel, maxOutputTokens } = config.ai;

  const body: Record<string, unknown> = {
    contents: geminiContents(request.turns),
    systemInstruction: { parts: [{ text: request.system }] },
    generationConfig: { maxOutputTokens: request.maxTokens ?? maxOutputTokens },
  };

  if (request.tools?.length) {
    body.tools = [
      {
        functionDeclarations: request.tools.map((tool) => ({
          name: tool.name,
          description: tool.description,
          parameters: tool.parameters,
        })),
      },
    ];
  }

  const payload = (await postJson(
    `https://generativelanguage.googleapis.com/v1beta/models/${geminiModel}:generateContent`,
    { 'x-goog-api-key': geminiKey },
    body,
  )) as {
    candidates?: Array<{
      content?: { parts?: Array<{ text?: string; functionCall?: { name: string; args?: Record<string, unknown> } }> };
    }>;
  };

  const parts = payload.candidates?.[0]?.content?.parts ?? [];
  const text = parts.map((part) => part.text ?? '').join('').trim();
  const toolCalls: ToolCall[] = parts
    .filter((part) => part.functionCall)
    .map((part) => ({
      id: nextCallId(),
      name: part.functionCall!.name,
      args: part.functionCall!.args ?? {},
    }));

  return { text, toolCalls, provider: 'gemini', model: geminiModel };
}

// ---------------------------------------------------------------- Anthropic

async function callAnthropic(request: CompletionRequest): Promise<CompletionResult> {
  const { anthropicKey, anthropicModel, maxOutputTokens } = config.ai;

  const messages: Array<Record<string, unknown>> = [];
  for (const turn of request.turns) {
    if (turn.role === 'tool') {
      messages.push({
        role: 'user',
        content: (turn.toolResults ?? []).map((result) => ({
          type: 'tool_result',
          tool_use_id: result.id,
          content: JSON.stringify(result.result),
        })),
      });
      continue;
    }

    const content: Array<Record<string, unknown>> = [];
    for (const image of turn.images ?? []) {
      content.push({
        type: 'image',
        source: { type: 'base64', media_type: image.mime, data: image.base64 },
      });
    }
    if (turn.text) content.push({ type: 'text', text: turn.text });
    for (const call of turn.toolCalls ?? []) {
      content.push({ type: 'tool_use', id: call.id, name: call.name, input: call.args });
    }
    if (content.length === 0) continue;

    messages.push({ role: turn.role === 'assistant' ? 'assistant' : 'user', content });
  }

  const body: Record<string, unknown> = {
    model: anthropicModel,
    max_tokens: request.maxTokens ?? maxOutputTokens,
    system: request.system,
    messages,
  };
  if (request.tools?.length) {
    body.tools = request.tools.map((tool) => ({
      name: tool.name,
      description: tool.description,
      input_schema: tool.parameters,
    }));
  }

  const payload = (await postJson(
    'https://api.anthropic.com/v1/messages',
    { 'x-api-key': anthropicKey, 'anthropic-version': '2023-06-01' },
    body,
  )) as {
    content?: Array<{ type: string; text?: string; id?: string; name?: string; input?: Record<string, unknown> }>;
  };

  const blocks = payload.content ?? [];
  return {
    text: blocks.filter((b) => b.type === 'text').map((b) => b.text ?? '').join('\n').trim(),
    toolCalls: blocks
      .filter((b) => b.type === 'tool_use')
      .map((b) => ({ id: b.id ?? nextCallId(), name: b.name ?? '', args: b.input ?? {} })),
    provider: 'anthropic',
    model: anthropicModel,
  };
}

// ------------------------------------------------------------------- OpenAI

async function callOpenAI(request: CompletionRequest): Promise<CompletionResult> {
  const { openaiKey, openaiModel, maxOutputTokens } = config.ai;

  const messages: Array<Record<string, unknown>> = [{ role: 'system', content: request.system }];

  for (const turn of request.turns) {
    if (turn.role === 'tool') {
      for (const result of turn.toolResults ?? []) {
        messages.push({
          role: 'tool',
          tool_call_id: result.id,
          content: JSON.stringify(result.result),
        });
      }
      continue;
    }

    if (turn.role === 'assistant') {
      messages.push({
        role: 'assistant',
        content: turn.text ?? '',
        ...(turn.toolCalls?.length
          ? {
              tool_calls: turn.toolCalls.map((call) => ({
                id: call.id,
                type: 'function',
                function: { name: call.name, arguments: JSON.stringify(call.args) },
              })),
            }
          : {}),
      });
      continue;
    }

    if (turn.images?.length) {
      messages.push({
        role: 'user',
        content: [
          { type: 'text', text: turn.text ?? '' },
          ...turn.images.map((image) => ({
            type: 'image_url',
            image_url: { url: `data:${image.mime};base64,${image.base64}` },
          })),
        ],
      });
    } else {
      messages.push({ role: 'user', content: turn.text ?? '' });
    }
  }

  const body: Record<string, unknown> = {
    model: openaiModel,
    messages,
    max_completion_tokens: request.maxTokens ?? maxOutputTokens,
  };
  if (request.tools?.length) {
    body.tools = request.tools.map((tool) => ({
      type: 'function',
      function: { name: tool.name, description: tool.description, parameters: tool.parameters },
    }));
  }

  const payload = (await postJson(
    'https://api.openai.com/v1/chat/completions',
    { authorization: `Bearer ${openaiKey}` },
    body,
  )) as {
    choices?: Array<{
      message?: {
        content?: string;
        tool_calls?: Array<{ id: string; function: { name: string; arguments: string } }>;
      };
    }>;
  };

  const message = payload.choices?.[0]?.message;
  return {
    text: (message?.content ?? '').trim(),
    toolCalls: (message?.tool_calls ?? []).map((call) => {
      let args: Record<string, unknown> = {};
      try {
        args = JSON.parse(call.function.arguments || '{}') as Record<string, unknown>;
      } catch {
        args = {};
      }
      return { id: call.id, name: call.function.name, args };
    }),
    provider: 'openai',
    model: openaiModel,
  };
}

export function providerAvailable(): boolean {
  return config.ai.provider !== 'none';
}

export function providerName(): string {
  return config.ai.provider;
}

export async function complete(request: CompletionRequest): Promise<CompletionResult> {
  switch (config.ai.provider) {
    case 'gemini':
      return callGemini(request);
    case 'anthropic':
      return callAnthropic(request);
    case 'openai':
      return callOpenAI(request);
    default:
      throw new HttpError(
        503,
        'No AI key is configured yet. Add GEMINI_API_KEY to your .env file — it is free.',
      );
  }
}
