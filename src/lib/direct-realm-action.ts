import { eq } from 'drizzle-orm';
import { db, type Transaction } from '@/db';
import { games } from '@/db/schema';
import { AuthError } from '@/lib/auth';

type DirectAction = 'build' | 'recruit' | 'constructShip' | 'upgrade';

// The caller must first authorize access to the affected realm.
export function runDirectRealmAction<T>(
  gameId: string,
  session: { role: 'gm' | 'player' | null },
  action: DirectAction,
  mutate: (tx: Transaction, isGm: boolean) => T,
): T {
  const isGm = session.role === 'gm';
  return db.transaction((tx) => {
    if (!isGm) {
      const game = tx.select({ initState: games.initState }).from(games).where(eq(games.id, gameId)).get();
      if (!game) throw new AuthError('Game not found', 404);
      if (game.initState === 'active') {
        throw new AuthError(action === 'upgrade'
          ? 'Only the GM may upgrade buildings during active play'
          : 'Use Turn Actions in the Turn Report during active play', 403);
      }
      if (game.initState !== 'parallel_final_setup' && game.initState !== 'ready_to_start') {
        throw new AuthError('Direct player orders are only available during realm setup', 403);
      }
    }
    return mutate(tx, isGm);
  });
}
