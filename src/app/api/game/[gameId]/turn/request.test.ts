import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { parseOptionalTurnBody } from './request';

describe('parseOptionalTurnBody', () => {
  const schema = z.object({ realmId: z.string().optional() });

  it('accepts an empty POST body as an empty object', async () => {
    const request = new Request('http://localhost/api/game/game-1/turn/submit', { method: 'POST' });

    await expect(parseOptionalTurnBody(request, schema)).resolves.toEqual({});
  });

  it('accepts an explicit JSON body', async () => {
    const request = new Request('http://localhost/api/game/game-1/turn/submit', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ realmId: 'realm-1' }),
    });

    await expect(parseOptionalTurnBody(request, schema)).resolves.toEqual({ realmId: 'realm-1' });
  });
});
