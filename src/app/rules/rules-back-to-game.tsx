'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';

interface SessionSummary {
  role: 'gm' | 'player' | null;
  gameId: string | null;
}

export function RulesBackToGame() {
  const [session, setSession] = useState<SessionSummary | null>(null);

  useEffect(() => {
    let cancelled = false;

    fetch('/api/auth/session', { cache: 'no-store' })
      .then((response) => (response.ok ? response.json() : null))
      .then((data: SessionSummary | null) => {
        if (!cancelled) setSession(data);
      })
      .catch(() => {
        if (!cancelled) setSession(null);
      });

    return () => {
      cancelled = true;
    };
  }, []);

  if (!session?.role || !session.gameId) return null;

  return (
    <Link
      href={`/game/${session.gameId}`}
      className="text-ink-400 hover:text-ink-600 transition-colors font-semibold"
    >
      Back to Game
    </Link>
  );
}
