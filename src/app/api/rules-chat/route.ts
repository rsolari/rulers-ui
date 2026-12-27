import { z } from 'zod';
import { resolveSessionFromCookies } from '@/lib/auth';
import { buildSystemPrompt } from '@/lib/rules-chat';

const OPENROUTER_URL = 'https://openrouter.ai/api/v1/chat/completions';
const MODEL = 'google/gemini-2.5-flash';
const MAX_TURNS = 40;
const MAX_TOTAL_CHARS = 24_000;
const UPSTREAM_TIMEOUT_MS = 30_000;

const ChatMessageSchema = z.object({
  role: z.enum(['user', 'assistant']),
  content: z.string().trim().min(1).max(4000),
});

const RulesChatRequestSchema = z.object({
  messages: z.array(ChatMessageSchema).min(1).max(60).refine(
    (messages) => messages.slice(-MAX_TURNS).reduce((total, message) => total + message.content.length, 0) <= MAX_TOTAL_CHARS,
    'Conversation exceeds the rules advisor input limit',
  ),
});

export async function POST(request: Request) {
  const session = await resolveSessionFromCookies();
  if (session.role !== 'gm' && session.role !== 'player') {
    return Response.json({ error: 'Authentication required' }, { status: 401 });
  }

  const apiKey = process.env.OPENROUTER_API_KEY;
  if (!apiKey) {
    return Response.json({ error: 'OPENROUTER_API_KEY is not configured' }, { status: 500 });
  }

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return Response.json({ error: 'Invalid JSON' }, { status: 400 });
  }

  const parsed = RulesChatRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    return Response.json({ error: 'Invalid request body' }, { status: 400 });
  }

  const trimmed = parsed.data.messages.slice(-MAX_TURNS);
  let systemPrompt: string;
  try {
    systemPrompt = buildSystemPrompt();
  } catch (error) {
    console.error('[rules-chat] Failed to build system prompt', error);
    return Response.json({ error: 'Rules advisor failed to load rules content' }, { status: 500 });
  }

  let openRouterResponse: Response;
  try {
    openRouterResponse = await fetch(OPENROUTER_URL, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: MODEL,
        stream: true,
        max_tokens: 1024,
        messages: [
          { role: 'system', content: systemPrompt },
          ...trimmed,
        ],
      }),
      signal: AbortSignal.any([request.signal, AbortSignal.timeout(UPSTREAM_TIMEOUT_MS)]),
    });
  } catch (error) {
    console.error('[rules-chat] OpenRouter request failed', error);
    return Response.json({ error: 'Rules advisor provider is unavailable' }, { status: 502 });
  }

  if (!openRouterResponse.ok || !openRouterResponse.body) {
    console.error('[rules-chat] OpenRouter request failed', { status: openRouterResponse.status });
    await openRouterResponse.body?.cancel();
    return Response.json({ error: 'Rules advisor service error' }, { status: 502 });
  }

  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  let buffer = '';

  const processLine = (
    rawLine: string,
    controller: TransformStreamDefaultController<Uint8Array>,
  ) => {
    const line = rawLine.trimEnd();
    if (!line.startsWith('data: ')) return;
    const data = line.slice(6);
    if (data === '[DONE]') return;

    try {
      const parsedChunk = JSON.parse(data);
      const text = parsedChunk.choices?.[0]?.delta?.content;
      if (typeof text === 'string' && text.length > 0) {
        controller.enqueue(encoder.encode(text));
      }
    } catch {
      // skip malformed SSE chunks
    }
  };

  const readable = openRouterResponse.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      buffer += decoder.decode(chunk, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const line of lines) processLine(line, controller);
    },
    flush(controller) {
      processLine(buffer + decoder.decode(), controller);
    },
  }));

  return new Response(readable, {
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'no-cache',
    },
  });
}
