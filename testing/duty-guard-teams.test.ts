import { describe, it, expect } from "./test-runner"
import {
  canChangeMember,
  canChangePlan,
  canCreateTeam,
  canEditWorkspace,
  canInvite,
  canJoin,
  canLeave,
  InviteRow,
  inviteOpen,
  isRefusal,
  lockedAccess,
  managesPlan,
  memberAccess,
  memberCoverage,
  memberRole,
  seatLimit,
  seatOrder,
  shouldNudgeInvite,
  TeamInfo,
  teamsAvailable,
} from "../libs/tariff-tracker/team"
import { NO_USAGE, trackerAccessFrom, trialEndsAt, TrackerAccess } from "../libs/tariff-tracker/plan"
import { defaultTeamName, hashToken, normalizeEmails } from "../libs/tariff-tracker/teamActions"
import { pickTrialEmail } from "../libs/email/lifecycle"
import { cleanTeamName } from "../libs/tariff-tracker/team"
import { PricingPlan } from "../types"

// The team rules (libs/tariff-tracker/team.ts): who's covered, seats, invites, joining, managing
// people, and the plan. The server and the browser both use them.

const why = (d: { ok: boolean }) => (isRefusal(d) ? d.reason : "ok")
const msg = (d: { ok: boolean }) => (isRefusal(d) ? d.message : "ok")
const DAY = 86_400_000
const now = Date.parse("2027-02-01T12:00:00Z")
const trial = trackerAccessFrom({ usage: NO_USAGE, activePlans: [], trialStartedAt: new Date(now - 2 * DAY).toISOString(), now })
const free = trackerAccessFrom({ usage: NO_USAGE, activePlans: [], trialStartedAt: new Date(now - 60 * DAY).toISOString(), now })
const paid = (plan: PricingPlan) => trackerAccessFrom({ usage: NO_USAGE, activePlans: [plan], trialStartedAt: null, now })
const essentials10 = paid(PricingPlan.DUTY_GUARD_ESSENTIALS_10)
const growth = paid(PricingPlan.DUTY_GUARD_ESSENTIALS_25)
const pro100 = paid(PricingPlan.DUTY_GUARD_PRO_100)
const scale = paid(PricingPlan.DUTY_GUARD_PRO_500)

const team = { owner_id: "owner" }
const member = (id: string, role = "user", joined?: string) => ({ id, role, email: `${id}@example.com`, team_access: "edit", team_joined_at: joined ?? null, created_at: "2026-01-01T00:00:00Z" })
const people = [member("owner", "admin", "2026-01-01"), member("m2", "user", "2026-02-01"), member("a1", "admin", "2026-03-01"), member("m3", "user", "2026-01-15"), member("m4", "user", "2026-04-01")]

const invite = (over: Partial<InviteRow> = {}): InviteRow => ({
  id: "i1",
  team_id: "t1",
  email: "sam@acme.com",
  role: "user",
  access: "edit",
  expires_at: new Date(Date.now() + 3 * DAY).toISOString(),
  accepted_at: null,
  revoked_at: null,
  ...over,
})

describe("Duty Guard teams: roles and access", () => {
  it("the owner is the owner, admins (and site admins) are admins, the rest members", () => {
    expect(memberRole(team, member("owner", "user"))).toBe("owner")
    expect(memberRole(team, member("a", "admin"))).toBe("admin")
    expect(memberRole(team, member("s", "superAdmin"))).toBe("admin")
    expect(memberRole(team, member("u", "user"))).toBe("member")
    expect(memberRole(team, member("i", "importer"))).toBe("member")
  })

  it("owners and admins always edit; members as set", () => {
    expect(memberAccess(team, { ...member("owner"), team_access: "view" })).toBe("edit")
    expect(memberAccess(team, { ...member("a", "admin"), team_access: "view" })).toBe("edit")
    expect(memberAccess(team, { ...member("u"), team_access: "view" })).toBe("view")
    expect(memberAccess(team, { ...member("u"), team_access: null })).toBe("edit")
  })
})

describe("Duty Guard teams: seats", () => {
  it("teams come with the trial and paid plans, not the free plan", () => {
    expect(teamsAvailable(trial)).toBe(true)
    expect(teamsAvailable(growth)).toBe(true)
    expect(teamsAvailable(free)).toBe(false)
    expect(teamsAvailable({ kind: "anonymous" })).toBe(false)
  })

  it("seats: any number on the trial, the plan's alert emails on paid plans (owner included), none free", () => {
    expect(seatLimit(trial)).toBe(Infinity)
    expect(seatLimit(essentials10)).toBe(1)
    expect(seatLimit(growth)).toBe(3)
    expect(seatLimit(pro100)).toBe(6)
    expect(seatLimit(scale)).toBe(20)
    expect(seatLimit(free)).toBe(0)
  })

  it("legacy Tariff Tracker plans keep their seats", () => {
    expect(seatLimit(paid(PricingPlan.TARIFF_TRACKER_100))).toBe(20)
  })

  it("seats go to the owner, then admins, then by join date", () => {
    expect(seatOrder(team, people).map((m) => m.id)).toEqual(["owner", "a1", "m3", "m2", "m4"])
  })

  it("people with no join date (from Classify) rank by when they signed up", () => {
    const order = seatOrder(team, [
      { ...member("late"), created_at: "2026-05-01" },
      { ...member("early"), created_at: "2025-05-01" },
    ])
    expect(order.map((m) => m.id)).toEqual(["early", "late"])
  })

  it("on the trial everyone is covered", () => {
    for (const p of people) expect(memberCoverage(team, people, trial, p.id).covered).toBe(true)
  })

  it("with fewer seats than people, those past them lose access (C)", () => {
    // Growth: 3 seats → owner, a1, m3
    expect(memberCoverage(team, people, growth, "a1")).toEqual({ covered: true, reason: null })
    expect(memberCoverage(team, people, growth, "m3")).toEqual({ covered: true, reason: null })
    expect(memberCoverage(team, people, growth, "m2")).toEqual({ covered: false, reason: "seats" })
    expect(memberCoverage(team, people, growth, "m4")).toEqual({ covered: false, reason: "seats" })
  })

  it("when the plan lapses, only the owner keeps access, on the free plan", () => {
    expect(memberCoverage(team, people, free, "owner")).toEqual({ covered: true, reason: null })
    expect(memberCoverage(team, people, free, "a1")).toEqual({ covered: false, reason: "plan" })
    expect(memberCoverage(team, people, free, "m2")).toEqual({ covered: false, reason: "plan" })
  })

  it("a one-seat plan covers only the owner", () => {
    expect(memberCoverage(team, people, essentials10, "owner").covered).toBe(true)
    expect(memberCoverage(team, people, essentials10, "a1").covered).toBe(false)
  })

  it("someone not in the list isn't covered", () => {
    expect(memberCoverage(team, people, trial, "stranger").covered).toBe(false)
  })

  it("locked access has nothing: no imports covered, no audits, no alerts", () => {
    const locked = lockedAccess(pro100)
    expect(locked.kind).toBe("free")
    expect(locked.pairLimit).toBe(0)
    expect(locked.entitlements.audits).toBe(false)
    expect(locked.entitlements.alertEmails).toBe(0)
    expect(locked.paidPlan).toBe(null)
  })
})

describe("Duty Guard teams: creating and inviting", () => {
  it("a team can be started on the trial or a paid plan, not free, and not when already on one", () => {
    expect(canCreateTeam({ access: trial, teamId: null }).ok).toBe(true)
    expect(canCreateTeam({ access: essentials10, teamId: null }).ok).toBe(true)
    const freeTry = canCreateTeam({ access: free, teamId: null })
    expect(why(freeTry)).toBe("plan")
    const again = canCreateTeam({ access: trial, teamId: "t1" })
    expect(why(again)).toBe("on_team")
  })

  it("trials invite as many people as they like", () => {
    expect(canInvite({ role: "owner", access: trial, members: 30, openInvites: 40, adding: 25 }).ok).toBe(true)
  })

  it("a paid plan invites up to its seats, open invites included", () => {
    expect(canInvite({ role: "owner", access: growth, members: 1, openInvites: 0, adding: 2 }).ok).toBe(true)
    const over = canInvite({ role: "owner", access: growth, members: 1, openInvites: 1, adding: 2 })
    expect(why(over)).toBe("seats")
    const full = canInvite({ role: "admin", access: growth, members: 3, openInvites: 0 })
    expect(why(full)).toBe("seats")
  })

  it("a one-person plan says to upgrade", () => {
    const one = canInvite({ role: "owner", access: essentials10, members: 1, openInvites: 0 })
    expect(msg(one)).toBe("Your plan is for one person. Upgrade to add your team.")
  })

  it("only admins invite", () => {
    const m = canInvite({ role: "member", access: trial, members: 2, openInvites: 0 })
    expect(why(m)).toBe("not_admin")
    expect(canInvite({ role: "admin", access: trial, members: 2, openInvites: 0 }).ok).toBe(true)
  })

  it("nobody invites once the team's plan has ended", () => {
    const r = canInvite({ role: "owner", access: free, members: 2, openInvites: 0 })
    expect(why(r)).toBe("plan")
  })

  it("invite tokens are stored hashed", () => {
    expect(hashToken("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad")
    expect(hashToken("abc") === hashToken("abd")).toBe(false)
  })

  it("emails are cleaned: split on commas, spaces and lines, lower case, once each", () => {
    expect(normalizeEmails("Sam@Acme.com, kim@acme.com\nsam@acme.com ;  ")).toEqual(["sam@acme.com", "kim@acme.com"])
    expect(normalizeEmails([" A@B.co ", "a@b.co"])).toEqual(["a@b.co"])
  })

  it("names a new team after the company domain, or the person", () => {
    expect(defaultTeamName("sam@acmeimports.com", "Sam Lee")).toBe("Acmeimports")
    expect(defaultTeamName("sam@acme.co.uk", null)).toBe("Co")
    expect(defaultTeamName("sam@gmail.com", "Sam Lee")).toBe("Sam's Team")
    expect(defaultTeamName(null, null)).toBe("My Team")
  })

  it("an invite is open until it's used, withdrawn or 7 days pass", () => {
    expect(inviteOpen(invite())).toBe(true)
    expect(inviteOpen(invite({ accepted_at: "2026-01-01" }))).toBe(false)
    expect(inviteOpen(invite({ revoked_at: "2026-01-01" }))).toBe(false)
    expect(inviteOpen(invite({ expires_at: new Date(Date.now() - 1000).toISOString() }))).toBe(false)
  })
})

describe("Duty Guard teams: joining", () => {
  const base = { invite: invite(), email: "sam@acme.com", currentTeamId: null as string | null, paying: "none" as const, teamAccess: trial, members: 2 }
  const reason = (d: ReturnType<typeof canJoin>) => why(d)

  it("joins with a valid invite for their email", () => {
    expect(reason(canJoin(base))).toBe("ok")
    expect(reason(canJoin({ ...base, email: "SAM@acme.com " }))).toBe("ok")
  })

  it("refuses a missing, used, withdrawn or expired invite", () => {
    expect(reason(canJoin({ ...base, invite: null }))).toBe("not_found")
    expect(reason(canJoin({ ...base, invite: invite({ accepted_at: "2026-01-01" }) }))).toBe("used")
    expect(reason(canJoin({ ...base, invite: invite({ revoked_at: "2026-01-01" }) }))).toBe("revoked")
    expect(reason(canJoin({ ...base, invite: invite({ expires_at: new Date(Date.now() - 1).toISOString() }) }))).toBe("expired")
  })

  it("only the invited address joins", () => {
    const d = canJoin({ ...base, email: "other@acme.com" })
    expect(reason(d)).toBe("wrong_email")
    expect(msg(d)).toBe("This invite is for sam@acme.com. Sign in with that email to join.")
  })

  it("one team at a time: leave the other first", () => {
    expect(reason(canJoin({ ...base, currentTeamId: "t2" }))).toBe("on_team")
    expect(reason(canJoin({ ...base, currentTeamId: "t1" }))).toBe("already_member")
  })

  it("someone paying for their own plan cancels first; a cancelled plan running out is fine", () => {
    expect(reason(canJoin({ ...base, paying: "active" }))).toBe("paying")
    expect(reason(canJoin({ ...base, paying: "cancelling" }))).toBe("ok")
  })

  it("refuses when the team's plan has ended, or has no seat left", () => {
    expect(reason(canJoin({ ...base, teamAccess: free }))).toBe("plan")
    expect(reason(canJoin({ ...base, teamAccess: growth, members: 3 }))).toBe("seats")
    expect(reason(canJoin({ ...base, teamAccess: growth, members: 2 }))).toBe("ok")
    expect(reason(canJoin({ ...base, teamAccess: essentials10, members: 1 }))).toBe("seats")
  })
})

describe("Duty Guard teams: managing people", () => {
  const owner = member("owner", "admin")
  const admin = member("a1", "admin")
  const m = member("m2")
  const reason = (d: ReturnType<typeof canChangeMember>) => why(d)

  it("admins remove, promote and demote others and set their access", () => {
    for (const change of ["remove", "make_admin", "make_member", "set_view", "set_edit"] as const) {
      expect(reason(canChangeMember({ team, actor: admin, target: m, change }))).toBe("ok")
      expect(reason(canChangeMember({ team, actor: owner, target: m, change }))).toBe("ok")
    }
    expect(reason(canChangeMember({ team, actor: owner, target: admin, change: "make_member" }))).toBe("ok")
  })

  it("members manage nobody", () => {
    expect(reason(canChangeMember({ team, actor: m, target: admin, change: "remove" }))).toBe("not_admin")
    expect(reason(canChangeMember({ team, actor: m, target: member("m3"), change: "set_view" }))).toBe("not_admin")
  })

  it("nobody changes their own role or access", () => {
    expect(reason(canChangeMember({ team, actor: admin, target: admin, change: "make_member" }))).toBe("self")
    expect(reason(canChangeMember({ team, actor: admin, target: admin, change: "set_view" }))).toBe("self")
    expect(reason(canChangeMember({ team, actor: owner, target: owner, change: "remove" }))).toBe("self")
  })

  it("the owner can't be removed or changed by admins", () => {
    for (const change of ["remove", "make_member", "set_view"] as const) {
      expect(reason(canChangeMember({ team, actor: admin, target: owner, change }))).toBe("owner")
    }
  })

  it("admins always edit: make them a member before view only", () => {
    expect(reason(canChangeMember({ team, actor: owner, target: admin, change: "set_view" }))).toBe("admin_edits")
  })

  it("whoever pays for the team's plan can't be removed", () => {
    expect(reason(canChangeMember({ team, actor: owner, target: admin, change: "remove", targetPays: true }))).toBe("payer")
  })

  it("only the owner hands the team over, to someone else on it", () => {
    expect(reason(canChangeMember({ team, actor: owner, target: m, change: "transfer" }))).toBe("ok")
    expect(reason(canChangeMember({ team, actor: admin, target: m, change: "transfer" }))).toBe("not_owner")
    expect(reason(canChangeMember({ team, actor: owner, target: owner, change: "transfer" }))).toBe("self")
    expect(reason(canChangeMember({ team, actor: owner, target: null, change: "transfer" }))).toBe("not_member")
  })

  it("the owner hands over before leaving; a payer can't leave", () => {
    const o = canLeave({ team, userId: "owner", pays: false })
    expect(why(o)).toBe("owner")
    const p = canLeave({ team, userId: "a1", pays: true })
    expect(why(p)).toBe("payer")
    expect(canLeave({ team, userId: "m2", pays: false }).ok).toBe(true)
  })

  it("only the owner changes the plan; someone on no team buys their own", () => {
    expect(canChangePlan(team, "owner").ok).toBe(true)
    expect(canChangePlan(team, "a1").ok).toBe(false)
    expect(canChangePlan(null, "anyone").ok).toBe(true)
  })
})

describe("Duty Guard teams: in the browser", () => {
  const info = (over: Partial<TeamInfo> = {}): TeamInfo => ({
    id: "t1",
    name: "Acme",
    workspace: true,
    role: "member",
    access: "edit",
    covered: true,
    lockedReason: null,
    seats: 3,
    members: 2,
    ownerName: "Pat",
    billedTo: null,
    ...over,
  })
  const withTeam = (access: TrackerAccess, team: TeamInfo | null): TrackerAccess => ({ ...access, team })

  it("plans, prices and sales show to people on their own and to a team's owner only", () => {
    expect(managesPlan(trial)).toBe(true)
    expect(managesPlan(withTeam(trial, null))).toBe(true)
    expect(managesPlan(withTeam(trial, info({ role: "owner" })))).toBe(true)
    expect(managesPlan(withTeam(trial, info({ role: "admin" })))).toBe(false)
    expect(managesPlan(withTeam(trial, info({ role: "member", covered: false })))).toBe(false)
    // A Classify team that hasn't set up Duty Guard: everyone still buys their own
    expect(managesPlan(withTeam(trial, info({ role: "member", workspace: false })))).toBe(true)
  })

  it("people without a team edit their own data, as before", () => {
    expect(canEditWorkspace(trial)).toBe(true)
    expect(canEditWorkspace(withTeam(trial, null))).toBe(true)
  })

  it("view-only and uncovered members can't edit the team's data", () => {
    expect(canEditWorkspace(withTeam(trial, info()))).toBe(true)
    expect(canEditWorkspace(withTeam(trial, info({ access: "view" })))).toBe(false)
    expect(canEditWorkspace(withTeam(trial, info({ covered: false })))).toBe(false)
  })

  it("on a Classify team without the workspace, people edit their own data", () => {
    expect(canEditWorkspace(withTeam(trial, info({ workspace: false, access: "view" })))).toBe(true)
  })

  it("nudges trial and multi-seat accounts without a team to invite theirs", () => {
    expect(shouldNudgeInvite(trial)).toBe(true)
    expect(shouldNudgeInvite(growth)).toBe(true)
    expect(shouldNudgeInvite(essentials10)).toBe(false)
    expect(shouldNudgeInvite(free)).toBe(false)
  })

  it("nudges a team's admin while it's just them, not members or full teams", () => {
    expect(shouldNudgeInvite(withTeam(trial, info({ role: "owner", members: 1, seats: null })))).toBe(true)
    expect(shouldNudgeInvite(withTeam(trial, info({ role: "owner", members: 3, seats: null })))).toBe(false)
    expect(shouldNudgeInvite(withTeam(trial, info({ role: "member", members: 1 })))).toBe(false)
  })
})

describe("Duty Guard teams: trial extensions", () => {
  it("an override later than the trial's end wins", () => {
    const started = "2027-01-10T15:00:00Z"
    expect(trialEndsAt(started)).toBe("2027-01-17T15:00:00.000Z")
    expect(trialEndsAt(started, "2027-02-01T00:00:00Z")).toBe("2027-02-01T00:00:00.000Z")
  })

  it("an earlier override never shortens the trial", () => {
    expect(trialEndsAt("2027-01-10T15:00:00Z", "2027-01-11T00:00:00Z")).toBe("2027-01-17T15:00:00.000Z")
  })

  it("without a start, there's no end, override or not", () => {
    expect(trialEndsAt(null, "2027-02-01T00:00:00Z")).toBe(null)
  })

  it("an extended trial is still a trial after its normal end", () => {
    const access = trackerAccessFrom({ usage: NO_USAGE, activePlans: [], trialStartedAt: "2027-01-10T15:00:00Z", trialEndsOverride: "2027-03-01T00:00:00Z", now: Date.parse("2027-02-01T00:00:00Z") })
    expect(access.kind).toBe("trial")
    const without = trackerAccessFrom({ usage: NO_USAGE, activePlans: [], trialStartedAt: "2027-01-10T15:00:00Z", now: Date.parse("2027-02-01T00:00:00Z") })
    expect(without.kind).toBe("free")
  })
})

describe("Duty Guard teams: emails and names", () => {
  it("an extended trial's emails follow its new end", () => {
    const started = "2026-11-20T00:00:00Z"
    const created = "2026-11-19T00:00:00Z"
    const now = new Date("2026-11-26T12:00:00Z")
    // A week's trial ends Nov 27: the last-day email
    expect(pickTrialEmail({ startedAt: started, createdAt: created, sent: new Set(), now })?.key).toBe("trial_ending_1")
    // Extended to Dec 10: nothing ending yet
    const extended = pickTrialEmail({ startedAt: started, endsOverride: "2026-12-10T23:59:59Z", createdAt: created, sent: new Set(["trial_lesson_alerts", "trial_lesson_savings"]), now })
    expect(extended?.key ?? null).toBe(null)
    expect(pickTrialEmail({ startedAt: started, endsOverride: "2026-12-10T23:59:59Z", createdAt: created, sent: new Set(["trial_lesson_alerts", "trial_lesson_savings"]), now: new Date("2026-12-10T12:00:00Z") })?.key).toBe("trial_ending_1")
  })

  it("team names: plain words kept, links and markup dropped", () => {
    expect(cleanTeamName("Acme Imports")).toBe("Acme Imports")
    expect(cleanTeamName("  Acme   Co. ")).toBe("Acme Co.")
    expect(cleanTeamName("Claim at http://x.y/z")).toBe("Claim at")
    expect(cleanTeamName("go to evil.com now")).toBe("go to now")
    expect(cleanTeamName("<script>")).toBe("script")
    expect(cleanTeamName("x".repeat(100)).length).toBe(80)
    expect(cleanTeamName(null)).toBe("")
  })
})
