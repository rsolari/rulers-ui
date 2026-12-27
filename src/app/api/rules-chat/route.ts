import { z } from 'zod';
import { requireAuthenticatedSession } from '@/lib/auth';
import { handleApiError, parseJsonBody } from '@/lib/route-handler';
import { buildSystemPrompt } from '@/lib/rules-chat';
import { RULES_CHAT_MAX_MESSAGES, RULES_CHAT_MAX_MESSAGE_LENGTH, RULES_CHAT_MAX_TOTAL_LENGTH } from '@/lib/rules-chat-limits';

const OPENROUTER_URL = 'https://openrouter.ai/api/v1/chat/completions';
const MODEL = 'google/gemini-2.5-flash';
const MAX_BODY_BYTES = 1024 * 1024;
const UPSTREAM_TIMEOUT_MS = 30_000;
const WINDOW_MS = 60_000;
const REQUESTS_PER_GAME = 12;
const REQUESTS_PER_PROCESS = 120;
let limitWindow = 0;
let requestCount = 0;
const requestsByGame = new Map<string, number>();

const chatRequestSchema = z.strictObject({
  messages: z.array(z.strictObject({
    role: z.enum(['user', 'assistant']),
    content: z.string().trim().min(1).max(RULES_CHAT_MAX_MESSAGE_LENGTH),
  })).min(1).max(RULES_CHAT_MAX_MESSAGES).refine(
    (messages) => messages.at(-1)?.role === 'user',
    'The last message must be from the user',
  ).refine(
    (messages) => messages.reduce((total, message) => total + message.content.length, 0) <= RULES_CHAT_MAX_TOTAL_LENGTH,
    'Conversation exceeds the rules advisor input limit',
  ),
});

export async function POST(request: Request) {
  try {
    const { gameId } = await requireAuthenticatedSession();
    const { messages } = await parseJsonBody(request, chatRequestSchema, MAX_BODY_BYTES);
    const apiKey = process.env.OPENROUTER_API_KEY;
    if (!apiKey) return Response.json({ error: 'Rules advisor is unavailable' }, { status: 503 });

    // Process-local limits for the single Node server; no client-supplied identifiers.
    const window = Math.floor(Date.now() / WINDOW_MS);
    if (window !== limitWindow) {
      limitWindow = window;
      requestCount = 0;
      requestsByGame.clear();
    }
    const gameRequests = requestsByGame.get(gameId) ?? 0;
    if (gameRequests >= REQUESTS_PER_GAME || requestCount >= REQUESTS_PER_PROCESS) {
      return Response.json({ error: 'Rules advisor request limit reached' }, {
        status: 429,
        headers: { 'Retry-After': String(Math.ceil(((window + 1) * WINDOW_MS - Date.now()) / 1000)) },
      });
    }
    requestsByGame.set(gameId, gameRequests + 1);
    requestCount++;

    let systemPrompt: string;
    try {
      systemPrompt = buildSystemPrompt();
    } catch (error) {
      console.error('[rules-chat] Failed to build system prompt', error);
      return Response.json({ error: 'Rules advisor failed to load rules content' }, { status: 500 });
    }
    let upstream: Response;
    try {
      upstream = await fetch(OPENROUTER_URL, {
        method: 'POST',
        headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: MODEL,
          stream: true,
          max_tokens: 1024,
          messages: [{ role: 'system', content: systemPrompt }, ...messages],
        }),
        signal: AbortSignal.any([request.signal, AbortSignal.timeout(UPSTREAM_TIMEOUT_MS)]),
      });
    } catch {
      return Response.json({ error: 'Rules advisor service error' }, { status: 502 });
    }

    if (!upstream.ok || !upstream.body) {
      console.error('[rules-chat] OpenRouter request failed', { status: upstream.status });
      await upstream.body?.cancel();
      return Response.json({ error: 'Rules advisor service error' }, { status: 502 });
    }

    const decoder = new TextDecoder();
    const encoder = new TextEncoder();
    let pending = '';
    let data: string[] = [];
    function emitEvent(controller: TransformStreamDefaultController<Uint8Array>) {
      if (data.length === 0) return false;
      const event = data.join('\n');
      data = [];
      if (event === '[DONE]') {
        controller.terminate();
        return true;
      }
      const chunk = JSON.parse(event);
      if (chunk.error) throw new Error('Rules advisor service error');
      const text = chunk.choices?.[0]?.delta?.content;
      if (typeof text === 'string' && text) controller.enqueue(encoder.encode(text));
      return false;
    }

    const body = upstream.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        pending += decoder.decode(chunk, { stream: true });
        const lines = pending.split(/\r?\n/);
        pending = lines.pop() ?? '';
        for (const line of lines) {
          if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''));
          else if (line === '' && emitEvent(controller)) return;
        }
      },
      flush(controller) {
        pending += decoder.decode();
        if (pending.startsWith('data:')) data.push(pending.slice(5).replace(/^ /, '').trimEnd());
        emitEvent(controller);
      },
    }));

    return new Response(body, {
      headers: {
        'Content-Type': 'text/plain; charset=utf-8',
        'Cache-Control': 'no-store',
      },
    });
  } catch (error) {
    return handleApiError(error);
  }
}
