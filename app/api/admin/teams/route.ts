import { NextResponse } from "next/server"
import { requireAdmin } from "@/libs/admin/access"
import { findAdminPerson, loadAdminTeams } from "@/libs/admin/teams"
import { extendTrial } from "@/libs/tariff-tracker/teamActions"
import {
  adminAddPeople,
  adminChangeMember,
  adminCreateTeam,
  adminRenameTeam,
  adminResendInvite,
  adminRevokeInvite,
  adminSetUpWorkspace,
} from "@/libs/tariff-tracker/adminTeamActions"
import { isRefusal, MemberChange } from "@/libs/tariff-tracker/team"
import { sendInviteEmail, subscriptionStatus } from "@/libs/tariff-tracker/teamRoute"

export const dynamic = "force-dynamic"

// The admin's teams page (libs/tariff-tracker/adminTeamActions.ts): every team (GET), one person by
// ?email=, and (POST, by `action`) making and managing teams and extending trials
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

const CHANGES: MemberChange[] = ["remove", "make_admin", "make_member", "set_view", "set_edit", "transfer"]

type Body = {
  action?: "extend" | "create" | "add" | "change" | "rename" | "set_up" | "revoke_invite" | "resend_invite"
  teamId?: string
  userId?: string
  endsAt?: string
  ownerEmail?: string
  name?: string
  emails?: string[] | string
  role?: string
  access?: string
  change?: string
  inviteId?: string
}

export async function POST(req: Request) {
  const { db, denied } = await requireAdmin()
  if (denied) return denied
  try {
    const body = (await req.json().catch(() => ({}))) as Body
    const role = body.role === "admin" ? "admin" : "user"
    const access = body.access === "view" ? "view" : "edit"
    const teamId = String(body.teamId ?? "")
    const res = await (async () => {
      switch (body.action ?? "extend") {
        case "extend":
          return extendTrial(db, { teamId: body.teamId, userId: body.userId }, String(body.endsAt ?? ""), null)
        case "create":
          return adminCreateTeam(db, { ownerEmail: String(body.ownerEmail ?? ""), name: body.name ?? null, emails: body.emails, role, access }, sendInviteEmail(db), subscriptionStatus)
        case "add":
          return adminAddPeople(db, teamId, { emails: body.emails ?? [], role, access }, sendInviteEmail(db), subscriptionStatus)
        case "change":
          if (!CHANGES.includes(body.change as MemberChange)) return { ok: false as const, reason: "bad_change", message: "Unknown change." }
          return adminChangeMember(db, teamId, String(body.userId ?? ""), body.change as MemberChange)
        case "rename":
          return adminRenameTeam(db, teamId, String(body.name ?? ""))
        case "set_up":
          return adminSetUpWorkspace(db, teamId, String(body.userId ?? ""))
        case "revoke_invite":
          return adminRevokeInvite(db, teamId, String(body.inviteId ?? ""))
        case "resend_invite":
          return adminResendInvite(db, teamId, String(body.inviteId ?? ""), sendInviteEmail(db))
        default:
          return { ok: false as const, reason: "bad_action", message: "Unknown action." }
      }
    })()
    if (isRefusal(res)) return NextResponse.json({ error: res.message, reason: res.reason }, { status: 400 })
    return NextResponse.json(res)
  } catch (e) {
    console.error("Admin teams:", e)
    return NextResponse.json({ error: e instanceof Error ? e.message : "Failed" }, { status: 500 })
  }
}
