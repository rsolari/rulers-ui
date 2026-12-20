import { describe, it, expect, vi, afterEach } from 'vitest';
import { generateGameCode } from './auth';

describe('generateGameCode', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('returns a string of length 6', () => {
    expect(generateGameCode()).toHaveLength(6);
  });

  it('only contains safe charset characters (A-H, J-N, P-Z, 2-9)', () => {
    const safeChars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    // Run multiple times to increase confidence
    for (let i = 0; i < 50; i++) {
      const code = generateGameCode();
      for (const ch of code) {
        expect(safeChars).toContain(ch);
      }
    }
  });

  it('excludes ambiguous characters (I, O, 0, 1)', () => {
    for (let i = 0; i < 100; i++) {
      const code = generateGameCode();
      expect(code).not.toMatch(/[IO01]/);
    }
  });

  it('generates distinct codes across repeated calls', () => {
    const codes = new Set(Array.from({ length: 20 }, () => generateGameCode()));
    expect(codes.size).toBeGreaterThan(1);
  });
});
