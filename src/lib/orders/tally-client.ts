import { authFetch } from '../auth/client';
import { parseTally, type Tally } from './tally';

/** `GET /api/tally`: tacos sent station-wide since the start of today. */
export async function fetchTally(
  signal?: AbortSignal,
  send: typeof fetch = (input, init) => authFetch(input, init),
): Promise<Tally> {
  const response = await send('/api/tally', {
    cache: 'no-store',
    signal: signal
      ? AbortSignal.any([signal, AbortSignal.timeout(5000)])
      : AbortSignal.timeout(5000),
  });
  if (!response.ok) throw new Error('Taco tally unavailable.');
  return parseTally(await response.json());
}
