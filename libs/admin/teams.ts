import type { SupabaseClient } from "@supabase/supabase-js"
import { readTeamPlanAccess, readTrackerAccess, TeamContext } from "../tariff-tracker/access"
import { likeLiteral } from "../tariff-tracker/adminTeamActions"
import { memberAccess, memberCoverage, memberRole, seatLimit, TeamMemberRow, TeamRow } from "../tariff-tracker/team"

// /admin/teams: every team, who's on it and its plan, and any one person's trial, for the admin to
// extend trials and see how teams are doing. Service role only (libs/admin/access.ts).

type Db = SupabaseClient

export interface AdminTeam {
  id: string
  name: string
  workspace: boolean
  createdAt: string
  owner: { id: string; email: string | null; name: string | null } | null
  plan: { kind: string; paidPlan: string | null; trialEndsAt: string | null; seats: number | null }
  trialEndsOverride: string | null
  members: { id: string; email: string | null; name: string | null; role: string; access: string; covered: boolean; joinedAt: string | null }[]
  // Open invites, and expired ones not yet renewed (re-send gives a fresh link)
  invites: { id: string; email: string; role: string; access: string; expiresAt: string; expired: boolean }[]
}

const rank = (t: TeamRow, m: TeamMemberRow) => ({ owner: 0, admin: 1, member: 2 })[memberRole(t, m)]

export const loadAdminTeams = async (db: Db): Promise<AdminTeam[]> => {
  const [{ data: teams, error }, { data: members, error: membersError }, { data: invites }] = await Promise.all([
    db.from("teams").select("*").order("created_at", { ascending: false }),
    db.from("users").select("id, email, name, role, team_access, team_joined_at, created_at, team_id").not("team_id", "is", null),
    db.from("team_invites").select("id, team_id, email, role, access, expires_at").is("accepted_at", null).is("revoked_at", null).order("created_at", { ascending: false }),
  ])
  if (error) throw new Error(`Loading teams: ${error.message}`)
  if (membersError) throw new Error(`Loading members: ${membersError.message}`)
  const byTeam = new Map<string, (TeamMemberRow & { team_id: string })[]>()
  for (const m of (members ?? []) as (TeamMemberRow & { team_id: string })[]) byTeam.set(m.team_id, [...(byTeam.get(m.team_id) ?? []), m])
  const out: AdminTeam[] = []
  for (const t of (teams ?? []) as (TeamRow & { created_at: string })[]) {
    const people = byTeam.get(t.id) ?? []
    // A team with nobody on it and no Duty Guard is an empty shell: not listed
    if (!people.length && !t.duty_guard_at) continue
    const ctx: TeamContext = { team: t, members: people }
    const plan = t.duty_guard_at ? await readTeamPlanAccess(db, t) : t.owner_id ? await readTrackerAccess(db, t.owner_id) : null
    const limit = plan ? seatLimit(plan) : 0
    const owner = people.find((p) => p.id === t.owner_id)
    out.push({
      id: t.id,
      name: t.name?.trim() || "Unnamed team",
      workspace: !!t.duty_guard_at,
      createdAt: t.created_at,
      owner: owner ? { id: owner.id, email: owner.email, name: owner.name ?? null } : null,
      plan: { kind: plan?.kind ?? "free", paidPlan: plan?.paidPlan ?? null, trialEndsAt: plan?.trialEndsAt ?? null, seats: Number.isFinite(limit) ? limit : null },
      trialEndsOverride: t.trial_ends_override ?? null,
      members: [...people].sort((a, b) => rank(t, a) - rank(t, b) || (a.team_joined_at ?? a.created_at).localeCompare(b.team_joined_at ?? b.created_at)).map((p) => ({
        id: p.id,
        email: p.email,
        name: p.name ?? null,
        role: memberRole(t, p),
        access: memberAccess(t, p),
        covered: plan && t.duty_guard_at ? memberCoverage(ctx.team, people, plan, p.id).covered : true,
        joinedAt: p.team_joined_at ?? null,
      })),
      invites: ((invites ?? []) as { id: string; team_id: string; email: string; role: string; access: string; expires_at: string }[])
        .filter((i) => i.team_id === t.id)
        .map((i) => ({ id: i.id, email: i.email, role: i.role, access: i.access, expiresAt: i.expires_at, expired: Date.parse(i.expires_at) <= Date.now() })),
    })
  }
  return out
}

// One person, by email: their Duty Guard plan and trial (the team's when they're on one)
export const findAdminPerson = async (db: Db, email: string) => {
  const { data, error } = await db.from("users").select("id, email, name, team_id").ilike("email", likeLiteral(email.trim())).maybeSingle()
  if (error) throw new Error(`Finding ${email}: ${error.message}`)
  if (!data) return null
  const access = await readTrackerAccess(db, data.id as string)
  return {
    id: data.id as string,
    email: data.email as string,
    name: (data.name as string | null) ?? null,
    kind: access.kind,
    paidPlan: access.paidPlan,
    trialEndsAt: access.trialEndsAt,
    team: access.team ? { id: access.team.id, name: access.team.name, workspace: access.team.workspace } : null,
  }
}

export type AdminPerson = NonNullable<Awaited<ReturnType<typeof findAdminPerson>>>
