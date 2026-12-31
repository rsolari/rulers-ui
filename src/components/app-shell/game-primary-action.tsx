'use client';

import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import type { GameShellDto } from '@/types/shell';

interface GamePrimaryActionProps {
  shell: GameShellDto;
  onRefresh: () => Promise<void>;
}

export function GamePrimaryAction({ shell, onRefresh }: GamePrimaryActionProps) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState('');
  const { game, session, activeRealmId, setup } = shell;
  const gameBase = `/game/${game.id}`;
  const currentTab = searchParams.get('tab');

  async function startGame() {
    setStarting(true);
    setError('');

    try {
      const response = await fetch(`/api/game/${game.id}/start`, { method: 'POST' });
      if (!response.ok) {
        const body = await response.json().catch(() => null);
        setError(body?.error ?? 'Failed to start the game');
        return;
      }

      await onRefresh();
      router.push(`/game/${game.id}/gm`);
      router.refresh();
    } finally {
      setStarting(false);
    }
  }

  if (session.role === 'gm' && activeRealmId) {
    if (pathname === `${gameBase}/gm`) return null;
    return <LinkButton href={`${gameBase}/gm`} label="Return to GM View" />;
  }

  if (session.role === 'gm') {
    if (game.initState === 'gm_world_setup') {
      if (pathname === `${gameBase}/setup`) return null;
      return <LinkButton href={`${gameBase}/setup`} label="Continue World Setup" />;
    }

    if (setup?.canStartGame && game.initState !== 'active' && game.initState !== 'completed') {
      return (
        <div className="flex min-w-0 flex-col gap-1 sm:items-end">
          <Button className="w-full sm:w-auto" variant="accent" onClick={() => void startGame()} disabled={starting}>
            {starting ? 'Starting...' : 'Start Game'}
          </Button>
          {error && <p className="max-w-56 text-right text-xs font-semibold text-red-500">{error}</p>}
        </div>
      );
    }

    if (game.initState !== 'active' && game.initState !== 'completed') {
      if (pathname === `${gameBase}/gm/realm-slots`) return null;
      return <LinkButton href={`${gameBase}/gm/realm-slots`} label="Manage Realm Slots" />;
    }

    if (pathname === `${gameBase}/gm` && currentTab === 'turns') return null;
    return <LinkButton href={`${gameBase}/gm?tab=turns#turn-review`} label="Review Turns" />;
  }

  if (session.role === 'player') {
    if (!activeRealmId) {
      if (pathname === `${gameBase}/create-realm`) return null;
      return <LinkButton href={`${gameBase}/create-realm`} label="Create Realm" />;
    }

    if (game.initState === 'active') {
      if (pathname === `${gameBase}/realm/report`) return null;
      return <LinkButton href={`${gameBase}/realm/report`} label="Turn Report" />;
    }

    if (game.initState === 'completed') {
      if (pathname === `${gameBase}/realm`) return null;
      return <LinkButton href={`${gameBase}/realm`} label="View Realm" />;
    }

    if (pathname === `${gameBase}/realm`) return null;
    return <LinkButton href={`${gameBase}/realm`} label="Setup Checklist" />;
  }

  return null;
}

function LinkButton({ href, label }: { href: string; label: string }) {
  return (
    <Link href={href} className="w-full sm:w-auto">
      <Button className="w-full sm:w-auto" variant="accent">{label}</Button>
    </Link>
  );
}
