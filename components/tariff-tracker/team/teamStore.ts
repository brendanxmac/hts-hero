"use client";

import { useSyncExternalStore } from "react";

// Whether the invite dialog (InviteDialog) is open, and what opened it (for analytics): the
// sidebar's Invite Your Team, the Home card, or the Team tab. Outside React so any component can
// open it (like tourStore). Also a signal that the team changed, so the Team tab reloads.

interface InviteState {
  open: boolean;
  from: string;
  // Bumped whenever the team changes (an invite sent), for whatever shows it
  version: number;
}

let state: InviteState = { open: false, from: "team_tab", version: 0 };
const listeners = new Set<() => void>();
const set = (next: Partial<InviteState>) => {
  state = { ...state, ...next };
  listeners.forEach((l) => l());
};

export const openInviteDialog = (from: string) => set({ open: true, from });
export const closeInviteDialog = () => set({ open: false });
export const teamChanged = () => set({ version: state.version + 1 });

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
};
const CLOSED: InviteState = { open: false, from: "team_tab", version: 0 };
export const useInviteDialog = () =>
  useSyncExternalStore(
    subscribe,
    () => state,
    () => CLOSED
  );
