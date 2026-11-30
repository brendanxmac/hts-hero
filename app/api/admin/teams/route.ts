import { NextResponse } from "next/server"
import { requireAdmin } from "@/libs/admin/access"
import { findAdminPerson, loadAdminTeams } from "@/libs/admin/teams"
import { extendTrial } from "@/libs/tariff-tracker/teamActions"
import { isRefusal } from "@/libs/tariff-tracker/team"

export const dynamic = "force-dynamic"

// The admin's teams page: every team (GET), one person by ?email=, and extending a team's or a
// person's trial (POST { teamId | userId, endsAt })
export async function GET(req: Request) {
  const { db, denied } = await requireAdmin()
  if (denied) return denied
  try {
    const email = new URL(req.url).searchParams.get("email")
    if (email) return NextResponse.json({ person: await findAdminPerson(db, email) })
    return NextResponse.json({ teams: await loadAdminTeams(db) })
  } catch (e) {
    console.error("Admin teams:", e)
    return NextResponse.json({ error: e instanceof Error ? e.message : "Failed" }, { status: 500 })
  }
}

export async function POST(req: Request) {
  const { db, denied } = await requireAdmin()
  if (denied) return denied
  try {
    const body = (await req.json().catch(() => ({}))) as { teamId?: string; userId?: string; endsAt?: string }
    const res = await extendTrial(db, { teamId: body.teamId, userId: body.userId }, String(body.endsAt ?? ""), null)
    if (isRefusal(res)) return NextResponse.json({ error: res.message }, { status: 400 })
    return NextResponse.json({ ok: true })
  } catch (e) {
    console.error("Extending a trial:", e)
    return NextResponse.json({ error: e instanceof Error ? e.message : "Failed" }, { status: 500 })
  }
}
