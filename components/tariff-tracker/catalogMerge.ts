import { CatalogItem, ImportList, itemKey, StoredLists } from "./catalog";

// Putting two people's changes to a team's catalog together (catalogSync.ts): this device's edits
// since it last had the team's copy (`base` → `mine`), on top of what the team has now (`theirs`,
// with someone else's saves since). Lists, imports, adjustments and plan picks are each merged on
// their own, so an import one person added and another person's renamed list both survive. When
// both changed the same thing, this device's change wins: it's the newer one, being saved now.

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

const byKey = (items: CatalogItem[]) => new Map(items.map((i) => [itemKey(i), i]));

const mergeRecord = <V>(base: Record<string, V>, mine: Record<string, V>, theirs: Record<string, V>): Record<string, V> => {
  const out: Record<string, V> = { ...theirs };
  const keys = new Set([...Object.keys(base), ...Object.keys(mine)]);
  for (const k of keys) {
    if (same(base[k], mine[k])) continue;
    // Changed or removed here
    if (k in mine) out[k] = mine[k];
    else delete out[k];
  }
  return out;
};

const mergeItemList = (base: CatalogItem[], mine: CatalogItem[], theirs: CatalogItem[]): CatalogItem[] => {
  const b = byKey(base);
  const m = byKey(mine);
  const out: CatalogItem[] = [];
  const seen = new Set<string>();
  for (const t of theirs) {
    const k = itemKey(t);
    seen.add(k);
    // Removed here (it was there before): stays removed
    if (b.has(k) && !m.has(k)) continue;
    const mineItem = m.get(k);
    out.push(mineItem && !same(b.get(k), mineItem) ? mineItem : t);
  }
  // Added here
  for (const item of mine) {
    const k = itemKey(item);
    if (!seen.has(k) && !b.has(k)) out.push(item);
  }
  // Removed by them but changed here: kept, with the change
  for (const item of mine) {
    const k = itemKey(item);
    if (!seen.has(k) && b.has(k) && !same(b.get(k), item) && !out.some((o) => itemKey(o) === k)) out.push(item);
  }
  return out;
};

const mergeList = (base: ImportList | undefined, mine: ImportList, theirs: ImportList): ImportList => {
  const b = base ?? { ...theirs, items: [], adjustments: {} };
  return {
    ...theirs,
    name: mine.name !== b.name ? mine.name : theirs.name,
    items: mergeItemList(b.items, mine.items, theirs.items),
    adjustments: mergeRecord(b.adjustments, mine.adjustments, theirs.adjustments),
  };
};

export const mergeThreeWay = (base: StoredLists, mine: StoredLists, theirs: StoredLists): StoredLists => {
  const baseById = new Map(base.lists.map((l) => [l.id, l]));
  const mineById = new Map(mine.lists.map((l) => [l.id, l]));
  const lists: ImportList[] = [];
  for (const t of theirs.lists) {
    const b = baseById.get(t.id);
    const m = mineById.get(t.id);
    if (!m) {
      // Deleted here: gone, unless it's new to us (someone else made it since)
      if (b) continue;
      lists.push(t);
      continue;
    }
    lists.push(mergeList(b, m, t));
  }
  for (const m of mine.lists) {
    if (theirs.lists.some((t) => t.id === m.id)) continue;
    const b = baseById.get(m.id);
    // New here: added. Deleted by them: kept only if changed here since
    if (!b || !same(b, m)) lists.push(m);
  }
  return { lists, covered: mergeRecord(base.covered, mine.covered, theirs.covered) };
};

export const importCount = (catalog: StoredLists) => catalog.lists.reduce((n, l) => n + l.items.length, 0);
