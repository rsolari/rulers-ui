import { joinGame } from '@/lib/join-game';

export async function POST(request: Request) {
  return joinGame(request);
}
