"use client";

import { createContext, ReactNode, useCallback, useContext, useEffect, useMemo, useState } from "react";
import toast from "react-hot-toast";
import { createSupabaseClient } from "@/libs/supabase/client";
import { MixpanelEvent, trackEvent } from "@/libs/mixpanel";
import { useTrackerAccess } from "../access/accessContext";
import { inWorkspace, rowOwner, VIEW_ONLY_MESSAGE } from "../workspace";
import { ENTRY_COLUMNS, EntryRow, fromEntryRow, NewEntry, TrackerEntry } from "./entries";

// The signed-in user's logged entries (tracker_entries), newest entry date first, shared by the
// catalog's Entry audit and each product's Audit tab. Adding an entry checks it, spending one of
// the trial's audit checks (PRICING.md); nothing while signed out.

interface EntriesValue {
  entries: TrackerEntry[];
  loading: boolean;
  // Saves the entry, then checks it; resolves to the saved entry and whether the check went
  // through, or null if it couldn't be saved
  addAndCheck: (entry: NewEntry) => Promise<{ entry: TrackerEntry; checked: boolean } | null>;
  // Checks an entry saved earlier (one that wasn't checked when the allowance ran out)
  check: (entry: TrackerEntry) => Promise<boolean>;
  // Saves changes to an entry; resolves to it, or null if it couldn't be saved
  update: (id: string, entry: NewEntry) => Promise<TrackerEntry | null>;
  remove: (id: string) => Promise<boolean>;
}

const EntriesContext = createContext<EntriesValue | null>(null);

export const useEntries = () => {
  const value = useContext(EntriesContext);
  if (!value) throw new Error("useEntries must be used inside EntriesProvider");
  return value;
};

const toEntryRow = (entry: NewEntry) => ({
  hts_code: entry.htsCode,
  country: entry.country,
  entry_date: entry.entryDate,
  entry_number: entry.entryNumber,
  customs_value: entry.customsValue,
  quantity: entry.quantity,
  duty_paid: entry.dutyPaid,
  claimed_preference: entry.claimedPreference,
  answers: entry.answers,
  adcvd: entry.adcvd,
});

const byDateDesc =(a: TrackerEntry, b: TrackerEntry) => b.entryDate.localeCompare(a.entryDate);

export const EntriesProvider = ({ children }: { children: ReactNode }) => {
  // The person's own entries, or their team's (workspace.ts)
  const { access, spendCheck, workspace } = useTrackerAccess();
  const ws = workspace && workspace.kind !== "locked" ? workspace : null;
  const [entries, setEntries] = useState<TrackerEntry[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (workspace === undefined) return;
    if (!ws) {
      setEntries([]);
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    inWorkspace(createSupabaseClient().from("tracker_entries").select(ENTRY_COLUMNS), ws)
      .order("entry_date", { ascending: false })
      .then(({ data, error }) => {
        if (cancelled) return;
        if (error) console.error("Error loading entries:", error);
        setEntries(((data ?? []) as EntryRow[]).map(fromEntryRow));
        setLoading(false);
      });
    return () => {
      cancelled = true;
    };
    // The workspace object only changes when it's a different one
  }, [workspace]);

  const check = useCallback(
    async (entry: TrackerEntry) => {
      const ok = await spendCheck("audit", entry.id, "entries");
      if (ok) trackEvent(MixpanelEvent.DUTY_GUARD_ENTRY_AUDITED, { plan: access.kind });
      return ok;
    },
    [spendCheck, access.kind]
  );

  const addAndCheck = useCallback(
    async (entry: NewEntry) => {
      if (!ws) return null;
      if (!ws.canEdit) {
        toast.error(VIEW_ONLY_MESSAGE);
        return null;
      }
      const { data, error } = await createSupabaseClient()
        .from("tracker_entries")
        .insert({ ...rowOwner(ws), ...toEntryRow(entry) })
        .select(ENTRY_COLUMNS)
        .single<EntryRow>();
      if (error || !data) {
        console.error("Error saving entry:", error?.message ?? error);
        return null;
      }
      const saved = fromEntryRow(data);
      setEntries((prev) => [saved, ...prev].sort(byDateDesc));
      const checked = await check(saved);
      return { entry: saved, checked };
    },
    [ws, check]
  );

  // Saves changes to an entry already checked: its audit is worked out again from it, so no
  // further check is spent
  const update = useCallback(async (id: string, entry: NewEntry) => {
    if (ws && !ws.canEdit) {
      toast.error(VIEW_ONLY_MESSAGE);
      return null;
    }
    const { data, error } = await createSupabaseClient()
      .from("tracker_entries")
      .update(toEntryRow(entry))
      .eq("id", id)
      .select(ENTRY_COLUMNS)
      .single<EntryRow>();
    if (error || !data) {
      console.error("Error updating entry:", error?.message ?? error);
      return null;
    }
    const saved = fromEntryRow(data);
    setEntries((prev) => prev.map((e) => (e.id === id ? saved : e)).sort(byDateDesc));
    return saved;
  }, [ws]);

  const remove = useCallback(async (id: string) => {
    if (ws && !ws.canEdit) {
      toast.error(VIEW_ONLY_MESSAGE);
      return false;
    }
    const { error } = await createSupabaseClient().from("tracker_entries").delete().eq("id", id);
    if (error) {
      console.error("Error removing entry:", error);
      return false;
    }
    setEntries((prev) => prev.filter((e) => e.id !== id));
    return true;
  }, [ws]);

  const value = useMemo(() => ({ entries, loading, addAndCheck, check, update, remove }), [entries, loading, addAndCheck, check, update, remove]);
  return <EntriesContext.Provider value={value}>{children}</EntriesContext.Provider>;
};
