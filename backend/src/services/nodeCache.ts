/**
 * Short-TTL coalesced cache for Proxmox `cluster/resources` per registered node.
 *
 * When 50 students poll `/api/labs/mine` simultaneously, concurrent calls for the same `nodeId`
 * share a single in-flight upstream promise and reuse the result for `ttlMs` (default 5s).
 * Explicit student power, rebuild, or launch actions call `invalidateNodeResourcesCache` so the
 * very next UI refresh reflects the new VM state immediately.
 */

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

const cache = new Map<string, CacheEntry<unknown>>();
const inFlight = new Map<string, Promise<unknown>>();
const generations = new Map<string, number>();

const keyOf = (nodeId: number | string) => String(nodeId);
const genOf = (key: string) => generations.get(key) ?? 0;
const bumpGen = (key: string) => generations.set(key, genOf(key) + 1);

/**
 * Return cached `cluster/resources` for `nodeId` within `ttlMs`, coalescing concurrent in-flight fetches.
 */
// ponytail: per-process memory cache; sufficient because each replica coalesces its own burst to <=1 req/5s/node.
export async function cachedClusterResources<T = unknown[]>(
  nodeId: number | string,
  fetcher: () => Promise<T>,
  ttlMs = 5_000,
): Promise<T> {
  const key = keyOf(nodeId);
  const now = Date.now();
  const hit = cache.get(key);
  if (hit && now < hit.expiresAt) {
    return hit.value as T;
  }

  const existing = inFlight.get(key);
  if (existing) {
    return existing as Promise<T>;
  }

  const startGen = genOf(key);
  const promise: Promise<T> = fetcher()
    .then((value) => {
      if (ttlMs > 0 && genOf(key) === startGen) {
        cache.set(key, { value, expiresAt: Date.now() + ttlMs });
      }
      return value;
    })
    .finally(() => {
      if (inFlight.get(key) === promise) {
        inFlight.delete(key);
      }
    });

  inFlight.set(key, promise);
  return promise;
}

/**
 * Clear cached `cluster/resources` for one node (including any `<nodeId>:<caller>` scoped fallback keys)
 * or across all nodes when `nodeId` is omitted.
 */
export function invalidateNodeResourcesCache(nodeId?: number | string): void {
  if (nodeId === undefined) {
    for (const k of new Set([...cache.keys(), ...inFlight.keys()])) {
      bumpGen(k);
    }
    cache.clear();
    inFlight.clear();
    return;
  }

  const base = keyOf(nodeId);
  const prefix = `${base}:`;
  const targets = new Set<string>([base]);
  for (const k of cache.keys()) {
    if (k === base || k.startsWith(prefix)) targets.add(k);
  }
  for (const k of inFlight.keys()) {
    if (k === base || k.startsWith(prefix)) targets.add(k);
  }
  for (const k of targets) {
    bumpGen(k);
    cache.delete(k);
    inFlight.delete(k);
  }
}
