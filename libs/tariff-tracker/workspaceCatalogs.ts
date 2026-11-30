import type { SupabaseClient } from "@supabase/supabase-js"

// For the server's jobs that work through many accounts (alerts, impacts, snapshots, onboarding
// emails): each person's catalog is their team's once its Duty Guard workspace is set up
// (tracker_team_catalogs), else their own (tracker_catalogs), as it always was. Someone on a team
// never has their own catalog read for these: it's hidden while they're on the team.

type Db = SupabaseClient

export interface Membership {
  teamId: string
  ownerId: string | null
}

export interface CatalogRow {
  items: unknown
  adjustments: unknown
  updated_at: string | null
}

// The ids go in the request's URL: a hundred at a time
const chunk = <T,>(list: T[], size = 100) => Array.from({ length: Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, (i + 1) * size))

// Who's on a team with its workspace set up: every such person, or those of `userIds`
export const teamMemberships = async (db: Db, userIds?: string[]): Promise<Map<string, Membership>> => {
  const rows: { id: string; team_id: string }[] = []
  if (userIds) {
    for (const part of chunk(userIds)) {
      const { data, error } = await db.from("users").select("id, team_id").in("id", part).not("team_id", "is", null)
      if (error) throw new Error(`Loading teams: ${error.message}`)
      rows.push(...((data ?? []) as { id: string; team_id: string }[]))
    }
  } else {
    for (let from = 0; ; from += 1000) {
      const { data, error } = await db.from("users").select("id, team_id").not("team_id", "is", null).order("id").range(from, from + 999)
      if (error) throw new Error(`Loading teams: ${error.message}`)
      rows.push(...((data ?? []) as { id: string; team_id: string }[]))
      if ((data ?? []).length < 1000) break
    }
  }
  const teamIds = Array.from(new Set(rows.map((r) => r.team_id)))
  const teams = new Map<string, string | null>()
  for (const part of chunk(teamIds)) {
    const { data, error } = await db.from("teams").select("id, owner_id, duty_guard_at").in("id", part)
    if (error) throw new Error(`Loading teams: ${error.message}`)
    for (const t of (data ?? []) as { id: string; owner_id: string | null; duty_guard_at: string | null }[]) if (t.duty_guard_at) teams.set(t.id, t.owner_id)
  }
  const out = new Map<string, Membership>()
  for (const r of rows) if (teams.has(r.team_id)) out.set(r.id, { teamId: r.team_id, ownerId: teams.get(r.team_id) ?? null })
  return out
}

export const readTeamCatalogs = async (db: Db, teamIds: string[]): Promise<Map<string, CatalogRow>> => {
  const out = new Map<string, CatalogRow>()
  for (const part of chunk(teamIds)) {
    const { data, error } = await db.from("tracker_team_catalogs").select("team_id, items, adjustments, updated_at").in("team_id", part)
    if (error) throw new Error(`Loading team catalogs: ${error.message}`)
    for (const c of (data ?? []) as (CatalogRow & { team_id: string })[]) out.set(c.team_id, c)
  }
  return out
}

// Each person's catalog (their team's, or their own); missing when they have none
export const workspaceCatalogs = async (db: Db, userIds: string[], memberships?: Map<string, Membership>): Promise<Map<string, CatalogRow>> => {
  const teams = memberships ?? (await teamMemberships(db, userIds))
  const own = userIds.filter((id) => !teams.has(id))
  const out = new Map<string, CatalogRow>()
  for (const part of chunk(own)) {
    const { data, error } = await db.from("tracker_catalogs").select("user_id, items, adjustments, updated_at").in("user_id", part)
    if (error) throw new Error(`Loading catalogs: ${error.message}`)
    for (const c of (data ?? []) as (CatalogRow & { user_id: string })[]) out.set(c.user_id, c)
  }
  const teamCatalogs = await readTeamCatalogs(db, Array.from(new Set(userIds.filter((id) => teams.has(id)).map((id) => teams.get(id)!.teamId))))
  for (const id of userIds) {
    const m = teams.get(id)
    const c = m && teamCatalogs.get(m.teamId)
    if (c) out.set(id, c)
  }
  return out
}
