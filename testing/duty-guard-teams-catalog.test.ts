import { describe, it, expect } from "./test-runner"
import { resolveCatalog, resolveTeamCatalog } from "../components/tariff-tracker/catalogSync"
import { mergeThreeWay } from "../components/tariff-tracker/catalogMerge"
import { inWorkspace, rowOwner, sameWorkspace, workspaceFor, workspaceKey } from "../components/tariff-tracker/workspace"
import { NO_USAGE, trackerAccessFrom, TrackerAccess } from "../libs/tariff-tracker/plan"
import type { ImportList, StoredLists } from "../components/tariff-tracker/catalog"
import type { TeamInfo } from "../libs/tariff-tracker/team"

// The shared catalog in the browser: whose data is loaded (workspace.ts), how this device's copy
// meets the team's (resolveTeamCatalog), and how two people's changes are put together
// (catalogMerge.ts) so nobody's are lost.

const item = (code: string, extra: Record<string, unknown> = {}) => ({ code, country: "CN", ...extra }) as never
const list = (id: string, codes: string[], over: Partial<ImportList> = {}): ImportList => ({ id, name: id, items: codes.map((c) => item(c)), adjustments: {}, ...over })
const lists = (...l: ImportList[]): StoredLists => ({ lists: l, covered: {} })
// The codes in a list (the first, unless named)
const codes = (s: StoredLists, id?: string) => (id ? s.lists.find((l) => l.id === id) : s.lists[0])?.items.map((i: { code: string }) => i.code)

describe("Duty Guard teams: merging two people's catalog changes", () => {
  it("both people's new imports are kept", () => {
    const base = lists(list("main", ["1"]))
    const mine = lists(list("main", ["1", "2"]))
    const theirs = lists(list("main", ["1", "3"]))
    expect(codes(mergeThreeWay(base, mine, theirs))).toEqual(["1", "3", "2"])
  })

  it("an import removed here stays removed, even though theirs still has it", () => {
    const base = lists(list("main", ["1", "2"]))
    const mine = lists(list("main", ["1"]))
    const theirs = lists(list("main", ["1", "2", "3"]))
    expect(codes(mergeThreeWay(base, mine, theirs))).toEqual(["1", "3"])
  })

  it("an import they removed stays removed when it wasn't touched here", () => {
    const base = lists(list("main", ["1", "2"]))
    const mine = lists(list("main", ["1", "2", "4"]))
    const theirs = lists(list("main", ["1"]))
    expect(codes(mergeThreeWay(base, mine, theirs))).toEqual(["1", "4"])
  })

  it("an import they removed but this device changed is kept, with the change", () => {
    const base = lists(list("main", ["1", "2"]))
    const mine = lists({ ...list("main", ["1"]), items: [item("1"), item("2", { shipmentsPerYear: 12 })] })
    const theirs = lists(list("main", ["1"]))
    const merged = mergeThreeWay(base, mine, theirs)
    expect(codes(merged)).toEqual(["1", "2"])
    expect((merged.lists[0].items[1] as { shipmentsPerYear?: number }).shipmentsPerYear).toBe(12)
  })

  it("this device's change to an import wins over theirs; untouched ones take theirs", () => {
    const base = lists({ ...list("main", []), items: [item("1"), item("2")] })
    const mine = lists({ ...list("main", []), items: [item("1", { shipmentsPerYear: 4 }), item("2")] })
    const theirs = lists({ ...list("main", []), items: [item("1", { shipmentsPerYear: 9 }), item("2", { shipmentsPerYear: 7 })] })
    const merged = mergeThreeWay(base, mine, theirs).lists[0].items as { code: string; shipmentsPerYear?: number }[]
    expect(merged.map((i) => i.shipmentsPerYear)).toEqual([4, 7])
  })

  it("adjustments merge per import", () => {
    const base = lists(list("main", ["1", "2"], { adjustments: { "1-CN": { a: 1 } as never } }))
    const mine = lists(list("main", ["1", "2"], { adjustments: { "1-CN": { a: 2 } as never } }))
    const theirs = lists(list("main", ["1", "2"], { adjustments: { "1-CN": { a: 1 } as never, "2-CN": { b: 1 } as never } }))
    expect(mergeThreeWay(base, mine, theirs).lists[0].adjustments).toEqual({ "1-CN": { a: 2 }, "2-CN": { b: 1 } } as never)
  })

  it("an adjustment cleared here stays cleared", () => {
    const base = lists(list("main", ["1"], { adjustments: { "1-CN": { a: 1 } as never } }))
    const mine = lists(list("main", ["1"]))
    const theirs = lists(list("main", ["1"], { adjustments: { "1-CN": { a: 1 } as never } }))
    expect(mergeThreeWay(base, mine, theirs).lists[0].adjustments).toEqual({})
  })

  it("lists: made here, made by them, renamed, deleted", () => {
    const base = lists(list("main", ["1"]), list("old", ["5"]), list("clients", ["6"]))
    const mine = lists(list("main", ["1"]), list("clients", ["6"], { name: "Clients 2027" }), list("mine-new", ["7"]))
    const theirs = lists(list("main", ["1"]), list("old", ["5"]), list("clients", ["6"]), list("their-new", ["8"]))
    const merged = mergeThreeWay(base, mine, theirs)
    expect(merged.lists.map((l) => l.id)).toEqual(["main", "clients", "their-new", "mine-new"])
    expect(merged.lists.find((l) => l.id === "clients")!.name).toBe("Clients 2027")
  })

  it("a list they deleted is gone unless it was changed here", () => {
    const base = lists(list("main", ["1"]), list("a", ["2"]), list("b", ["3"]))
    const mine = lists(list("main", ["1"]), list("a", ["2"]), list("b", ["3", "4"]))
    const theirs = lists(list("main", ["1"]))
    expect(mergeThreeWay(base, mine, theirs).lists.map((l) => l.id)).toEqual(["main", "b"])
  })

  it("plan picks merge per import", () => {
    const base: StoredLists = { lists: [list("main", ["1", "2"])], covered: { "1-CN": true } }
    const mine: StoredLists = { lists: [list("main", ["1", "2"])], covered: { "1-CN": false } }
    const theirs: StoredLists = { lists: [list("main", ["1", "2"])], covered: { "1-CN": true, "2-CN": true } }
    expect(mergeThreeWay(base, mine, theirs).covered).toEqual({ "1-CN": false, "2-CN": true })
  })

  it("with no changes here, it's theirs", () => {
    const base = lists(list("main", ["1"]))
    const theirs = lists(list("main", ["1", "9"]), list("x", ["2"]))
    const merged = mergeThreeWay(base, base, theirs)
    expect(codes(merged)).toEqual(["1", "9"])
    expect(merged.lists.length).toBe(2)
  })
})

describe("Duty Guard teams: the device's copy and the team's", () => {
  const team = lists(list("main", ["1", "2"]))
  const device = lists(list("main", ["1", "5"]))
  const key = "team:t1"

  it("an editor's unsaved changes are added onto the team's, never replace it", () => {
    const r = resolveTeamCatalog({ account: team, device, owner: key, teamKey: key, unsaved: true, canEdit: true })
    expect(codes(r.next)).toEqual(["1", "2", "5"])
    expect(r.push).toBe(true)
  })

  it("with nothing unsaved, the team's copy is shown", () => {
    const r = resolveTeamCatalog({ account: team, device, owner: key, teamKey: key, unsaved: false, canEdit: true })
    expect(r.next).toBe(team)
    expect(r.push).toBe(false)
  })

  it("someone who just joined doesn't bring their own catalog into the team", () => {
    const r = resolveTeamCatalog({ account: team, device, owner: "u1", teamKey: key, unsaved: true, canEdit: true })
    expect(r.next).toBe(team)
    expect(r.push).toBe(false)
    const none = resolveTeamCatalog({ account: null, device, owner: "u1", teamKey: key, unsaved: true, canEdit: true })
    expect(codes(none.next)).toEqual([])
    expect(none.push).toBe(false)
  })

  it("imports added before signing in go into the team (as they would into an account)", () => {
    const r = resolveTeamCatalog({ account: team, device, owner: null, teamKey: key, unsaved: true, canEdit: true })
    expect(codes(r.next)).toEqual(["1", "2", "5"])
    expect(r.push).toBe(true)
  })

  it("view-only people always get the team's copy and never save", () => {
    for (const owner of [key, null, "u1"]) {
      const r = resolveTeamCatalog({ account: team, device, owner, teamKey: key, unsaved: true, canEdit: false })
      expect(r.next).toBe(team)
      expect(r.push).toBe(false)
    }
    const empty = resolveTeamCatalog({ account: null, device, owner: key, teamKey: key, unsaved: true, canEdit: false })
    expect(codes(empty.next)).toEqual([])
  })
})

describe("Duty Guard teams: personal sync keeps working, and doesn't leak", () => {
  const account = lists(list("main", ["1"]))
  const device = lists(list("main", ["2"]))

  it("as before: a device's unsaved changes for the same person are saved", () => {
    const r = resolveCatalog({ account, device, owner: "u1", userId: "u1", unsaved: true })
    expect(r.next).toBe(device)
    expect(r.push).toBe(true)
  })

  it("as before: a catalog made signed out is merged in", () => {
    const r = resolveCatalog({ account, device, owner: null, userId: "u1", unsaved: true })
    expect(codes(r.next)).toEqual(["1", "2"])
  })

  it("someone who left a team never gets the team's catalog saved into their own account", () => {
    const r = resolveCatalog({ account: null, device, owner: "team:t1", userId: "u1", unsaved: true })
    expect(codes(r.next)).toEqual([])
    expect(r.push).toBe(false)
    const withOwn = resolveCatalog({ account, device, owner: "team:t1", userId: "u1", unsaved: true })
    expect(withOwn.next).toBe(account)
    expect(withOwn.push).toBe(false)
  })

  it("another person's catalog on this device isn't saved into a new account", () => {
    const r = resolveCatalog({ account: null, device, owner: "u2", userId: "u1", unsaved: true })
    expect(codes(r.next)).toEqual([])
    expect(r.push).toBe(false)
  })
})

describe("Duty Guard teams: whose data the browser loads", () => {
  const trial = trackerAccessFrom({ usage: NO_USAGE, activePlans: [], trialStartedAt: null })
  const info = (over: Partial<TeamInfo> = {}): TeamInfo => ({
    id: "t1",
    name: "Acme",
    workspace: true,
    role: "member",
    access: "edit",
    covered: true,
    lockedReason: null,
    seats: null,
    members: 2,
    ownerName: null,
    billedTo: null,
    ...over,
  })
  const at = (team: TeamInfo | null): TrackerAccess => ({ ...trial, team })

  it("unknown while loading, nothing signed out", () => {
    expect(workspaceFor("u1", trial, true)).toBe(undefined)
    expect(workspaceFor(null, trial, false)).toBe(null)
  })

  it("people without a team, or on a Classify team without the workspace, use their own", () => {
    expect(workspaceFor("u1", trial, false)).toEqual({ kind: "personal", userId: "u1", canEdit: true })
    expect(workspaceFor("u1", at(info({ workspace: false })), false)).toEqual({ kind: "personal", userId: "u1", canEdit: true })
  })

  it("people on a team use the team's, editing as their access allows", () => {
    expect(workspaceFor("u1", at(info()), false)).toEqual({ kind: "team", userId: "u1", teamId: "t1", canEdit: true })
    expect(workspaceFor("u1", at(info({ access: "view" })), false)).toEqual({ kind: "team", userId: "u1", teamId: "t1", canEdit: false })
  })

  it("people past the team's plan get nothing of the team's", () => {
    expect(workspaceFor("u1", at(info({ covered: false, lockedReason: "seats" })), false)).toEqual({ kind: "locked", userId: "u1", teamId: "t1" })
  })

  it("keys: the person's id, or the team's", () => {
    expect(workspaceKey({ kind: "personal", userId: "u1", canEdit: true })).toBe("u1")
    expect(workspaceKey({ kind: "team", userId: "u1", teamId: "t1", canEdit: true })).toBe("team:t1")
  })

  it("the same workspace twice is the same; a change of access isn't", () => {
    const a = { kind: "team" as const, userId: "u1", teamId: "t1", canEdit: true }
    expect(sameWorkspace(a, { ...a })).toBe(true)
    expect(sameWorkspace(a, { ...a, canEdit: false })).toBe(false)
    expect(sameWorkspace(a, { kind: "personal", userId: "u1", canEdit: true })).toBe(false)
    expect(sameWorkspace(undefined, undefined)).toBe(true)
    expect(sameWorkspace(null, a)).toBe(false)
  })

  it("queries: a team's rows by team; a person's own rows by person, without the team's", () => {
    const calls: string[] = []
    const q = {
      eq: (c: string, v: string) => (calls.push(`eq ${c}=${v}`), q),
      is: (c: string, v: null) => (calls.push(`is ${c}=${v}`), q),
    }
    inWorkspace(q, { kind: "team", userId: "u1", teamId: "t1", canEdit: true })
    expect(calls).toEqual(["eq team_id=t1"])
    calls.length = 0
    inWorkspace(q, { kind: "personal", userId: "u1", canEdit: true })
    expect(calls).toEqual(["eq user_id=u1", "is team_id=null"])
  })

  it("new rows: the person, plus the team when it's the team's", () => {
    expect(rowOwner({ kind: "personal", userId: "u1", canEdit: true })).toEqual({ user_id: "u1" })
    expect(rowOwner({ kind: "team", userId: "u1", teamId: "t1", canEdit: true })).toEqual({ user_id: "u1", team_id: "t1" })
  })
})
