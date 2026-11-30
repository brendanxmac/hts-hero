"use client";

import { useEffect, useSyncExternalStore } from "react";
import toast from "react-hot-toast";
import { createSupabaseClient } from "@/libs/supabase/client";
import { MixpanelEvent, trackEvent } from "@/libs/mixpanel";
import { DEFAULT_LIST_ID, DEFAULT_LIST_NAME, ImportList, itemKey, mergeItems, newListId, NewProduct, readLists, StoredLists, writeLists } from "./catalog";
import { getCatalogState, getImportLists, hasUnsavedChanges, ListTarget, markCatalogSaved, replaceCatalog, setActiveList, subscribeCatalog } from "./catalogStore";
import { importCount, mergeThreeWay } from "./catalogMerge";
import { VIEW_ONLY_MESSAGE, Workspace, workspaceKey } from "./workspace";

// Saves a signed-in user's catalog to their account (tracker_catalogs), so it follows them
// across devices. On sign-in:
// - a catalog built on this device before signing up (no owner yet) is merged into the
//   account's, so nothing made before the account is lost;
// - a catalog this device already holds for the account is only a cache: the account's wins,
//   unless the device has changes the account doesn't have yet (made outside Duty Guard, or
//   not saved before the page closed): then the device's is the newer copy, and it's saved;
// - another account's catalog on this device is replaced.
// After that, every change is saved a moment after it's made, and any save still waiting when the
// Duty Guard closes is sent then.
// Signed out, a catalog that belongs to an account is cleared from the device.
//
// On a team (workspace.ts), the catalog is the team's (tracker_team_catalogs), shared by everyone
// on it. Every save names the version it started from (save_team_catalog): when someone else saved
// since, their copy is loaded and this device's changes are merged onto it (catalogMerge.ts), then
// saved again, so nobody's changes are lost. Someone else's saves show up when the page is looked
// at again, and every 30 seconds while it's open. View-only people's changes are put back.

const OWNER_KEY = "hts-hero-tariff-tracker-owner";
const SAVE_DELAY = 800;

const readOwner = () => {
  try {
    return window.localStorage.getItem(OWNER_KEY);
  } catch {
    return null;
  }
};

const writeOwner = (owner: string | null) => {
  try {
    if (owner) window.localStorage.setItem(OWNER_KEY, owner);
    else window.localStorage.removeItem(OWNER_KEY);
  } catch {
    // Unavailable: the catalog still saves to the account
  }
};

// Stored in the same versioned shapes as on the device (catalog.ts writeLists): `items` holds every
// import once plus the lists, so whatever reads `items` (billing, the trial trigger, alerts) counts
// each import once
const toRow = (catalog: StoredLists) => {
  const written = writeLists(catalog);
  return { items: JSON.parse(written.items), adjustments: JSON.parse(written.adjustments) };
};

const fromRow = (row: { items: unknown; adjustments: unknown }): StoredLists =>
  readLists(JSON.stringify(row.items), JSON.stringify(row.adjustments)) ?? { lists: [], covered: {} };

const EMPTY_LISTS = (): StoredLists => ({ lists: [{ id: DEFAULT_LIST_ID, name: DEFAULT_LIST_NAME, items: [], adjustments: {} }], covered: {} });

// The account's lists first, then anything made on this device that they don't have: a list the
// account also has (by id) gets the device's imports added, others are added whole. Adjustments
// and picks the account already has for an import win.
const merge = (account: StoredLists, device: StoredLists): StoredLists => {
  const lists = account.lists.map((l) => ({ ...l }));
  for (const d of device.lists) {
    if (!d.items.length) continue;
    const into = lists.find((l) => l.id === d.id);
    if (into) {
      into.items = mergeItems(into.items, d.items).items;
      into.adjustments = { ...d.adjustments, ...into.adjustments };
    } else lists.push(d);
  }
  return { lists, covered: { ...device.covered, ...account.covered } };
};

// What the device should hold once the account's copy is in, and whether to save it to the account
export const resolveCatalog = ({
  account,
  device,
  owner,
  userId,
  unsaved,
}: {
  // The account's saved copy, or null when it has none yet
  account: StoredLists | null;
  device: StoredLists;
  // Whose catalog the device holds: null for one made signed out
  owner: string | null;
  userId: string;
  // The device has changes the account doesn't
  unsaved: boolean;
}): { next: StoredLists; push: boolean } => {
  // Nothing saved yet: the device's, unless it's someone else's copy (another account, or a team
  // they've left), which never goes into this account
  if (!account) return owner === null || owner === userId ? { next: device, push: true } : { next: EMPTY_LISTS(), push: false };
  if (owner === null) return { next: merge(account, device), push: importCount(device) > 0 };
  if (owner === userId && unsaved) return { next: device, push: true };
  return { next: account, push: false };
};

// The same for a team's catalog. Never lets this device's copy replace the team's: changes made
// here are added onto it. View-only people take the team's as it is.
export const resolveTeamCatalog = ({
  account,
  device,
  owner,
  teamKey,
  unsaved,
  canEdit,
}: {
  account: StoredLists | null;
  device: StoredLists;
  owner: string | null;
  // workspaceKey of the team ("team:<id>")
  teamKey: string;
  unsaved: boolean;
  canEdit: boolean;
}): { next: StoredLists; push: boolean } => {
  if (!canEdit) return { next: account ?? EMPTY_LISTS(), push: false };
  if (!account) {
    if (owner === null) return { next: device, push: importCount(device) > 0 };
    if (owner === teamKey) return { next: device, push: unsaved };
    // The person's own catalog (they just joined), or another's: not the team's
    return { next: EMPTY_LISTS(), push: false };
  }
  if (owner === null) return { next: merge(account, device), push: importCount(device) > 0 };
  if (owner === teamKey && unsaved) return { next: merge(account, device), push: true };
  return { next: account, push: false };
};

// Whose catalog this device has loaded from the account, this visit: until then a signed-in
// catalog that looks empty may just not be here yet (the import takeover waits for it)
let syncedFor: string | null = null;
const syncedListeners = new Set<() => void>();
const markSynced = (userId: string) => {
  syncedFor = userId;
  syncedListeners.forEach((l) => l());
};
const subscribeSynced = (l: () => void) => {
  syncedListeners.add(l);
  return () => {
    syncedListeners.delete(l);
  };
};
export const useCatalogSynced = (userId: string | null | undefined) =>
  useSyncExternalStore(subscribeSynced, () => Boolean(userId) && syncedFor === userId, () => false);

// workspace: null when signed out; undefined while that's still being found out
export const useCatalogSync = (workspace: Workspace | null | undefined) => {
  useEffect(() => {
    if (workspace === undefined) return;
    if (workspace === null) {
      if (readOwner()) {
        replaceCatalog(EMPTY_LISTS());
        writeOwner(null);
      }
      return;
    }
    if (workspace.kind === "team") return syncTeam(workspace);
    if (workspace.kind === "locked") {
      // Past the team's plan: nothing of the team's stays on the device
      if (readOwner() !== workspaceKey(workspace) || importCount(getCatalogState()) > 0) replaceCatalog(EMPTY_LISTS());
      writeOwner(workspaceKey(workspace));
      markCatalogSaved();
      markSynced(workspace.userId);
      return;
    }
    return syncPersonal(workspace.userId);
  }, [workspace]);
};

// One person's own catalog (tracker_catalogs), as it always was
const syncPersonal = (userId: string) => {
  {
    const supabase = createSupabaseClient();
    let cancelled = false;
    let loaded = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const save = async () => {
      timer = undefined;
      const saving = getCatalogState();
      const { error } = await supabase
        .from("tracker_catalogs")
        .upsert({ user_id: userId, ...toRow(saving), updated_at: new Date().toISOString() });
      // Kept as unsaved, so the next sync tries again
      if (error) console.error("Error saving the catalog to the account:", error);
      // Unless it changed again while saving (that change's own save follows)
      else if (getCatalogState().lists === saving.lists && getCatalogState().covered === saving.covered) markCatalogSaved();
    };

    (async () => {
      const { data, error } = await supabase
        .from("tracker_catalogs")
        .select("items, adjustments")
        .eq("user_id", userId)
        .maybeSingle<{ items: unknown; adjustments: unknown }>();
      if (cancelled) return;
      // The account's copy is unknown: never overwrite it with this device's
      if (error) {
        console.error("Error loading the account's catalog:", error);
        return;
      }
      const device = getCatalogState();
      const owner = readOwner();
      const account = data ? fromRow(data) : null;
      const { next, push } = resolveCatalog({ account, device, owner, userId, unsaved: hasUnsavedChanges() });
      if (next.lists !== device.lists || next.covered !== device.covered) replaceCatalog(next);
      writeOwner(userId);
      loaded = true;
      markSynced(userId);
      if (push) await save();
      else markCatalogSaved();
      // Only when this device's imports actually went into the account (made before signing in),
      // not on every load
      if (owner === null && importCount(device) > 0 && push) {
        trackEvent(MixpanelEvent.DUTY_GUARD_CATALOG_SYNCED, {
          products: importCount(next),
          from_device: importCount(device),
          account_had_catalog: Boolean(account),
        });
      }
    })();

    const unsubscribe = subscribeCatalog(() => {
      if (!loaded) return;
      clearTimeout(timer);
      timer = setTimeout(save, SAVE_DELAY);
    });

    // A save still waiting goes now: leaving the page, or Duty Guard closing
    const flush = () => {
      if (timer === undefined) return;
      clearTimeout(timer);
      void save();
    };
    const onHide = () => document.visibilityState === "hidden" && flush();
    document.addEventListener("visibilitychange", onHide);
    window.addEventListener("pagehide", flush);

    return () => {
      cancelled = true;
      unsubscribe();
      document.removeEventListener("visibilitychange", onHide);
      window.removeEventListener("pagehide", flush);
      flush();
    };
  }
};

type TeamRow = { items: unknown; adjustments: unknown; version: number };

const REFRESH_MS = 30_000;

// A team's catalog (tracker_team_catalogs): shared, saved with versions, merged on a clash
const syncTeam = (ws: Extract<Workspace, { kind: "team" }>) => {
  const supabase = createSupabaseClient();
  const key = workspaceKey(ws);
  let cancelled = false;
  let loaded = false;
  let saving = false;
  // Putting the team's copy on the device: not a change of this device's
  let applying = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  // The team's copy as this device last had it, and its version
  let base: StoredLists = EMPTY_LISTS();
  let version = 0;
  let warned = 0;

  const fetchTeam = () =>
    supabase.from("tracker_team_catalogs").select("items, adjustments, version").eq("team_id", ws.teamId).maybeSingle<TeamRow>();

  const apply = (next: StoredLists) => {
    applying = true;
    try {
      replaceCatalog(next);
    } finally {
      applying = false;
    }
  };

  const save = async () => {
    timer = undefined;
    if (!ws.canEdit || cancelled) return;
    // One save at a time: the next waits its turn
    if (saving) {
      timer = setTimeout(save, SAVE_DELAY);
      return;
    }
    saving = true;
    try {
      for (let attempt = 0; attempt < 4; attempt++) {
        const mine = getCatalogState();
        const row = toRow(mine);
        const { data, error } = await supabase.rpc("save_team_catalog", { p_team: ws.teamId, p_items: row.items, p_adjustments: row.adjustments, p_version: version });
        if (error) {
          // Kept as unsaved, so the next sync tries again
          console.error("Error saving the team's catalog:", error);
          return;
        }
        const result = (Array.isArray(data) ? data[0] : data) as { saved: boolean; version: number } | undefined;
        if (result?.saved) {
          version = result.version;
          base = { lists: mine.lists, covered: mine.covered };
          const now = getCatalogState();
          if (now.lists === mine.lists && now.covered === mine.covered) markCatalogSaved();
          return;
        }
        // Someone else saved since: theirs, with this device's changes on top, then try again
        const latest = await fetchTeam();
        if (latest.error || cancelled) return;
        const theirs = latest.data ? fromRow(latest.data) : EMPTY_LISTS();
        version = latest.data?.version ?? 0;
        const merged = mergeThreeWay(base, getCatalogState(), theirs);
        base = theirs;
        apply(merged);
      }
      console.error("The team's catalog kept changing while saving; trying again shortly");
      timer = setTimeout(save, SAVE_DELAY * 4);
    } finally {
      saving = false;
    }
  };

  // Someone else's saves, when there are any and nothing here is waiting to be saved
  const refresh = async () => {
    if (!loaded || cancelled || saving || timer !== undefined || hasUnsavedChanges()) return;
    const { data } = await supabase.from("tracker_team_catalogs").select("version").eq("team_id", ws.teamId).maybeSingle<{ version: number }>();
    if (!data || data.version === version) return;
    const latest = await fetchTeam();
    if (!latest.data || cancelled || saving || timer !== undefined || hasUnsavedChanges()) return;
    version = latest.data.version;
    base = fromRow(latest.data);
    apply(base);
    markCatalogSaved();
  };

  (async () => {
    const { data, error } = await fetchTeam();
    if (cancelled) return;
    // The team's copy is unknown: never overwrite it with this device's
    if (error) {
      console.error("Error loading the team's catalog:", error);
      return;
    }
    const device = getCatalogState();
    const owner = readOwner();
    const account = data ? fromRow(data) : null;
    version = data?.version ?? 0;
    const { next, push } = resolveTeamCatalog({ account, device, owner, teamKey: key, unsaved: hasUnsavedChanges(), canEdit: ws.canEdit });
    // What the team has: its catalog, or (none yet) what's shown now, so switching lists in an
    // empty team isn't taken for an edit
    base = account ?? next;
    if (next.lists !== device.lists || next.covered !== device.covered) apply(next);
    writeOwner(key);
    loaded = true;
    markSynced(ws.userId);
    if (push) await save();
    else markCatalogSaved();
  })();

  const unsubscribe = subscribeCatalog(() => {
    if (!loaded || applying) return;
    const now = getCatalogState();
    // Only the list shown changed (it's this device's own)
    if (now.lists === base.lists && now.covered === base.covered) return;
    if (!ws.canEdit) {
      apply(base);
      markCatalogSaved();
      if (Date.now() - warned > 4000) {
        warned = Date.now();
        toast.error(VIEW_ONLY_MESSAGE);
      }
      return;
    }
    clearTimeout(timer);
    timer = setTimeout(save, SAVE_DELAY);
  });

  const flush = () => {
    if (timer === undefined) return;
    clearTimeout(timer);
    void save();
  };
  const onVisibility = () => {
    if (document.visibilityState === "hidden") flush();
    else void refresh();
  };
  document.addEventListener("visibilitychange", onVisibility);
  window.addEventListener("pagehide", flush);
  const interval = setInterval(() => {
    if (document.visibilityState === "visible") void refresh();
  }, REFRESH_MS);

  return () => {
    flush();
    cancelled = true;
    unsubscribe();
    clearInterval(interval);
    document.removeEventListener("visibilitychange", onVisibility);
    window.removeEventListener("pagehide", flush);
  };
};

// Adds products to a stored catalog, in the list they picked (by id, or a new one by name; the list
// shown on this device when neither). Adjustments the catalog already has for an import win.
const withProducts = (account: StoredLists, products: NewProduct[], target: ListTarget) => {
  const now = new Date().toISOString();
  const incoming = products.map(({ adjustments: _adjustments, ...item }) => ({ ...item, addedAt: now }));
  const adjustments = Object.fromEntries(products.filter((p) => p.adjustments).map((p) => [itemKey(p), p.adjustments!]));
  // The device's list of that id or name (addToCatalog made it), so both copies agree
  const deviceLists = getImportLists();
  const name = target.newListName?.trim();
  const deviceList = target.listId
    ? deviceLists.lists.find((l) => l.id === target.listId)
    : name
      ? deviceLists.lists.find((l) => l.name.toLowerCase() === name.toLowerCase())
      : deviceLists.lists.find((l) => l.id === deviceLists.activeId);
  const id = deviceList?.id ?? target.listId ?? (name ? newListId() : DEFAULT_LIST_ID);
  const lists: ImportList[] = account.lists.length ? account.lists.map((l) => ({ ...l })) : [];
  let list = lists.find((l) => l.id === id) ?? (name ? lists.find((l) => l.name.toLowerCase() === name.toLowerCase()) : undefined);
  if (!list) {
    list = { id, name: deviceList?.name ?? name ?? DEFAULT_LIST_NAME, createdAt: now, items: [], adjustments: {} };
    lists.push(list);
  }
  list.items = mergeItems(list.items, incoming).items;
  list.adjustments = { ...adjustments, ...list.adjustments };
  return { catalog: { lists, covered: account.covered }, listId: list.id, now };
};

// Whose catalog a signed-in person adds to, from outside Duty Guard (no plan loaded there): their
// team's once its workspace is set up (tracker_team_access says, and with which access), else theirs
const accountWorkspace = async (userId: string): Promise<Extract<Workspace, { kind: "personal" | "team" }>> => {
  const supabase = createSupabaseClient();
  const { data, error } = await supabase.from("users").select("team_id").eq("id", userId).maybeSingle<{ team_id: string | null }>();
  if (error) throw error;
  if (!data?.team_id) return { kind: "personal", userId, canEdit: true };
  const { data: level, error: levelError } = await supabase.rpc("tracker_team_access", { p_team: data.team_id });
  // Unknown: saved nowhere rather than in the wrong place
  if (levelError) throw levelError;
  if (!level) return { kind: "personal", userId, canEdit: true };
  return { kind: "team", userId, teamId: data.team_id, canEdit: level === "edit" };
};

// Adds imports to a signed-in account's saved catalog straight away, from outside Duty Guard (the
// calculator's "Stop Overpaying", which keeps the visitor on the calculator): the account's copy
// plus these, in the list they picked, so alerts start on them without waiting for the next Duty
// Guard visit. On a team, the team's catalog (saved with its version, again if someone saved
// first). Best effort: the device keeps them too (addToCatalog, called first, with the same
// target), and the next sync saves them if this fails.
export const addToAccountCatalog = async (userId: string, products: NewProduct[], target: ListTarget = {}) => {
  const supabase = createSupabaseClient();
  const ws = await accountWorkspace(userId);
  if (ws.kind === "team") {
    if (!ws.canEdit) throw new Error(VIEW_ONLY_MESSAGE);
    for (let attempt = 0; attempt < 4; attempt++) {
      const { data, error } = await supabase
        .from("tracker_team_catalogs")
        .select("items, adjustments, version")
        .eq("team_id", ws.teamId)
        .maybeSingle<TeamRow>();
      if (error) throw error;
      const { catalog, listId } = withProducts(data ? fromRow(data) : { lists: [], covered: {} }, products, target);
      const row = toRow(catalog);
      const { data: saved, error: saveError } = await supabase.rpc("save_team_catalog", { p_team: ws.teamId, p_items: row.items, p_adjustments: row.adjustments, p_version: data?.version ?? 0 });
      if (saveError) throw saveError;
      const result = (Array.isArray(saved) ? saved[0] : saved) as { saved: boolean } | undefined;
      if (result?.saved) {
        setActiveList(listId);
        return;
      }
    }
    throw new Error("The team's catalog kept changing; the imports are saved on this device and go up on the next visit");
  }
  const { data, error } = await supabase
    .from("tracker_catalogs")
    .select("items, adjustments")
    .eq("user_id", userId)
    .maybeSingle<{ items: unknown; adjustments: unknown }>();
  if (error) throw error;
  const account = data ? fromRow(data) : { lists: [], covered: {} };
  const { catalog, listId, now } = withProducts(account, products, target);
  const { error: saveError } = await supabase
    .from("tracker_catalogs")
    .upsert({ user_id: userId, ...toRow(catalog), updated_at: now });
  if (saveError) throw saveError;
  setActiveList(listId);
};
