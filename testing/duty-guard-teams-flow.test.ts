import { describe, it, expect } from "./test-runner"
import { addUser, asService, failsAsUser, makeDb } from "./db/pg"
import { fakeSupabase } from "./db/fakeSupabase"
import { readScope, readTrackerAccess } from "../libs/tariff-tracker/access"
import { canChangePlan, managesPlan } from "../libs/tariff-tracker/team"
import { acceptInvite, changeMember, createTeam, extendTrial, invite, leaveTeam, readInvite, revokeInvite, setUpWorkspace, teamOverview } from "../libs/tariff-tracker/teamActions"
import { PricingPlan } from "../types"
import { forClassify, UserRole } from "../libs/supabase/user"
import { adminAddPeople, adminChangeMember, adminCreateTeam, adminRenameTeam, adminResendInvite, adminRevokeInvite, adminSetUpWorkspace } from "../libs/tariff-tracker/adminTeamActions"
import { loadAdminTeams } from "../libs/admin/teams"

// Teams end to end: the server code (libs/tariff-tracker/access.ts, teamActions.ts) against the real
// migrations in an in-memory Postgres. Each test builds its own people.

const DAY = 86_400_000
const iso = (ms: number) => new Date(ms).toISOString()

const setup = async () => {
  const pg = await makeDb()
  const db = fakeSupabase(pg)
  const sent: { email: string; token: string; teamName: string; inviterName: string; admin: boolean; viewOnly: boolean }[] = []
  const send = async (m: (typeof sent)[number]) => {
    sent.push(m)
  }
  // Someone on the trial (started 2 days ago), with their own imports, an entry, a saving and a check
  const person = async (opts: { trial?: "on" | "ended" | "none"; plan?: PricingPlan; data?: boolean } = {}) => {
    const id = await addUser(pg)
    if (opts.trial !== "none") {
      const started = opts.trial === "ended" ? Date.now() - 90 * DAY : Date.now() - 2 * DAY
      await asService(pg, "INSERT INTO tracker_onboarding (user_id, trial_started_at) VALUES ($1, $2)", [id, iso(started)])
    }
    if (opts.plan) await asService(pg, "INSERT INTO purchases (user_id, product_name, expires_at) VALUES ($1, $2, $3)", [id, opts.plan, iso(Date.now() + 30 * DAY)])
    if (opts.data) {
      await asService(pg, `INSERT INTO tracker_catalogs (user_id, items) VALUES ($1, '{"version":1,"items":[{"code":"6110202010","country":"CN"}]}'::jsonb)`, [id])
      await asService(pg, "INSERT INTO tracker_entries (user_id, hts_code, country, entry_date, customs_value, duty_paid) VALUES ($1, '6110202010', 'CN', '2026-10-01', 1000, 100)", [id])
      await asService(
        pg,
        "INSERT INTO tracker_opportunities (user_id, product_key, kind, option_ref, title, rate_before, rate_after, usd_per_shipment) VALUES ($1, '6110202010-CN', 'origin', 'VN', 'Move to Vietnam', 25, 10, 100)",
        [id]
      )
      await asService(pg, "INSERT INTO tracker_checks (user_id, kind, ref) VALUES ($1, 'savings', '6110202010-CN')", [id])
    }
    const [{ email }] = await asService<{ email: string }>(pg, "SELECT email FROM users WHERE id = $1", [id])
    return { id, email }
  }
  const tokenFor = (email: string) => sent.filter((s) => s.email === email).slice(-1)[0]?.token
  const noSub = async (): Promise<null> => null
  return { pg, db, sent, send, person, tokenFor, noSub }
}

const ok = <T extends { ok: boolean }>(r: T) => {
  if (!r.ok) throw new Error(`Expected ok, got ${JSON.stringify(r)}`)
  return r as Extract<T, { ok: true }>
}
const refused = (r: { ok: boolean; reason?: string }) => (r.ok ? "ok" : r.reason)

describe("Duty Guard teams flow: people on their own are unchanged", () => {
  it("a trial account reads as before, with no team", async () => {
    const { db, person } = await setup()
    const me = await person({ data: true })
    const access = await readTrackerAccess(db, me.id)
    expect(access.kind).toBe("trial")
    expect(access.pairLimit).toBe(500)
    expect(access.usage.savingsChecked).toEqual(["6110202010-CN"])
    expect(access.team === undefined).toBe(true)
    expect(await readScope(db, me.id)).toEqual({ kind: "personal", userId: me.id })
  })

  it("a paid account reads its plan, an ended trial reads free", async () => {
    const { db, person } = await setup()
    const payer = await person({ plan: PricingPlan.DUTY_GUARD_PRO_25 })
    expect((await readTrackerAccess(db, payer.id)).paidPlan).toBe(PricingPlan.DUTY_GUARD_PRO_25)
    const lapsed = await person({ trial: "ended" })
    expect((await readTrackerAccess(db, lapsed.id)).kind).toBe("free")
  })

  it("someone who never added imports is on the trial with no end date", async () => {
    const { db, person } = await setup()
    const fresh = await person({ trial: "none" })
    const access = await readTrackerAccess(db, fresh.id)
    expect(access.kind).toBe("trial")
    expect(access.trialEndsAt).toBe(null)
  })
})

describe("Duty Guard teams flow: starting a team", () => {
  it("the first invite makes the team: the inviter owns it, as an admin, and their data moves in", async () => {
    const { pg, db, send, sent, person } = await setup()
    const me = await person({ data: true })
    const res = ok(await invite(db, me.id, { emails: "kim@acme.com", teamName: "Acme" }, send))
    expect(res.created).toBe(true)
    expect(res.results[0].status).toBe("invited")
    expect(sent.length).toBe(1)
    expect(sent[0].teamName).toBe("Acme")
    const [u] = await asService<{ team_id: string; role: string; team_access: string }>(pg, "SELECT team_id, role, team_access FROM users WHERE id = $1", [me.id])
    expect(u.team_id).toBe(res.teamId)
    expect(u.role).toBe("admin")
    const [t] = await asService<{ owner_id: string; duty_guard_at: string | null }>(pg, "SELECT owner_id, duty_guard_at FROM teams WHERE id = $1", [res.teamId])
    expect(t.owner_id).toBe(me.id)
    expect(t.duty_guard_at !== null).toBe(true)
    // Moved: the catalog into the team's, every row tagged with the team
    expect((await asService(pg, "SELECT 1 FROM tracker_catalogs WHERE user_id = $1", [me.id])).length).toBe(0)
    expect((await asService(pg, "SELECT 1 FROM tracker_team_catalogs WHERE team_id = $1", [res.teamId])).length).toBe(1)
    for (const table of ["tracker_entries", "tracker_opportunities", "tracker_checks"]) {
      expect((await asService(pg, `SELECT 1 FROM ${table} WHERE user_id = $1 AND team_id IS NULL`, [me.id])).length).toBe(0)
      expect((await asService(pg, `SELECT 1 FROM ${table} WHERE team_id = $1`, [res.teamId])).length).toBe(1)
    }
  })

  it("the team carries on the creator's trial, checks and all", async () => {
    const { db, send, person } = await setup()
    const me = await person({ data: true })
    const before = await readTrackerAccess(db, me.id)
    ok(await invite(db, me.id, { emails: "kim@acme.com" }, send))
    const after = await readTrackerAccess(db, me.id)
    expect(after.kind).toBe("trial")
    expect(after.trialEndsAt).toBe(before.trialEndsAt)
    expect(after.usage.savingsChecked).toEqual(["6110202010-CN"])
    expect(after.team?.role).toBe("owner")
    expect(after.team?.covered).toBe(true)
    expect(after.team?.members).toBe(1)
    expect(after.team?.seats).toBe(null)
  })

  it("a paying owner's plan covers the team", async () => {
    const { db, send, person } = await setup()
    const me = await person({ plan: PricingPlan.DUTY_GUARD_ESSENTIALS_100, trial: "ended" })
    ok(await invite(db, me.id, { emails: ["a@acme.com", "b@acme.com"] }, send))
    const access = await readTrackerAccess(db, me.id)
    expect(access.paidPlan).toBe(PricingPlan.DUTY_GUARD_ESSENTIALS_100)
    expect(access.team?.seats).toBe(6)
  })

  it("the free plan can't start a team, and nothing is made", async () => {
    const { pg, db, send, person } = await setup()
    const me = await person({ trial: "ended" })
    expect(refused(await invite(db, me.id, { emails: "kim@acme.com" }, send))).toBe("plan")
    expect((await asService(pg, "SELECT 1 FROM teams WHERE owner_id = $1", [me.id])).length).toBe(0)
  })

  it("a one-person plan can't invite, and no empty team is left behind", async () => {
    const { pg, db, send, person } = await setup()
    const me = await person({ plan: PricingPlan.DUTY_GUARD_PRO_10, trial: "ended" })
    expect(refused(await invite(db, me.id, { emails: "kim@acme.com" }, send))).toBe("seats")
    expect((await asService(pg, "SELECT 1 FROM teams WHERE owner_id = $1", [me.id])).length).toBe(0)
  })

  it("a paid plan's seats count people and open invites", async () => {
    const { db, send, person } = await setup()
    const me = await person({ plan: PricingPlan.DUTY_GUARD_ESSENTIALS_25, trial: "ended" })
    ok(await invite(db, me.id, { emails: ["a@acme.com", "b@acme.com"] }, send))
    expect(refused(await invite(db, me.id, { emails: "c@acme.com" }, send))).toBe("seats")
    // Withdrawing one frees its seat
    const overview = await teamOverview(db, me.id)
    ok(await revokeInvite(db, me.id, overview!.invites[0].id))
    ok(await invite(db, me.id, { emails: "c@acme.com" }, send))
  })

  it("inviting the same address again renews the invite with a new link; the old link stops working", async () => {
    const { db, send, person, tokenFor } = await setup()
    const me = await person()
    ok(await invite(db, me.id, { emails: "kim@acme.com" }, send))
    const first = tokenFor("kim@acme.com")
    const again = ok(await invite(db, me.id, { emails: "kim@acme.com" }, send))
    expect(again.results[0].status).toBe("resent")
    expect(await readInvite(db, first)).toBe(null)
    expect((await readInvite(db, tokenFor("kim@acme.com")))?.invite.email).toBe("kim@acme.com")
  })

  it("people already on the team and bad addresses aren't invited", async () => {
    const { db, send, person } = await setup()
    const me = await person()
    const res = ok(await invite(db, me.id, { emails: [me.email, "not-an-email", "kim@acme.com"] }, send))
    expect(res.results.map((r) => r.status)).toEqual(["member", "invalid", "invited"])
  })

  it("members can't invite", async () => {
    const { db, send, person, tokenFor } = await setup()
    const owner = await person()
    const kim = await person()
    ok(await invite(db, owner.id, { emails: kim.email }, send))
    ok(await acceptInvite(db, kim.id, tokenFor(kim.email), async () => null))
    expect(refused(await invite(db, kim.id, { emails: "x@acme.com" }, send))).toBe("not_admin")
  })
})

describe("Duty Guard teams flow: joining", () => {
  it("joining shares the team's plan and data; the joiner's own data stays apart", async () => {
    const { pg, db, send, person, tokenFor, noSub } = await setup()
    const owner = await person({ data: true })
    const kim = await person({ data: true })
    const { teamId } = ok(await invite(db, owner.id, { emails: kim.email, access: "view" }, send))
    ok(await acceptInvite(db, kim.id, tokenFor(kim.email), noSub))
    const access = await readTrackerAccess(db, kim.id)
    expect(access.team?.id).toBe(teamId)
    expect(access.team?.role).toBe("member")
    expect(access.team?.access).toBe("view")
    expect(access.team?.covered).toBe(true)
    expect(access.kind).toBe("trial")
    // The team's checks, not Kim's own
    expect(access.usage.savingsChecked).toEqual(["6110202010-CN"])
    expect(await readScope(db, kim.id)).toEqual({ kind: "team", teamId })
    // Kim's own data: still there, still personal
    expect((await asService(pg, "SELECT 1 FROM tracker_catalogs WHERE user_id = $1", [kim.id])).length).toBe(1)
    expect((await asService(pg, "SELECT 1 FROM tracker_entries WHERE user_id = $1 AND team_id IS NULL", [kim.id])).length).toBe(1)
  })

  it("the link works once", async () => {
    const { db, send, person, tokenFor, noSub } = await setup()
    const owner = await person()
    const kim = await person()
    const other = await person()
    ok(await invite(db, owner.id, { emails: kim.email }, send))
    const token = tokenFor(kim.email)
    ok(await acceptInvite(db, kim.id, token, noSub))
    expect(refused(await acceptInvite(db, kim.id, token, noSub))).toBe("used")
    expect(refused(await acceptInvite(db, other.id, token, noSub))).toBe("used")
  })

  it("only the invited address joins", async () => {
    const { db, send, person, tokenFor, noSub } = await setup()
    const owner = await person()
    const other = await person()
    ok(await invite(db, owner.id, { emails: "kim@acme.com" }, send))
    expect(refused(await acceptInvite(db, other.id, tokenFor("kim@acme.com"), noSub))).toBe("wrong_email")
  })

  it("an expired or withdrawn invite doesn't work", async () => {
    const { pg, db, send, person, tokenFor, noSub } = await setup()
    const owner = await person()
    const kim = await person()
    const lee = await person()
    ok(await invite(db, owner.id, { emails: [kim.email, lee.email] }, send))
    await asService(pg, "UPDATE team_invites SET expires_at = now() - interval '1 minute' WHERE email = $1", [kim.email])
    expect(refused(await acceptInvite(db, kim.id, tokenFor(kim.email), noSub))).toBe("expired")
    const overview = await teamOverview(db, owner.id)
    ok(await revokeInvite(db, owner.id, overview!.invites.find((i) => i.email === lee.email)!.id))
    expect(refused(await acceptInvite(db, lee.id, tokenFor(lee.email), noSub))).toBe("revoked")
  })

  it("an expired invite can be sent again", async () => {
    const { pg, db, send, person, tokenFor, noSub } = await setup()
    const owner = await person()
    const kim = await person()
    ok(await invite(db, owner.id, { emails: kim.email }, send))
    await asService(pg, "UPDATE team_invites SET expires_at = now() - interval '1 minute' WHERE email = $1", [kim.email])
    ok(await invite(db, owner.id, { emails: kim.email }, send))
    ok(await acceptInvite(db, kim.id, tokenFor(kim.email), noSub))
  })

  it("someone paying for their own plan cancels first; once cancelled they can join", async () => {
    const { pg, db, send, person, tokenFor } = await setup()
    const owner = await person()
    const payer = await person({ plan: PricingPlan.DUTY_GUARD_PRO_25 })
    await asService(pg, "UPDATE users SET stripe_customer_id = 'cus_1' WHERE id = $1", [payer.id])
    ok(await invite(db, owner.id, { emails: payer.email }, send))
    const token = tokenFor(payer.email)
    expect(refused(await acceptInvite(db, payer.id, token, async () => ({ cancelsAt: null })))).toBe("paying")
    ok(await acceptInvite(db, payer.id, token, async () => ({ cancelsAt: iso(Date.now() + 10 * DAY) })))
    // Their own plan running out doesn't cover the team
    expect((await readTrackerAccess(db, payer.id)).kind).toBe("trial")
  })

  it("someone on another team leaves it first", async () => {
    const { db, send, person, tokenFor, noSub } = await setup()
    const a = await person()
    const b = await person()
    const kim = await person()
    ok(await invite(db, a.id, { emails: kim.email }, send))
    ok(await acceptInvite(db, kim.id, tokenFor(kim.email), noSub))
    ok(await invite(db, b.id, { emails: kim.email }, send))
    expect(refused(await acceptInvite(db, kim.id, tokenFor(kim.email), noSub))).toBe("on_team")
    ok(await leaveTeam(db, kim.id))
    ok(await acceptInvite(db, kim.id, tokenFor(kim.email), noSub))
  })

  it("the last seat goes to one person", async () => {
    const { pg, db, send, person, tokenFor, noSub } = await setup()
    const owner = await person({ plan: PricingPlan.DUTY_GUARD_ESSENTIALS_25, trial: "ended" })
    const a = await person()
    const b = await person()
    const c = await person()
    ok(await invite(db, owner.id, { emails: [a.email, b.email] }, send))
    ok(await acceptInvite(db, a.id, tokenFor(a.email), noSub))
    ok(await acceptInvite(db, b.id, tokenFor(b.email), noSub))
    // A seat-less invite (made directly, past the limit) is refused at the door
    await asService(pg, "INSERT INTO team_invites (team_id, email, token_hash, expires_at) SELECT team_id, $1, 'x', now() + interval '1 day' FROM users WHERE id = $2", [c.email, owner.id])
    const { hashToken } = await import("../libs/tariff-tracker/teamActions")
    await asService(pg, "UPDATE team_invites SET token_hash = $1 WHERE email = $2", [hashToken("raw-c"), c.email])
    expect(refused(await acceptInvite(db, c.id, "raw-c", noSub))).toBe("seats")
  })

  it("someone joining as an admin becomes one", async () => {
    const { db, send, person, tokenFor, noSub } = await setup()
    const owner = await person()
    const kim = await person()
    ok(await invite(db, owner.id, { emails: kim.email, role: "admin", access: "view" }, send))
    ok(await acceptInvite(db, kim.id, tokenFor(kim.email), noSub))
    const access = await readTrackerAccess(db, kim.id)
    expect(access.team?.role).toBe("admin")
    // Admins always edit
    expect(access.team?.access).toBe("edit")
  })
})

describe("Duty Guard teams flow: leaving and managing", () => {
  const team = async () => {
    const s = await setup()
    const owner = await s.person({ data: true })
    const kim = await s.person({ data: true })
    const lee = await s.person()
    ok(await invite(s.db, owner.id, { emails: [kim.email, lee.email] }, s.send))
    ok(await acceptInvite(s.db, kim.id, s.tokenFor(kim.email), s.noSub))
    ok(await acceptInvite(s.db, lee.id, s.tokenFor(lee.email), s.noSub))
    return { ...s, owner, kim, lee }
  }

  it("someone who leaves gets their own data and plan back; the team keeps what they made", async () => {
    const { pg, db, kim } = await team()
    const [{ team_id }] = await asService<{ team_id: string }>(pg, "SELECT team_id FROM users WHERE id = $1", [kim.id])
    await asService(pg, "INSERT INTO tracker_entries (user_id, team_id, hts_code, country, entry_date, customs_value, duty_paid) VALUES ($1, $2, '9403', 'VN', '2026-11-01', 500, 0)", [kim.id, team_id])
    ok(await leaveTeam(db, kim.id))
    const access = await readTrackerAccess(db, kim.id)
    expect(access.team === undefined).toBe(true)
    expect(await readScope(db, kim.id)).toEqual({ kind: "personal", userId: kim.id })
    expect((await asService(pg, "SELECT 1 FROM tracker_entries WHERE team_id = $1 AND user_id = $2", [team_id, kim.id])).length).toBe(1)
    expect((await asService(pg, "SELECT 1 FROM tracker_catalogs WHERE user_id = $1", [kim.id])).length).toBe(1)
  })

  it("the owner can't leave without handing over", async () => {
    const { db, owner } = await team()
    expect(refused(await leaveTeam(db, owner.id))).toBe("owner")
  })

  it("admins remove people; members can't; nobody removes the owner", async () => {
    const { pg, db, owner, kim, lee } = await team()
    expect(refused(await changeMember(db, kim.id, lee.id, "remove"))).toBe("not_admin")
    ok(await changeMember(db, owner.id, kim.id, "make_admin"))
    expect(refused(await changeMember(db, kim.id, owner.id, "remove"))).toBe("owner")
    ok(await changeMember(db, kim.id, lee.id, "remove"))
    const [u] = await asService<{ team_id: string | null; role: string }>(pg, "SELECT team_id, role FROM users WHERE id = $1", [lee.id])
    expect(u.team_id).toBe(null)
    expect(u.role).toBe("user")
  })

  it("admins set others' access but not their own", async () => {
    const { db, owner, kim, lee } = await team()
    ok(await changeMember(db, owner.id, lee.id, "set_view"))
    expect((await readTrackerAccess(db, lee.id)).team?.access).toBe("view")
    ok(await changeMember(db, owner.id, kim.id, "make_admin"))
    expect(refused(await changeMember(db, kim.id, kim.id, "make_member"))).toBe("self")
    ok(await changeMember(db, kim.id, lee.id, "set_edit"))
    expect((await readTrackerAccess(db, lee.id)).team?.access).toBe("edit")
  })

  it("the owner hands over: the new owner owns it, the old one stays an admin, and the old owner's plan still covers the team", async () => {
    const { pg, db, person, send, tokenFor, noSub } = await setup()
    const owner = await person({ plan: PricingPlan.DUTY_GUARD_PRO_100, trial: "ended" })
    const kim = await person()
    ok(await invite(db, owner.id, { emails: kim.email }, send))
    ok(await acceptInvite(db, kim.id, tokenFor(kim.email), noSub))
    expect(refused(await changeMember(db, kim.id, owner.id, "transfer"))).toBe("not_owner")
    ok(await changeMember(db, owner.id, kim.id, "transfer"))
    const kimAccess = await readTrackerAccess(db, kim.id)
    expect(kimAccess.team?.role).toBe("owner")
    expect(kimAccess.paidPlan).toBe(PricingPlan.DUTY_GUARD_PRO_100)
    expect(kimAccess.team?.billedTo).toBe(owner.email)
    expect((await readTrackerAccess(db, owner.id)).team?.role).toBe("admin")
    const [t] = await asService<{ billing_user_id: string }>(pg, "SELECT billing_user_id FROM teams WHERE owner_id = $1", [kim.id])
    expect(t.billing_user_id).toBe(owner.id)
    // Whoever pays can't be removed or leave
    expect(refused(await changeMember(db, kim.id, owner.id, "remove"))).toBe("payer")
    expect(refused(await leaveTeam(db, owner.id))).toBe("payer")
  })

  it("Team tab: everyone, with roles and coverage; invites only for admins", async () => {
    const { db, send, owner, kim } = await team()
    ok(await invite(db, owner.id, { emails: "new@acme.com" }, send))
    const forOwner = await teamOverview(db, owner.id)
    expect(forOwner!.members.length).toBe(3)
    expect(forOwner!.members[0].role).toBe("owner")
    expect(forOwner!.invites.map((i) => i.email)).toEqual(["new@acme.com"])
    const forKim = await teamOverview(db, kim.id)
    expect(forKim!.invites.length).toBe(0)
    expect(forKim!.members.find((m) => m.you)!.id).toBe(kim.id)
  })
})

describe("Duty Guard teams flow: when the plan runs out", () => {
  it("a trial that ends locks everyone but the owner, who's on the free plan", async () => {
    const { pg, db, person, send, tokenFor, noSub } = await setup()
    const owner = await person()
    const kim = await person()
    ok(await invite(db, owner.id, { emails: kim.email }, send))
    ok(await acceptInvite(db, kim.id, tokenFor(kim.email), noSub))
    await asService(pg, "UPDATE teams SET trial_started_at = now() - interval '90 days' WHERE owner_id = $1", [owner.id])
    const kimAccess = await readTrackerAccess(db, kim.id)
    expect(kimAccess.team?.covered).toBe(false)
    expect(kimAccess.team?.lockedReason).toBe("plan")
    expect(kimAccess.pairLimit).toBe(0)
    const ownerAccess = await readTrackerAccess(db, owner.id)
    expect(ownerAccess.kind).toBe("free")
    expect(ownerAccess.team?.covered).toBe(true)
  })

  it("buying a plan with fewer seats than people covers the earliest", async () => {
    const { pg, db, person, send, tokenFor, noSub } = await setup()
    const owner = await person()
    const others = [await person(), await person(), await person()]
    ok(await invite(db, owner.id, { emails: others.map((o) => o.email) }, send))
    for (const [i, o] of others.entries()) {
      ok(await acceptInvite(db, o.id, tokenFor(o.email), noSub))
      await asService(pg, "UPDATE users SET team_joined_at = $1 WHERE id = $2", [iso(Date.now() - (10 - i) * DAY), o.id])
    }
    await asService(pg, "UPDATE teams SET trial_started_at = now() - interval '90 days' WHERE owner_id = $1", [owner.id])
    await asService(pg, "INSERT INTO purchases (user_id, product_name, expires_at) VALUES ($1, $2, now() + interval '30 days')", [owner.id, PricingPlan.DUTY_GUARD_ESSENTIALS_25])
    const covered = await Promise.all(others.map(async (o) => (await readTrackerAccess(db, o.id)).team?.covered))
    expect(covered).toEqual([true, true, false])
    expect((await readTrackerAccess(db, others[2].id)).team?.lockedReason).toBe("seats")
  })

  it("the admin extends a team's trial", async () => {
    const { pg, db, person, send, tokenFor, noSub } = await setup()
    const owner = await person()
    const kim = await person()
    const { teamId } = ok(await invite(db, owner.id, { emails: kim.email }, send))
    ok(await acceptInvite(db, kim.id, tokenFor(kim.email), noSub))
    await asService(pg, "UPDATE teams SET trial_started_at = now() - interval '90 days' WHERE id = $1", [teamId])
    expect((await readTrackerAccess(db, kim.id)).team?.covered).toBe(false)
    ok(await extendTrial(db, { teamId }, iso(Date.now() + 14 * DAY), null))
    const access = await readTrackerAccess(db, kim.id)
    expect(access.kind).toBe("trial")
    expect(access.team?.covered).toBe(true)
  })

  it("the admin extends one person's trial, even before it started", async () => {
    const { db, person } = await setup()
    const lapsed = await person({ trial: "ended" })
    ok(await extendTrial(db, { userId: lapsed.id }, iso(Date.now() + 7 * DAY), null))
    expect((await readTrackerAccess(db, lapsed.id)).kind).toBe("trial")
    const none = await person({ trial: "none" })
    ok(await extendTrial(db, { userId: none.id }, iso(Date.now() + 30 * DAY), null))
    const access = await readTrackerAccess(db, none.id)
    expect(access.kind).toBe("trial")
    expect(Date.parse(access.trialEndsAt!) > Date.now() + 29 * DAY).toBe(true)
  })
})

describe("Duty Guard teams flow: teams from Classify", () => {
  const classifyTeam = async () => {
    const s = await setup()
    const [{ id: teamId }] = await asService<{ id: string }>(s.pg, "INSERT INTO teams (name) VALUES ('Classify Co') RETURNING id")
    const admin = await s.person({ data: true })
    const member = await s.person({ data: true })
    await asService(s.pg, "UPDATE users SET team_id = $1, role = 'admin' WHERE id = $2", [teamId, admin.id])
    await asService(s.pg, "UPDATE users SET team_id = $1 WHERE id = $2", [teamId, member.id])
    return { ...s, teamId, admin, member }
  }

  it("until it's set up, everyone keeps their own data and plan, and sees the team", async () => {
    const { db, member } = await classifyTeam()
    const access = await readTrackerAccess(db, member.id)
    expect(access.kind).toBe("trial")
    expect(access.team?.workspace).toBe(false)
    expect(await readScope(db, member.id)).toEqual({ kind: "personal", userId: member.id })
  })

  it("only an admin sets it up; they own it and bring their data, others keep theirs apart", async () => {
    const { pg, db, teamId, admin, member } = await classifyTeam()
    expect(refused(await setUpWorkspace(db, member.id))).toBe("not_admin")
    ok(await setUpWorkspace(db, admin.id))
    const [t] = await asService<{ owner_id: string }>(pg, "SELECT owner_id FROM teams WHERE id = $1", [teamId])
    expect(t.owner_id).toBe(admin.id)
    expect((await asService(pg, "SELECT 1 FROM tracker_team_catalogs WHERE team_id = $1", [teamId])).length).toBe(1)
    expect((await asService(pg, "SELECT 1 FROM tracker_catalogs WHERE user_id = $1", [member.id])).length).toBe(1)
    expect(await readScope(db, member.id)).toEqual({ kind: "team", teamId })
  })

  it("inviting from a Classify team sets it up first", async () => {
    const { db, send, teamId, admin } = await classifyTeam()
    const res = ok(await invite(db, admin.id, { emails: "new@acme.com" }, send))
    expect(res.teamId).toBe(teamId)
    expect(res.created).toBe(false)
    expect((await readTrackerAccess(db, admin.id)).team?.workspace).toBe(true)
  })

  it("it isn't set up while someone else on it pays for their own Duty Guard plan", async () => {
    const { pg, db, admin, member } = await classifyTeam()
    await asService(pg, "INSERT INTO purchases (user_id, product_name, expires_at) VALUES ($1, $2, now() + interval '30 days')", [member.id, PricingPlan.DUTY_GUARD_PRO_25])
    expect(refused(await setUpWorkspace(db, admin.id))).toBe("member_paying")
  })

  it("a Classify purchase doesn't cover Duty Guard", async () => {
    const { pg, db, admin } = await classifyTeam()
    await asService(pg, "UPDATE tracker_onboarding SET trial_started_at = now() - interval '90 days' WHERE user_id = $1", [admin.id])
    await asService(pg, "INSERT INTO purchases (user_id, product_name, expires_at) VALUES ($1, $2, now() + interval '30 days')", [admin.id, PricingPlan.CLASSIFY_PRO])
    expect((await readTrackerAccess(db, admin.id)).kind).toBe("free")
    expect(refused(await setUpWorkspace(db, admin.id))).toBe("plan")
  })
})

describe("Duty Guard teams flow: a team of one can be started directly", () => {
  it("createTeam refuses a second team", async () => {
    const { db, person } = await setup()
    const me = await person()
    ok(await createTeam(db, me.id, "One"))
    expect(refused(await createTeam(db, me.id, "Two"))).toBe("on_team")
  })
})

describe("Duty Guard teams flow: the server's jobs read each person's catalog", () => {
  it("team members get the team's catalog; others their own; their own is hidden while on the team", async () => {
    const { pg, db, send, person, tokenFor, noSub } = await setup()
    const { teamMemberships, workspaceCatalogs } = await import("../libs/tariff-tracker/workspaceCatalogs")
    const owner = await person({ data: true })
    const kim = await person({ data: true })
    const solo = await person({ data: true })
    await asService(pg, `UPDATE tracker_catalogs SET items = '{"version":1,"items":[{"code":"9403","country":"VN"}]}'::jsonb WHERE user_id = $1`, [kim.id])
    const { teamId } = ok(await invite(db, owner.id, { emails: kim.email }, send))
    ok(await acceptInvite(db, kim.id, tokenFor(kim.email), noSub))
    const members = await teamMemberships(db, [owner.id, kim.id, solo.id])
    expect(members.get(kim.id)).toEqual({ teamId, ownerId: owner.id })
    expect(members.has(solo.id)).toBe(false)
    const catalogs = await workspaceCatalogs(db, [owner.id, kim.id, solo.id])
    const codes = (id: string) => ((catalogs.get(id)?.items as { items: { code: string }[] }).items ?? []).map((i) => i.code)
    expect(codes(owner.id)).toEqual(["6110202010"])
    expect(codes(kim.id)).toEqual(["6110202010"])
    expect(codes(solo.id)).toEqual(["6110202010"])
    // Every member, without naming anyone
    expect((await teamMemberships(db)).size).toBe(2)
  })

  it("people on a Classify team that isn't set up keep their own", async () => {
    const { pg, db, person } = await setup()
    const { workspaceCatalogs } = await import("../libs/tariff-tracker/workspaceCatalogs")
    const [{ id: teamId }] = await asService<{ id: string }>(pg, "INSERT INTO teams (name) VALUES ('Classify Co') RETURNING id")
    const a = await person({ data: true })
    await asService(pg, "UPDATE users SET team_id = $1 WHERE id = $2", [teamId, a.id])
    expect((await workspaceCatalogs(db, [a.id])).has(a.id)).toBe(true)
  })

  it("a team without a catalog yet gives its people none (not their own)", async () => {
    const { db, send, person, tokenFor, noSub } = await setup()
    const { workspaceCatalogs } = await import("../libs/tariff-tracker/workspaceCatalogs")
    const owner = await person()
    const kim = await person({ data: true })
    ok(await invite(db, owner.id, { emails: kim.email }, send))
    ok(await acceptInvite(db, kim.id, tokenFor(kim.email), noSub))
    expect((await workspaceCatalogs(db, [kim.id])).has(kim.id)).toBe(false)
  })
})

describe("Duty Guard teams flow: Classify, billing and abuse guards", () => {
  type P = { team_id?: string; role: UserRole }
  const profileOf = async (pg: Awaited<ReturnType<typeof setup>>["pg"], id: string) =>
    (await asService<{ team_id: string | null; role: string }>(pg, "SELECT team_id, role FROM users WHERE id = $1", [id])).map((r) => ({ team_id: r.team_id ?? undefined, role: r.role as UserRole }))[0] as P

  it("a team made from Duty Guard gives nobody Classify: Classify sees its people on no team", async () => {
    const { pg, db, send, person, tokenFor } = await setup()
    const owner = await person({ data: true })
    const sam = await person()
    const made = ok(await invite(db, owner.id, { emails: sam.email, role: "admin" }, send))
    const [t] = await asService<{ classify_team: boolean }>(pg, "SELECT classify_team FROM teams WHERE id = $1", [made.teamId])
    expect(t.classify_team).toBe(false)
    ok(await acceptInvite(db, sam.id, tokenFor(sam.email)!, async () => null))
    const [ownerP, samP] = await forClassify(db as never, [await profileOf(pg, owner.id), await profileOf(pg, sam.id)])
    expect(ownerP.team_id).toBe(undefined)
    expect(samP.team_id).toBe(undefined)
    // Their Duty Guard admin role isn't a Classify team admin
    expect(ownerP.role).toBe(UserRole.USER)
    expect(samP.role).toBe(UserRole.USER)
    // Duty Guard itself still sees the team
    expect((await readTrackerAccess(db, sam.id)).team?.role).toBe("admin")
  })

  it("a Classify team set up for Duty Guard stays a Classify team", async () => {
    const { pg, db, person } = await setup()
    const [{ id: teamId }] = await asService<{ id: string }>(pg, "INSERT INTO teams (name) VALUES ('Classify Co') RETURNING id")
    const admin = await person({ data: true })
    await asService(pg, "UPDATE users SET team_id = $1, role = 'admin' WHERE id = $2", [teamId, admin.id])
    ok(await setUpWorkspace(db, admin.id))
    const [p] = await forClassify(db as never, [await profileOf(pg, admin.id)])
    expect(p.team_id).toBe(teamId)
    expect(p.role).toBe(UserRole.ADMIN)
  })

  it("Classify reads profiles as before when the teams column isn't there yet", async () => {
    const broken = { from: () => ({ select: () => ({ in: async () => ({ data: null as unknown, error: { message: "column teams.classify_team does not exist" } }) }) }) }
    const profiles: P[] = [{ team_id: "t1", role: UserRole.ADMIN }]
    expect(await forClassify(broken as never, profiles)).toEqual(profiles)
  })

  it("the browser can't make a Duty Guard team a Classify team", async () => {
    const { pg, db, send, person } = await setup()
    const owner = await person({ data: true })
    const made = ok(await invite(db, owner.id, { emails: "x@acme.com" }, send))
    expect(await failsAsUser(pg, owner.id, "UPDATE teams SET classify_team = true WHERE id = $1", [made.teamId])).toBe(true)
  })

  it("joining checks the address they signed in with, not the profile's (which they can edit)", async () => {
    const { pg, db, send, person, tokenFor } = await setup()
    const owner = await person({ data: true })
    const other = await person()
    ok(await invite(db, owner.id, { emails: "invited@acme.com" }, send))
    await asService(pg, "UPDATE users SET email = 'invited@acme.com' WHERE id = $1", [other.id])
    expect(refused(await acceptInvite(db, other.id, tokenFor("invited@acme.com")!, async () => null, other.email))).toBe("wrong_email")
    ok(await acceptInvite(db, other.id, tokenFor("invited@acme.com")!, async () => null, "Invited@Acme.com"))
  })

  it("one person can send up to 100 invite emails a day", async () => {
    const { db, send, person } = await setup()
    const owner = await person({ data: true })
    const batch = (from: number) => Array.from({ length: 50 }, (_, i) => `p${from + i}@acme.com`)
    ok(await invite(db, owner.id, { emails: batch(0) }, send))
    ok(await invite(db, owner.id, { emails: batch(50) }, send))
    expect(refused(await invite(db, owner.id, { emails: ["one.more@acme.com"] }, send))).toBe("rate")
  })

  it("team names lose links and markup", async () => {
    const { pg, db, send, person } = await setup()
    const owner = await person({ data: true })
    const made = ok(await invite(db, owner.id, { emails: "x@acme.com", teamName: "Win a prize at https://evil.example/x <b>now</b> www.bad.com" }, send))
    const [t] = await asService<{ name: string }>(pg, "SELECT name FROM teams WHERE id = $1", [made.teamId])
    expect(t.name).toBe("Win a prize at bnow/b")
  })

  it("a second team from another tab: refused, and no empty team left behind", async () => {
    const { pg, db, person } = await setup()
    const owner = await person({ data: true })
    ok(await createTeam(db, owner.id, "One"))
    // As if the second request read the profile before the first one saved
    await asService(pg, "UPDATE users SET team_id = NULL WHERE id = $1", [owner.id])
    const first = (await asService<{ id: string }>(pg, "SELECT id FROM teams WHERE name = 'One'"))[0]
    await asService(pg, "UPDATE users SET team_id = $1 WHERE id = $2", [first.id, owner.id])
    expect(refused(await createTeam(db, owner.id, "Two"))).toBe("on_team")
    expect((await asService(pg, "SELECT 1 FROM teams WHERE name = 'Two'")).length).toBe(0)
  })

  it("setting up a team that already has a catalog keeps the admin's own", async () => {
    const { pg, db, person } = await setup()
    const [{ id: teamId }] = await asService<{ id: string }>(pg, "INSERT INTO teams (name) VALUES ('Classify Co') RETURNING id")
    const admin = await person({ data: true })
    await asService(pg, "UPDATE users SET team_id = $1, role = 'admin' WHERE id = $2", [teamId, admin.id])
    await asService(pg, `INSERT INTO tracker_team_catalogs (team_id, items) VALUES ($1, '{"version":1,"items":[]}'::jsonb)`, [teamId])
    ok(await setUpWorkspace(db, admin.id))
    expect((await asService(pg, "SELECT 1 FROM tracker_catalogs WHERE user_id = $1", [admin.id])).length).toBe(1)
  })

  it("after a handover, whoever pays still manages the plan; the new owner is told who", async () => {
    const { pg, db, send, person, tokenFor } = await setup()
    const owner = await person({ data: true, plan: PricingPlan.DUTY_GUARD_PRO_25 })
    const sam = await person({ trial: "none" })
    ok(await invite(db, owner.id, { emails: sam.email }, send))
    ok(await acceptInvite(db, sam.id, tokenFor(sam.email)!, async () => null))
    ok(await changeMember(db, owner.id, sam.id, "transfer"))
    const old = await readTrackerAccess(db, owner.id)
    const now = await readTrackerAccess(db, sam.id)
    expect(old.team?.pays).toBe(true)
    expect(now.team?.pays).toBe(false)
    expect(!!now.team?.billedTo).toBe(true)
    const [team] = await asService<{ owner_id: string; billing_user_id: string }>(pg, "SELECT owner_id, billing_user_id FROM teams WHERE owner_id = $1", [sam.id])
    expect(canChangePlan(team, owner.id).ok).toBe(true)
    expect(canChangePlan(team, sam.id).ok).toBe(true)
    expect(managesPlan(old)).toBe(true)
  })
})

describe("Duty Guard teams flow: the admin page makes and manages teams", () => {
  const noSub = async (): Promise<null> => null

  it("makes a team for someone with an account: they own it, their imports move in, it's not a Classify team", async () => {
    const { pg, db, send, person } = await setup()
    const owner = await person({ data: true })
    const res = ok(await adminCreateTeam(db, { ownerEmail: owner.email.toUpperCase(), name: "Acme" }, send, noSub))
    const [t] = await asService<{ name: string; owner_id: string; classify_team: boolean; duty_guard_at: string | null }>(pg, "SELECT name, owner_id, classify_team, duty_guard_at FROM teams WHERE id = $1", [res.teamId])
    expect(t.name).toBe("Acme")
    expect(t.owner_id).toBe(owner.id)
    expect(t.classify_team).toBe(false)
    expect(!!t.duty_guard_at).toBe(true)
    expect((await asService(pg, "SELECT 1 FROM tracker_team_catalogs WHERE team_id = $1", [res.teamId])).length).toBe(1)
    const access = await readTrackerAccess(db, owner.id)
    expect(access.team?.role).toBe("owner")
    expect(access.kind).toBe("trial")
  })

  it("isn't held to the plan: a team for someone whose trial ended", async () => {
    const { db, send, person } = await setup()
    const owner = await person({ trial: "ended" })
    ok(await adminCreateTeam(db, { ownerEmail: owner.email }, send, noSub))
    expect((await readTrackerAccess(db, owner.id)).team?.role).toBe("owner")
  })

  it("refuses an address with no account, or someone already on a team", async () => {
    const { db, send, person } = await setup()
    expect(refused(await adminCreateTeam(db, { ownerEmail: "nobody@acme.com" }, send, noSub))).toBe("no_account")
    const owner = await person({ data: true })
    ok(await adminCreateTeam(db, { ownerEmail: owner.email }, send, noSub))
    expect(refused(await adminCreateTeam(db, { ownerEmail: owner.email }, send, noSub))).toBe("on_team")
  })

  it("adds people: accounts straight away, everyone else by invite; on another team or paying, not", async () => {
    const { pg, db, sent, send, person } = await setup()
    const owner = await person({ data: true })
    const sam = await person({ trial: "none" })
    const elsewhere = await person({ data: true })
    const payer = await person({ plan: PricingPlan.DUTY_GUARD_PRO_25 })
    ok(await adminCreateTeam(db, { ownerEmail: elsewhere.email }, send, noSub))
    const res = ok(
      await adminCreateTeam(db, { ownerEmail: owner.email, emails: [sam.email, "new@acme.com", elsewhere.email, payer.email, "not-an-email"], access: "view" }, send, noSub)
    )
    const status = Object.fromEntries(res.results.map((r) => [r.email, r.status]))
    expect(status[sam.email]).toBe("added")
    expect(status["new@acme.com"]).toBe("invited")
    expect(status[elsewhere.email]).toBe("on_team")
    expect(status[payer.email]).toBe("paying")
    expect(status["not-an-email"]).toBe("invalid")
    expect(sent.some((m) => m.email === "new@acme.com")).toBe(true)
    expect(sent.some((m) => m.email === sam.email)).toBe(false)
    const samAccess = await readTrackerAccess(db, sam.id)
    expect(samAccess.team?.id).toBe(res.teamId)
    expect(samAccess.team?.access).toBe("view")
    // Adding again: already on it
    const again = ok(await adminAddPeople(db, res.teamId, { emails: sam.email }, send, noSub))
    expect(again.results[0].status).toBe("member")
    void pg
  })

  it("past the plan's people: added anyway, and counted as not covered", async () => {
    const { pg, db, send, person } = await setup()
    const owner = await person({ data: true })
    const made = ok(await adminCreateTeam(db, { ownerEmail: owner.email }, send, noSub))
    // Trial over, a plan for 1 person
    await asService(pg, "UPDATE teams SET trial_started_at = now() - interval '90 days' WHERE id = $1", [made.teamId])
    await asService(pg, "INSERT INTO purchases (user_id, product_name, expires_at) VALUES ($1, $2, now() + interval '30 days')", [owner.id, PricingPlan.DUTY_GUARD_ESSENTIALS_10])
    const kim = await person({ trial: "none" })
    const res = ok(await adminAddPeople(db, made.teamId, { emails: kim.email }, send, noSub))
    expect(res.results[0].status).toBe("added")
    expect(res.uncovered).toBe(1)
    expect((await readTrackerAccess(db, kim.id)).team?.covered).toBe(false)
  })

  it("changes roles and access, hands over, removes; the owner stays until handed over", async () => {
    const { db, send, person } = await setup()
    const owner = await person({ data: true })
    const sam = await person({ trial: "none" })
    const made = ok(await adminCreateTeam(db, { ownerEmail: owner.email, emails: sam.email }, send, noSub))
    ok(await adminChangeMember(db, made.teamId, sam.id, "set_view"))
    expect((await readTrackerAccess(db, sam.id)).team?.access).toBe("view")
    ok(await adminChangeMember(db, made.teamId, sam.id, "make_admin"))
    expect((await readTrackerAccess(db, sam.id)).team?.role).toBe("admin")
    expect((await readTrackerAccess(db, sam.id)).team?.access).toBe("edit")
    expect(refused(await adminChangeMember(db, made.teamId, sam.id, "set_view"))).toBe("admin_view")
    expect(refused(await adminChangeMember(db, made.teamId, owner.id, "remove"))).toBe("owner")
    ok(await adminChangeMember(db, made.teamId, sam.id, "transfer"))
    expect((await readTrackerAccess(db, sam.id)).team?.role).toBe("owner")
    expect((await readTrackerAccess(db, owner.id)).team?.role).toBe("admin")
    ok(await adminChangeMember(db, made.teamId, owner.id, "remove"))
    expect((await readTrackerAccess(db, owner.id)).team ?? null).toBe(null)
    const other = await person()
    expect(refused(await adminChangeMember(db, made.teamId, other.id, "remove"))).toBe("not_member")
  })

  it("renames, and looks after invites: resend gives a new link, withdraw closes it", async () => {
    const { pg, db, sent, send, person, tokenFor } = await setup()
    const owner = await person({ data: true })
    const made = ok(await adminCreateTeam(db, { ownerEmail: owner.email, emails: "new@acme.com" }, send, noSub))
    ok(await adminRenameTeam(db, made.teamId, "Acme <b>Imports</b> http://x.y"))
    const [t] = await asService<{ name: string }>(pg, "SELECT name FROM teams WHERE id = $1", [made.teamId])
    expect(t.name).toBe("Acme bImports/b")
    const [inv] = await asService<{ id: string }>(pg, "SELECT id FROM team_invites WHERE team_id = $1", [made.teamId])
    const first = tokenFor("new@acme.com")
    ok(await adminResendInvite(db, made.teamId, inv.id, send))
    expect(sent.filter((m) => m.email === "new@acme.com").length).toBe(2)
    expect(tokenFor("new@acme.com") === first).toBe(false)
    ok(await adminRevokeInvite(db, made.teamId, inv.id))
    expect(refused(await adminRevokeInvite(db, made.teamId, inv.id))).toBe("not_found")
  })

  it("sets up a Classify team with the owner the admin picks; it stays a Classify team", async () => {
    const { pg, db, person } = await setup()
    const [{ id: teamId }] = await asService<{ id: string }>(pg, "INSERT INTO teams (name) VALUES ('Classify Co') RETURNING id")
    const a = await person({ data: true })
    const b = await person({ data: true, trial: "ended" })
    await asService(pg, "UPDATE users SET team_id = $1 WHERE id = ANY($2::uuid[])", [teamId, [a.id, b.id]])
    ok(await adminSetUpWorkspace(db, teamId, b.id))
    const [t] = await asService<{ owner_id: string; classify_team: boolean }>(pg, "SELECT owner_id, classify_team FROM teams WHERE id = $1", [teamId])
    expect(t.owner_id).toBe(b.id)
    expect(t.classify_team).toBe(true)
    expect((await readTrackerAccess(db, b.id)).team?.role).toBe("owner")
    // a keeps their own imports
    expect((await asService(pg, "SELECT 1 FROM tracker_catalogs WHERE user_id = $1", [a.id])).length).toBe(1)
    expect(refused(await adminSetUpWorkspace(db, teamId, b.id))).toBe("set_up")
  })

  it("the page lists invites and who's on each team, owner first", async () => {
    const { db, send, person } = await setup()
    const owner = await person({ data: true })
    const sam = await person({ trial: "none" })
    const made = ok(await adminCreateTeam(db, { ownerEmail: owner.email, emails: [sam.email, "new@acme.com"] }, send, noSub))
    const team = (await loadAdminTeams(db)).find((t) => t.id === made.teamId)!
    expect(team.members.map((m) => m.role)).toEqual(["owner", "member"])
    expect(team.invites.map((i) => i.email)).toEqual(["new@acme.com"])
    expect(team.invites[0].expired).toBe(false)
  })

  it("finds the owner by their exact address: _ and % aren't wildcards", async () => {
    const { pg, db, send, person } = await setup()
    const other = await person()
    await asService(pg, "UPDATE users SET email = 'johnXdoe@acme.com' WHERE id = $1", [other.id])
    expect(refused(await adminCreateTeam(db, { ownerEmail: "john_doe@acme.com" }, send, noSub))).toBe("no_account")
  })
})
