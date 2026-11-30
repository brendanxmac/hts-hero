"use client";

import type { TrackerAccess } from "@/libs/tariff-tracker/plan";
import { canEditWorkspace } from "@/libs/tariff-tracker/team";

// Whose Duty Guard data the browser works with: the person's own (team_id null, as it always was),
// their team's once its workspace is set up (shared imports, entry audits, savings), or nothing of
// the team's when its plan doesn't cover them. Alert settings are always the person's own.

export type Workspace =
  | { kind: "personal"; userId: string; canEdit: true }
  | { kind: "team"; userId: string; teamId: string; canEdit: boolean }
  | { kind: "locked"; userId: string; teamId: string };

// undefined while that's still being found out; null signed out
export const workspaceFor = (userId: string | null, access: TrackerAccess, loading: boolean): Workspace | null | undefined => {
  if (loading) return undefined;
  if (!userId) return null;
  const team = access.team;
  if (!team?.workspace) return { kind: "personal", userId, canEdit: true };
  if (!team.covered) return { kind: "locked", userId, teamId: team.id };
  return { kind: "team", userId, teamId: team.id, canEdit: canEditWorkspace(access) };
};

// The device's copy of a catalog says whose it is (catalogSync.ts): a person's id, or the team's
export const workspaceKey = (ws: Workspace) => (ws.kind === "personal" ? ws.userId : `team:${ws.teamId}`);

// Same workspace (a fresh access object for the same one shouldn't reload everything)
export const sameWorkspace = (a: Workspace | null | undefined, b: Workspace | null | undefined) =>
  a === b || (!!a && !!b && a.kind === b.kind && workspaceKey(a) === workspaceKey(b) && (a.kind !== "team" || (b.kind === "team" && a.canEdit === b.canEdit)));

interface Filterable {
  eq: (column: string, value: string) => Filterable;
  is: (column: string, value: null) => Filterable;
}

// A query narrowed to the workspace's rows (typed loosely: Supabase's builder types are too deep to
// pass through a generic constraint)
export const inWorkspace = <Q,>(query: Q, ws: Extract<Workspace, { kind: "personal" | "team" }>): Q => {
  const q = query as unknown as Filterable;
  return (ws.kind === "team" ? q.eq("team_id", ws.teamId) : q.eq("user_id", ws.userId).is("team_id", null)) as unknown as Q;
};

// Who a new row belongs to: the person, and the team when it's the team's
export const rowOwner = (ws: Extract<Workspace, { kind: "personal" | "team" }>) =>
  ws.kind === "team" ? { user_id: ws.userId, team_id: ws.teamId } : { user_id: ws.userId };

export const VIEW_ONLY_MESSAGE = "You have view-only access to your team's Duty Guard. Ask a team admin for edit access.";
