/**
 * Keeps the app within the public Nominatim usage policy: at most one request a second
 * across all users, and no repeat of a search already made.
 * State is per process, so running more than one replica needs a shared limiter.
 * https://operations.osmfoundation.org/policies/nominatim/
 */

const MIN_GAP_MS = 1100;
const MAX_WAITING = 8;
const MAX_CACHED = 5000;

const cache = new Map<string, Promise<unknown>>();
let nextStart = 0;
let waiting = 0;

async function takeTurn(): Promise<void> {
  if (waiting >= MAX_WAITING) {
    throw new Error('Place lookup is busy. Try again in a few seconds, or give latitude, longitude and timezone instead');
  }
  const start = Math.max(Date.now(), nextStart);
  nextStart = start + MIN_GAP_MS;
  waiting++;
  try {
    await new Promise((resolve) => { setTimeout(resolve, start - Date.now()); });
  } finally {
    waiting--;
  }
}

/** Run a search, sharing the result with identical searches. Failures are not remembered. */
export function cachedSearch<T>(key: string, search: () => Promise<T>): Promise<T> {
  const found = cache.get(key);
  if (found) {
    cache.delete(key); // Re-insert, so the least recently used entry is dropped first.
    cache.set(key, found);
    return found as Promise<T>;
  }
  const result = takeTurn().then(search);
  cache.set(key, result);
  result.catch(() => { if (cache.get(key) === result) cache.delete(key); });
  if (cache.size > MAX_CACHED) cache.delete(cache.keys().next().value!);
  return result;
}

/** For tests. */
export function resetSearches(): void {
  cache.clear();
  nextStart = 0;
  waiting = 0;
}
