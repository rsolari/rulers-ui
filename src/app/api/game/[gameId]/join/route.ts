import { joinGame } from '@/lib/join-game';

export async function POST(
  request: Request,
  { params }: { params: Promise<{ gameId: string }> },
) {
  const { gameId } = await params;
  return joinGame(request, gameId);
}
