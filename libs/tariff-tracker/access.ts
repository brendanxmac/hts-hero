import { SupabaseClient } from "@supabase/supabase-js";
import { PricingPlan } from "@/types";
import { OWNED_PLAN_NAMES, PastPlan, TrackerAccess, trackerAccessFrom, TrackerUsage } from "./plan";
import { lockedAccess, memberAccess, memberCoverage, memberRole, seatLimit, TeamInfo, TeamMemberRow, TeamRow } from "./team";

// A signed-in account's Duty Guard access, read with the service role (server only). On a team
// whose Duty Guard workspace is set up, the plan, trial and checks are the team's
// (libs/tariff-tracker/team.ts); otherwise the person's own, as before.

// Same grace as the other plans: renewals can land a day or two after a period ends
export const RENEWAL_GRACE_DAYS = 2;

// Whose rows: one person's own (team_id null), or a team's
export type Scope = { kind: "personal"; userId: string } | { kind: "team"; teamId: string };

const usageFrom = (rows: { kind: string; ref: string }[]): TrackerUsage => ({
  savingsChecked: rows.filter((r) => r.kind === "savings").map((r) => r.ref),
  auditsChecked: rows.filter((r) => r.kind === "audit").map((r) => r.ref),
});

// The checks spent, oldest first: the person's own, or (scope) their team's
export const readUsage = async (admin: SupabaseClient, userId: string, scope: Scope = { kind: "personal", userId }): Promise<TrackerUsage> => {
  const query = admin.from("tracker_checks").select("kind, ref");
  const scoped = scope.kind === "team" ? query.eq("team_id", scope.teamId) : query.eq("user_id", userId).is("team_id", null);
  const { data, error } = await scoped.order("created_at", { ascending: true });
  if (error) throw error;
  return usageFrom((data ?? []) as { kind: string; ref: string }[]);
};

const readActivePlans = async (admin: SupabaseClient, userIds: string[]): Promise<PricingPlan[]> => {
  if (!userIds.length) return [];
  const since = new Date(Date.now() - RENEWAL_GRACE_DAYS * 24 * 60 * 60 * 1000).toISOString();
  const { data, error } = await admin
    .from("purchases")
    .select("product_name")
    .in("user_id", userIds)
    .in("product_name", OWNED_PLAN_NAMES)
    .gte("expires_at", since);
  if (error) throw error;
  return (data ?? []).map((row: { product_name: PricingPlan }) => row.product_name);
};

// Whether someone holds a Duty Guard plan that's still running
export const hasActivePlan = async (admin: SupabaseClient, userId: string) => (await readActivePlans(admin, [userId])).length > 0;

// The last Duty Guard plan, when none is active any more: which, and when it ended
const readPastPlan = async (admin: SupabaseClient, userIds: string[]): Promise<PastPlan | null> => {
  if (!userIds.length) return null;
  const { data, error } = await admin
    .from("purchases")
    .select("product_name, expires_at")
    .in("user_id", userIds)
    .in("product_name", OWNED_PLAN_NAMES)
    .order("expires_at", { ascending: false })
    .limit(1);
  if (error) throw error;
  const row = (data ?? [])[0] as { product_name: PricingPlan; expires_at: string } | undefined;
  return row ? { plan: row.product_name, endedAt: row.expires_at } : null;
};

// When the account's trial started: its first real imports (tracker_onboarding, set by a trigger on
// tracker_catalogs); null until then. Until that migration is applied, its sign-up. Also the later
// end the admin may have given it.
export const readTrial = async (admin: SupabaseClient, userId: string): Promise<{ startedAt: string | null; endsOverride: string | null }> => {
  // Every column, so a column added later (trial_ends_override) doesn't break the read before its migration
  const { data, error } = await admin.from("tracker_onboarding").select("*").eq("user_id", userId).maybeSingle();
  if (!error) {
    const row = data as { trial_started_at?: string | null; trial_ends_override?: string | null } | null;
    return { startedAt: row?.trial_started_at ?? null, endsOverride: row?.trial_ends_override ?? null };
  }
  const { data: user, error: userError } = await admin.from("users").select("created_at").eq("id", userId).maybeSingle();
  if (userError) throw userError;
  return { startedAt: (user as { created_at: string } | null)?.created_at ?? null, endsOverride: null };
};

const MEMBER_COLUMNS = "id, email, name, role, team_access, team_joined_at, created_at";

export interface TeamContext {
  team: TeamRow;
  members: TeamMemberRow[];
}

// The person's team and everyone on it; null when they're not on one
export const readTeamContext = async (admin: SupabaseClient, userId: string): Promise<TeamContext | null> => {
  const { data: profile, error } = await admin.from("users").select("team_id").eq("id", userId).maybeSingle();
  if (error) throw error;
  const teamId = (profile as { team_id: string | null } | null)?.team_id;
  if (!teamId) return null;
  return readTeamById(admin, teamId);
};

export const readTeamById = async (admin: SupabaseClient, teamId: string): Promise<TeamContext | null> => {
  const [{ data: team, error: teamError }, { data: members, error: membersError }] = await Promise.all([
    admin.from("teams").select("*").eq("id", teamId).maybeSingle(),
    admin.from("users").select(MEMBER_COLUMNS).eq("team_id", teamId),
  ]);
  if (teamError) throw teamError;
  if (membersError) throw membersError;
  if (!team) return null;
  return { team: team as TeamRow, members: (members ?? []) as TeamMemberRow[] };
};

// Who pays for the team: the owner and, after a handover, whoever's plan still runs
const teamPayers = (team: TeamRow) => Array.from(new Set([team.owner_id, team.billing_user_id].filter((id): id is string => !!id)));

// The team's own plan, trial and checks (before seats): what everyone on it shares
export const readTeamPlanAccess = async (admin: SupabaseClient, team: TeamRow): Promise<TrackerAccess> => {
  const payers = teamPayers(team);
  const [usage, activePlans, pastPlan] = await Promise.all([
    readUsage(admin, "", { kind: "team", teamId: team.id }),
    readActivePlans(admin, payers),
    readPastPlan(admin, payers),
  ]);
  return trackerAccessFrom({ usage, activePlans, trialStartedAt: team.trial_started_at, trialEndsOverride: team.trial_ends_override ?? null, pastPlan });
};

const displayName = (m: TeamMemberRow | undefined) => (m ? m.name?.trim() || m.email || null : null);

const teamInfoFor = (ctx: TeamContext, planAccess: TrackerAccess, userId: string, payerId: string | null): TeamInfo => {
  const me = ctx.members.find((m) => m.id === userId);
  const workspace = !!ctx.team.duty_guard_at;
  const coverage = workspace ? memberCoverage(ctx.team, ctx.members, planAccess, userId) : { covered: true, reason: null };
  const limit = seatLimit(planAccess);
  const owner = ctx.members.find((m) => m.id === ctx.team.owner_id);
  return {
    id: ctx.team.id,
    name: ctx.team.name?.trim() || "Your Team",
    workspace,
    role: me ? memberRole(ctx.team, me) : "member",
    access: me ? memberAccess(ctx.team, me) : "view",
    covered: coverage.covered,
    lockedReason: coverage.reason,
    seats: Number.isFinite(limit) ? limit : null,
    members: ctx.members.length,
    ownerName: displayName(owner),
    billedTo: payerId && payerId !== ctx.team.owner_id ? displayName(ctx.members.find((m) => m.id === payerId)) : null,
    pays: !!payerId && payerId === userId,
  };
};

// Of the team's payers, the one whose plan runs now (the owner first)
const activePayer = async (admin: SupabaseClient, team: TeamRow) => {
  for (const id of teamPayers(team)) if (await hasActivePlan(admin, id)) return id;
  return null;
};

const readPersonalAccess = async (admin: SupabaseClient, userId: string): Promise<TrackerAccess> => {
  const [usage, activePlans, trial, pastPlan] = await Promise.all([
    readUsage(admin, userId),
    readActivePlans(admin, [userId]),
    readTrial(admin, userId),
    readPastPlan(admin, [userId]),
  ]);
  return trackerAccessFrom({ usage, activePlans, trialStartedAt: trial.startedAt, trialEndsOverride: trial.endsOverride, pastPlan });
};

export const readTrackerAccess = async (admin: SupabaseClient, userId: string): Promise<TrackerAccess> => {
  const ctx = await readTeamContext(admin, userId);
  if (!ctx) return readPersonalAccess(admin, userId);
  // A team from Classify that hasn't set up its Duty Guard workspace: the person's own, as before,
  // with the team named so its admins can set it up
  if (!ctx.team.duty_guard_at) {
    const personal = await readPersonalAccess(admin, userId);
    return { ...personal, team: teamInfoFor(ctx, personal, userId, null) };
  }
  const planAccess = await readTeamPlanAccess(admin, ctx.team);
  const info = teamInfoFor(ctx, planAccess, userId, planAccess.kind === "paid" ? await activePayer(admin, ctx.team) : null);
  return { ...(info.covered ? planAccess : lockedAccess(planAccess)), team: info };
};

// The rows a person works with: their team's once its workspace is set up, else their own
export const readScope = async (admin: SupabaseClient, userId: string): Promise<Scope> => {
  const ctx = await readTeamContext(admin, userId);
  return ctx?.team.duty_guard_at ? { kind: "team", teamId: ctx.team.id } : { kind: "personal", userId };
};
