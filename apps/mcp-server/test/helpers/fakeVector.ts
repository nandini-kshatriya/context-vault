/**
 * In-memory stand-in for Upstash Vector, with real namespace separation.
 * Similarity = word overlap (good enough to rank "coffee" above "rust").
 * Supports the filter shapes the app uses: "type = 'x'" and
 * "tags CONTAINS 'y'" joined with AND / OR.
 */
type Meta = Record<string, unknown>;
interface Item { id: string; data: string; metadata: Meta }

const words = (s: string) => new Set(s.toLowerCase().match(/[a-z0-9]+/g) ?? []);

function score(a: string, b: string): number {
  const A = words(a), B = words(b);
  if (A.size === 0 || B.size === 0) return 0;
  let common = 0;
  for (const w of A) if (B.has(w)) common++;
  return common / Math.sqrt(A.size * B.size);
}

function matches(filter: string | undefined, meta: Meta): boolean {
  if (!filter) return true;
  const typeMatch = filter.match(/type = '([^']+)'/);
  if (typeMatch && meta.type !== typeMatch[1]) return false;
  const tagMatches = [...filter.matchAll(/tags CONTAINS '([^']+)'/g)].map((m) => m[1]);
  if (tagMatches.length > 0) {
    const tags = (meta.tags as string[] | undefined) ?? [];
    if (!tagMatches.some((t) => tags.includes(t))) return false;
  }
  return true;
}

export class FakeVectorIndex {
  namespaces = new Map<string, Map<string, Item>>();
  /**
   * Simulated outage for rollback tests: when set to N, the next N upserts
   * succeed and the one after them throws. null = never fail.
   */
  upsertsBeforeFailure: number | null = null;

  reset() {
    this.namespaces.clear();
    this.upsertsBeforeFailure = null;
  }

  namespace(name: string) {
    if (!this.namespaces.has(name)) this.namespaces.set(name, new Map());
    const store = this.namespaces.get(name)!;
    const self = this;
    return {
      async upsert(input: Item | Item[]) {
        if (self.upsertsBeforeFailure !== null) {
          if (self.upsertsBeforeFailure === 0) {
            self.upsertsBeforeFailure = null;
            throw new Error("vector upsert failed (simulated)");
          }
          self.upsertsBeforeFailure--;
        }
        for (const item of Array.isArray(input) ? input : [input]) store.set(String(item.id), item);
        return "Success";
      },
      async query(q: { data: string; topK: number; filter?: string; includeMetadata?: boolean }) {
        return [...store.values()]
          .filter((item) => matches(q.filter, item.metadata))
          .map((item) => ({ id: item.id, score: score(q.data, item.data), metadata: item.metadata }))
          .sort((a, b) => b.score - a.score)
          .slice(0, q.topK);
      },
      async delete(ids: string | string[]) {
        let deleted = 0;
        for (const id of Array.isArray(ids) ? ids : [ids]) if (store.delete(id)) deleted++;
        return { deleted };
      },
    };
  }
}

export const fakeVector = new FakeVectorIndex();
