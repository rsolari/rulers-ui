// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthError, requireAuthenticatedSession } from '@/lib/auth';
import type * as AuthModule from '@/lib/auth';
import { POST } from './route';

vi.mock('@/lib/auth', async (importOriginal) => ({
  ...await importOriginal<typeof AuthModule>(),
  requireAuthenticatedSession: vi.fn(),
}));
import { buildSystemPrompt } from '@/lib/rules-chat';

vi.mock('@/lib/rules-chat', () => ({ buildSystemPrompt: vi.fn(() => 'Game rules') }));

const upstream = vi.fn<typeof fetch>();
const request = (body: string) => new Request('http://localhost/api/rules-chat', { method: 'POST', body });
const question = JSON.stringify({ messages: [{ role: 'user', content: 'How does trade work?' }] });

function mockGame(gameId: string) {
  vi.mocked(requireAuthenticatedSession).mockResolvedValue({
    role: 'gm', gameId, realmId: null, initState: 'active', gmSetupState: 'ready',
    playerSetupState: null, displayName: null, territoryId: null, claimCode: null,
  });
}

describe('rules advisor API', () => {
  beforeEach(() => {
    upstream.mockReset();
    vi.stubGlobal('fetch', upstream);
    vi.stubEnv('OPENROUTER_API_KEY', 'test-key');
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('requires membership and validates the request before calling the provider', async () => {
    vi.mocked(requireAuthenticatedSession).mockRejectedValueOnce(new AuthError('Authentication required', 401));
    expect((await POST(request(question))).status).toBe(401);
    mockGame('validation');
    expect((await POST(request('{'))).status).toBe(400);
    expect((await POST(request(JSON.stringify({ messages: [{ role: 'tool', content: 'Question' }] })))).status).toBe(400);
    expect((await POST(request(' '.repeat(1024 * 1024 + 1)))).status).toBe(413);
    const longHistory = Array.from({ length: 7 }, (_, i) => ({
      role: i % 2 === 0 ? 'user' : 'assistant', content: 'a'.repeat(4_000),
    }));
    expect((await POST(request(JSON.stringify({ messages: longHistory })))).status).toBe(400);
    expect(upstream).not.toHaveBeenCalled();
  });

  it('streams split UTF-8 and SSE frames as text and stops at the end marker', async () => {
    mockGame('stream');
    const encoder = new TextEncoder();
    const textFrame = 'data: {"choices":[{"delta":{"content":"Café "}}]}\r\n\r\n';
    const bytes = encoder.encode(textFrame);
    const split = bytes.indexOf(0xc3) + 1;
    upstream.mockResolvedValue(new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(bytes.slice(0, split));
        controller.enqueue(bytes.slice(split, bytes.length - 1));
        controller.enqueue(bytes.slice(-1));
        controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"trade"}}]}\n\n'));
        controller.enqueue(encoder.encode('data: [DONE]\n\n'));
        controller.close();
      },
    })));

    const response = await POST(request(question));
    expect(response.status).toBe(200);
    await expect(response.text()).resolves.toBe('Café trade');
  });

  it('reports a rulebook loading failure without contacting the provider', async () => {
    mockGame('missing-rules');
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.mocked(buildSystemPrompt).mockImplementationOnce(() => { throw new Error('Missing rulebook'); });
    const response = await POST(request(question));
    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toEqual({ error: 'Rules advisor failed to load rules content' });
    expect(upstream).not.toHaveBeenCalled();
  });

  it('limits provider calls per game without returning upstream error bodies', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(120_000);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    mockGame('quota');
    for (let i = 0; i < 12; i++) {
      upstream.mockResolvedValueOnce(new Response('provider diagnostics', { status: 500 }));
      const response = await POST(request(question));
      expect(response.status).toBe(502);
      await expect(response.json()).resolves.toEqual({ error: 'Rules advisor service error' });
    }
    const response = await POST(request(question));
    expect(response.status).toBe(429);
    expect(response.headers.get('Retry-After')).toBe('60');
    expect(upstream).toHaveBeenCalledTimes(12);
  });
});
