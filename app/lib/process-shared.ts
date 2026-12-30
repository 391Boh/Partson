// One instance per Node process for caches derived from the catalog.
//
// The production build bundles a module into each graph that imports it:
// the pages' SSR graph and the route handlers' graph each run their own copy
// of catalog-search.ts, catalog-server.ts and the rest. A module-level cache
// therefore existed twice and was filled twice from the same snapshot — a
// heap snapshot of prod-like traffic held 2 × 80k normalized search fields
// and 2 × 16k analog statements. Anchored on globalThis, every copy of the
// module reads and fills the same cache.
//
// Only for plain data: every copy runs the same build, so a value one copy
// stored is valid for another.
declare global {
  var __partsonProcessShared: Record<string, unknown> | undefined;
}

export function processShared<T>(key: string, create: () => T): T {
  const store = (globalThis.__partsonProcessShared ??= Object.create(null) as Record<string, unknown>);
  if (!(key in store)) store[key] = create();
  return store[key] as T;
}

// String.prototype.replace with a global pattern returns a rope: a tree of
// the kept pieces, ~8× the memory of the flat text. Cached normalized
// descriptions were ropes (35 MB of them in that heap snapshot). Number()
// makes V8 flatten the string in place; its result is discarded.
export function flatString(value: string): string {
  if (value.length > 32) Number(value);
  return value;
}
