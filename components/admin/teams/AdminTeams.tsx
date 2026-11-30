"use client"

import { FormEvent, useCallback, useEffect, useMemo, useState } from "react"
import toast from "react-hot-toast"
import { EnvelopeIcon, LockClosedIcon, MagnifyingGlassIcon, PlusIcon, UserPlusIcon } from "@heroicons/react/20/solid"
import * as ui from "@/components/ui/styles"
import * as tt from "@/components/ui/styles/tracker"
import { Select } from "@/components/ui/Select"
import { SegmentedControl } from "@/components/ui/SegmentedControl"
import type { AdminPerson, AdminTeam } from "@/libs/admin/teams"
import type { AddOutcome } from "@/libs/tariff-tracker/adminTeamActions"
import type { MemberChange } from "@/libs/tariff-tracker/team"

// /admin/teams: make a Duty Guard team for anyone with an account, and manage every team: its
// people (add, remove, roles, access, owner), name, invites and trial. One person's own trial too.
// The admin isn't held to the plan (libs/tariff-tracker/adminTeamActions.ts): anyone the plan
// doesn't cover is marked, and extending the trial covers everyone.

const DAY = 86_400_000
// In UTC, like the date picked: a trial set to end on Dec 10 ends at 23:59 UTC that day
const day = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" }) : "Not started")
const inputDate = (ms: number) => new Date(ms).toISOString().slice(0, 10)
const planLabel = (p: { kind: string; paidPlan: string | null; trialEndsAt: string | null }) =>
  p.kind === "paid" ? p.paidPlan ?? "Paid" : p.kind === "trial" ? `Trial · ends ${day(p.trialEndsAt)}` : "Free"
const PLAN_TONE = { paid: "success", trial: "primary", free: "neutral" } as const
const ROLE_LABEL: Record<string, string> = { owner: "Owner", admin: "Admin", member: "Member" }

const ROLE_OPTIONS = [
  { value: "user" as const, label: "Member" },
  { value: "admin" as const, label: "Admin" },
]
const ACCESS_OPTIONS = [
  { id: "edit" as const, label: "Can Edit" },
  { id: "view" as const, label: "View Only" },
]

type Member = AdminTeam["members"][number]

const choicesFor = (m: Member) => {
  if (m.role === "owner") return []
  const out: { value: MemberChange; label: string }[] = []
  if (m.role === "member") {
    out.push({ value: "make_admin", label: "Make Admin" })
    out.push(m.access === "view" ? { value: "set_edit", label: "Allow Editing" } : { value: "set_view", label: "Make View Only" })
  } else out.push({ value: "make_member", label: "Make Member" })
  out.push({ value: "transfer", label: "Make Owner" })
  out.push({ value: "remove", label: "Remove from Team" })
  return out
}

const CONFIRM: Partial<Record<MemberChange, (name: string, team: string) => string>> = {
  remove: (name, team) => `Remove ${name} from ${team}? They lose the team's imports, audits and savings straight away (their own come back).`,
  transfer: (name, team) => `Make ${name} the owner of ${team}? The current owner stays an admin, and their plan, if they pay, keeps covering the team until it ends.`,
}

const STATUS_TEXT: Record<AddOutcome["status"], string> = {
  added: "added",
  invited: "invited by email",
  resent: "invite sent again",
  member: "already on it",
  on_team: "not added",
  paying: "not added",
  invalid: "not an email address",
}

// What happened to each address, as one toast
const reportAdds = (results: AddOutcome[], uncovered: number) => {
  if (!results.length) return
  const ok = results.filter((r) => ["added", "invited", "resent", "member"].includes(r.status))
  const bad = results.filter((r) => !ok.includes(r))
  if (ok.length) toast.success(ok.map((r) => `${r.email}: ${STATUS_TEXT[r.status]}`).join("\n"), { duration: 6000 })
  if (bad.length) toast.error(bad.map((r) => `${r.email}: ${r.message ?? STATUS_TEXT[r.status]}`).join("\n"), { duration: 9000 })
  if (uncovered) toast(`${uncovered} ${uncovered === 1 ? "person isn't" : "people aren't"} covered by the team's plan. Extend its trial to cover everyone.`, { duration: 9000 })
}

const post = async <T,>(body: Record<string, unknown>): Promise<T> => {
  const res = await fetch("/api/admin/teams", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })
  const json = await res.json()
  if (!res.ok) throw new Error(json.error ?? "Something went wrong")
  return json as T
}

const Extend = ({ current, onSave, busy }: { current: string | null; onSave: (endsAt: string) => void; busy: boolean }) => {
  // From today, or the trial's end when that's later (fixed when the form opens)
  const [from] = useState(() => Math.max(Date.now(), current ? Date.parse(current) : 0))
  const [date, setDate] = useState(() => inputDate(from + 7 * DAY))
  return (
    <form
      className="flex shrink-0 flex-wrap items-center gap-2 xl:flex-nowrap"
      onSubmit={(e: FormEvent) => {
        e.preventDefault()
        onSave(`${date}T23:59:59Z`)
      }}
    >
      {[7, 14, 30].map((d) => (
        <button key={d} type="button" className={ui.button({ variant: "ghost", size: "sm" })} onClick={() => setDate(inputDate(from + d * DAY))}>
          +{d} days
        </button>
      ))}
      <input type="date" className={`${ui.inputSm} w-40 max-w-44`} value={date} onChange={(e) => setDate(e.target.value)} aria-label="Trial ends on" />
      <button type="submit" className={ui.button({ variant: "primary", size: "sm" })} disabled={busy}>
        Extend Trial
      </button>
    </form>
  )
}

// Emails, a role and (members) edit or view: for making a team and adding people to one
const PeopleFields = ({
  emails,
  setEmails,
  role,
  setRole,
  level,
  setLevel,
  label = "Add People",
}: {
  emails: string
  setEmails: (v: string) => void
  role: "user" | "admin"
  setRole: (v: "user" | "admin") => void
  level: "edit" | "view"
  setLevel: (v: "edit" | "view") => void
  label?: string
}) => (
  <div className="grid grid-cols-1 gap-3 lg:grid-cols-[minmax(0,1fr)_10rem_14rem]">
    <label className="flex flex-col gap-1.5">
      <span className={ui.fieldLabel}>{label}</span>
      <textarea className={`${ui.textarea} min-h-20`} value={emails} onChange={(e) => setEmails(e.target.value)} placeholder="sam@company.com, kim@company.com" />
      <span className={tt.caption}>Anyone with an account is added straight away; anyone else gets an invite email.</span>
    </label>
    <div className="flex flex-col gap-1.5">
      <span className={ui.fieldLabel}>Role</span>
      <Select<"user" | "admin"> value={role} onChange={setRole} options={ROLE_OPTIONS} label="Role" className="w-full" buttonClassName="w-full" />
    </div>
    {role === "user" && (
      <div className="flex flex-col gap-1.5">
        <span className={ui.fieldLabel}>Access</span>
        <SegmentedControl<"edit" | "view"> label="Access" options={ACCESS_OPTIONS} value={level} onChange={setLevel} fullWidth />
      </div>
    )}
  </div>
)

const CreateTeam = ({ onDone, onCancel }: { onDone: () => void; onCancel: () => void }) => {
  const [ownerEmail, setOwnerEmail] = useState("")
  const [name, setName] = useState("")
  const [emails, setEmails] = useState("")
  const [role, setRole] = useState<"user" | "admin">("user")
  const [level, setLevel] = useState<"edit" | "view">("edit")
  const [busy, setBusy] = useState(false)
  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (!ownerEmail.trim()) return
    setBusy(true)
    try {
      const res = await post<{ results: AddOutcome[]; uncovered: number }>({ action: "create", ownerEmail, name, emails, role, access: level })
      toast.success(`Team created for ${ownerEmail.trim()}`)
      reportAdds(res.results, res.uncovered)
      onDone()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Couldn't create the team")
    } finally {
      setBusy(false)
    }
  }
  return (
    <form onSubmit={submit} className={`${tt.panel} flex flex-col gap-4 p-5`}>
      <div className="flex flex-col gap-1">
        <h2 className={`${tt.title} m-0`}>Create a Team</h2>
        <p className={`${tt.caption} m-0`}>
          The owner needs an account. Their imports, audits and savings move into the team, and the team carries their trial or plan. It&apos;s a Duty Guard team: it doesn&apos;t give anyone Classify.
        </p>
      </div>
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
        <label className="flex flex-col gap-1.5">
          <span className={ui.fieldLabel}>Owner&apos;s Email</span>
          <input className={ui.input} type="email" value={ownerEmail} onChange={(e) => setOwnerEmail(e.target.value)} placeholder="owner@company.com" required autoFocus />
        </label>
        <label className="flex flex-col gap-1.5">
          <span className={ui.fieldLabel}>Team Name</span>
          <input className={ui.input} value={name} onChange={(e) => setName(e.target.value)} placeholder="Their company's name (optional)" maxLength={80} />
        </label>
      </div>
      <PeopleFields emails={emails} setEmails={setEmails} role={role} setRole={setRole} level={level} setLevel={setLevel} label="Add People (Optional)" />
      <div className="flex flex-wrap justify-end gap-2">
        <button type="button" className={ui.button({ variant: "secondary" })} onClick={onCancel} disabled={busy}>
          Cancel
        </button>
        <button type="submit" className={ui.button({ variant: "primary" })} disabled={busy || !ownerEmail.trim()}>
          {busy ? "Creating…" : "Create Team"}
        </button>
      </div>
    </form>
  )
}

const TeamCard = ({ team: t, reload }: { team: AdminTeam; reload: () => Promise<void> }) => {
  const [busy, setBusy] = useState<string | null>(null)
  const [renaming, setRenaming] = useState<string | null>(null)
  const [adding, setAdding] = useState(false)
  const [emails, setEmails] = useState("")
  const [role, setRole] = useState<"user" | "admin">("user")
  const [level, setLevel] = useState<"edit" | "view">("edit")
  const [newOwner, setNewOwner] = useState<string>(() => t.members.find((m) => m.role === "admin")?.id ?? t.members[0]?.id ?? "")

  const run = async (key: string, body: Record<string, unknown>, success: string) => {
    setBusy(key)
    try {
      const res = await post<{ results?: AddOutcome[]; uncovered?: number }>({ teamId: t.id, ...body })
      toast.success(success)
      if (res.results) reportAdds(res.results, res.uncovered ?? 0)
      await reload()
      return true
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Something went wrong")
      return false
    } finally {
      setBusy(null)
    }
  }

  const change = (m: Member, c: MemberChange) => {
    const who = m.name || m.email || "them"
    const ask = CONFIRM[c]
    if (ask && !window.confirm(ask(who, t.name))) return
    void run(`m:${m.id}`, { action: "change", userId: m.id, change: c }, "Saved.")
  }

  const seats = t.plan.seats
  const uncovered = t.members.filter((m) => !m.covered).length

  return (
    <li className={`${tt.panel} flex flex-col`}>
      <div className="flex flex-col gap-3 border-b border-base-300 p-5">
        <div className="flex min-w-0 flex-col gap-1">
          {renaming !== null ? (
            <form
              className="flex flex-wrap items-center gap-2"
              onSubmit={async (e) => {
                e.preventDefault()
                if (await run("rename", { action: "rename", name: renaming }, "Renamed.")) setRenaming(null)
              }}
            >
              <input
                className={`${ui.inputSm} w-72`}
                value={renaming}
                onChange={(e) => setRenaming(e.target.value)}
                onFocus={(e) => e.target.select()}
                maxLength={80}
                autoFocus
                aria-label="Team name"
              />
              <button type="submit" className={ui.button({ variant: "primary", size: "sm" })} disabled={busy === "rename"}>
                Save
              </button>
              <button type="button" className={ui.button({ variant: "ghost", size: "sm" })} onClick={() => setRenaming(null)}>
                Cancel
              </button>
            </form>
          ) : (
            <span className="flex flex-wrap items-center gap-2">
              <span className={tt.title}>{t.name}</span>
              <button type="button" className={`${ui.link} text-sm`} onClick={() => setRenaming(t.name)}>
                Rename
              </button>
              <span className={tt.chip(PLAN_TONE[t.plan.kind as keyof typeof PLAN_TONE] ?? "neutral")}>{planLabel(t.plan)}</span>
              {!t.workspace && <span className={tt.chip("warning")}>Classify only: Duty Guard not set up</span>}
              {uncovered > 0 && <span className={tt.chip("warning")}>{uncovered} not covered</span>}
            </span>
          )}
          <span className={tt.caption}>
            Owner: {t.owner ? t.owner.name || t.owner.email : "none"} · {t.members.length} {t.members.length === 1 ? "person" : "people"}
            {seats ? ` · plan covers ${seats}` : ""} · made {day(t.createdAt)}
            {t.trialEndsOverride ? ` · trial extended to ${day(t.trialEndsOverride)}` : ""}
          </span>
        </div>
        {/* Its own row, so it stays put whatever the name's length */}
        {t.workspace && (
          <div className="flex flex-wrap items-center justify-between gap-2">
            {t.plan.kind !== "paid" ? <Extend current={t.plan.trialEndsAt} busy={busy === "extend"} onSave={(endsAt) => void run("extend", { action: "extend", endsAt }, `Trial extended to ${day(endsAt)}`)} /> : <span />}
            {!adding && (
              <button type="button" className={ui.button({ variant: "secondary", size: "sm" })} onClick={() => setAdding(true)}>
                <UserPlusIcon className="h-4 w-4" aria-hidden />
                Add People
              </button>
            )}
          </div>
        )}
      </div>

      {!t.workspace && t.members.length > 0 && (
        <div className="flex flex-wrap items-center gap-3 border-b border-base-300 bg-tt-soft px-5 py-3 text-sm">
          <span className="text-base-content/80">Set up Duty Guard with this owner (their imports move in; everyone else keeps theirs):</span>
          <Select<string>
            value={newOwner}
            onChange={setNewOwner}
            options={t.members.map((m) => ({ value: m.id, label: `${m.name || m.email} (${ROLE_LABEL[m.role] ?? m.role})` }))}
            label="Owner"
            size="sm"
          />
          <button
            type="button"
            className={ui.button({ variant: "primary", size: "sm" })}
            disabled={!newOwner || busy === "setup"}
            onClick={() => void run("setup", { action: "set_up", userId: newOwner }, "Duty Guard is set up for this team.")}
          >
            Set Up Duty Guard
          </button>
        </div>
      )}

      {adding && (
        <form
          className="flex flex-col gap-3 border-b border-base-300 p-5"
          onSubmit={async (e) => {
            e.preventDefault()
            if (!emails.trim()) return
            if (await run("add", { action: "add", emails, role, access: level }, "Done.")) {
              setEmails("")
              setAdding(false)
            }
          }}
        >
          <PeopleFields emails={emails} setEmails={setEmails} role={role} setRole={setRole} level={level} setLevel={setLevel} />
          <div className="flex justify-end gap-2">
            <button type="button" className={ui.button({ variant: "secondary", size: "sm" })} onClick={() => setAdding(false)}>
              Cancel
            </button>
            <button type="submit" className={ui.button({ variant: "primary", size: "sm" })} disabled={busy === "add" || !emails.trim()}>
              {busy === "add" ? "Adding…" : "Add"}
            </button>
          </div>
        </form>
      )}

      <ul className="m-0 flex list-none flex-col divide-y divide-base-300 p-0">
        {t.members.map((m) => {
          const choices = t.workspace ? choicesFor(m) : []
          return (
            <li key={m.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-2.5">
              <div className="flex min-w-0 flex-col">
                <span className="truncate text-sm font-medium text-base-content">{m.name || m.email}</span>
                <span className={`${tt.caption} truncate`}>
                  {m.name ? `${m.email} · ` : ""}
                  {m.joinedAt ? `joined ${day(m.joinedAt)}` : "on the team"}
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {!m.covered && (
                  <span className={tt.chip("warning")} title="The team's plan doesn't cover them right now">
                    <LockClosedIcon className="mr-1 inline h-3 w-3" aria-hidden />
                    Not Covered
                  </span>
                )}
                <span className={tt.chip(m.role === "owner" ? "primary" : "neutral")}>{ROLE_LABEL[m.role] ?? m.role}</span>
                {t.workspace && <span className={tt.chip("neutral")}>{m.access === "view" ? "View Only" : "Can Edit"}</span>}
                {choices.length > 0 && (
                  <Select<MemberChange | "">
                    value=""
                    onChange={(v) => v && change(m, v)}
                    options={choices}
                    placeholder="Manage"
                    label={`Manage ${m.name || m.email}`}
                    size="sm"
                    variant="pill"
                    align="right"
                    disabled={busy !== null}
                  />
                )}
              </div>
            </li>
          )
        })}
        {!t.members.length && <li className={`${tt.caption} px-5 py-3`}>Nobody on this team.</li>}
      </ul>

      {t.invites.length > 0 && (
        <div className="flex flex-col border-t border-base-300">
          <span className="px-5 pt-3 text-xs font-bold uppercase tracking-wider text-base-content/60">Invites Waiting</span>
          <ul className="m-0 flex list-none flex-col divide-y divide-base-300 p-0">
            {t.invites.map((i) => (
              <li key={i.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-2.5">
                <span className="flex min-w-0 items-center gap-2 text-sm">
                  <EnvelopeIcon className="h-4 w-4 shrink-0 text-base-content/50" aria-hidden />
                  <span className="truncate">{i.email}</span>
                  <span className={tt.caption}>
                    {i.role === "admin" ? "Admin" : i.access === "view" ? "Member · view only" : "Member"} · {i.expired ? "expired" : `expires ${day(i.expiresAt)}`}
                  </span>
                </span>
                <span className="flex gap-1">
                  <button
                    type="button"
                    className={ui.button({ variant: "ghost", size: "sm" })}
                    disabled={busy !== null}
                    onClick={() => void run(`i:${i.id}`, { action: "resend_invite", inviteId: i.id }, `Invite sent again to ${i.email}.`)}
                  >
                    Resend
                  </button>
                  <button
                    type="button"
                    className={ui.button({ variant: "ghost", size: "sm" })}
                    disabled={busy !== null}
                    onClick={() => void run(`i:${i.id}`, { action: "revoke_invite", inviteId: i.id }, "Invite withdrawn.")}
                  >
                    Withdraw
                  </button>
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </li>
  )
}

export default function AdminTeams() {
  const [teams, setTeams] = useState<AdminTeam[] | null>(null)
  const [creating, setCreating] = useState(false)
  const [query, setQuery] = useState("")
  const [busy, setBusy] = useState<string | null>(null)
  const [email, setEmail] = useState("")
  const [person, setPerson] = useState<AdminPerson | null | undefined>(undefined)

  const load = useCallback(async () => {
    const res = await fetch("/api/admin/teams", { cache: "no-store" })
    const body = await res.json()
    if (!res.ok) {
      toast.error(body.error ?? "Couldn't load teams")
      return
    }
    setTeams(body.teams)
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  // By team name, or anyone's name or email on it (or invited)
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!teams || !q) return teams
    return teams.filter(
      (t) =>
        t.name.toLowerCase().includes(q) ||
        t.members.some((m) => (m.email ?? "").toLowerCase().includes(q) || (m.name ?? "").toLowerCase().includes(q)) ||
        t.invites.some((i) => i.email.toLowerCase().includes(q))
    )
  }, [teams, query])

  const lookUp = async (e?: FormEvent) => {
    e?.preventDefault()
    if (!email.trim()) return
    const res = await fetch(`/api/admin/teams?email=${encodeURIComponent(email.trim())}`, { cache: "no-store" })
    const body = await res.json()
    if (!res.ok) {
      toast.error(body.error ?? "Couldn't look them up")
      return
    }
    setPerson(body.person)
  }

  const extendPerson = async (userId: string, endsAt: string) => {
    setBusy(userId)
    try {
      await post({ action: "extend", userId, endsAt })
      toast.success(`Trial extended to ${day(endsAt)}`)
      await lookUp()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Couldn't extend the trial")
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <header className={`${tt.panel} flex flex-wrap items-center justify-between gap-3 px-5 py-5 sm:px-6`}>
        <div className="flex flex-col gap-1">
          <h1 className={tt.pageTitle}>Teams</h1>
          <p className={`${tt.subtitle} m-0`}>Make a team for anyone, and manage every team&apos;s people, invites and trial.</p>
        </div>
        {!creating && (
          <button type="button" className={ui.button({ variant: "primary" })} onClick={() => setCreating(true)}>
            <PlusIcon className="h-4 w-4" aria-hidden />
            Create Team
          </button>
        )}
      </header>

      {creating && (
        <CreateTeam
          onCancel={() => setCreating(false)}
          onDone={() => {
            setCreating(false)
            void load()
          }}
        />
      )}

      <section className={`${tt.panel} flex flex-col gap-3 p-5`}>
        <h2 className={`${tt.title} m-0`}>One Person&apos;s Trial</h2>
        <form className="flex flex-wrap items-center gap-2" onSubmit={lookUp}>
          <input className={`${ui.input} w-80`} type="email" placeholder="name@company.com" value={email} onChange={(e) => setEmail(e.target.value)} aria-label="Email" />
          <button type="submit" className={ui.button({ variant: "secondary" })}>
            Look Up
          </button>
        </form>
        {person === null && <p className={`${tt.body} m-0`}>No account with that email.</p>}
        {person && (
          <div className="flex flex-col gap-2">
            <p className={`${tt.body} m-0`}>
              <strong>{person.name || person.email}</strong> · {planLabel(person)}
              {person.team?.workspace ? ` · on ${person.team.name} (extend the team's trial below)` : ""}
            </p>
            {!person.team?.workspace && <Extend current={person.trialEndsAt} busy={busy === person.id} onSave={(endsAt) => void extendPerson(person.id, endsAt)} />}
          </div>
        )}
      </section>

      <div className="relative">
        <MagnifyingGlassIcon className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-base-content/50" aria-hidden />
        <input className={`${ui.input} w-full pl-9`} value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Find a team by its name, or anyone on it" aria-label="Find a team" />
      </div>

      {shown === null ? (
        <div className={`${ui.skeleton} h-64 w-full`} />
      ) : !shown.length ? (
        <p className={`${tt.panel} ${tt.body} m-0 p-5`}>{query ? "No team matches." : "No teams yet."}</p>
      ) : (
        <ul className="m-0 flex list-none flex-col gap-3 p-0">
          {shown.map((t) => (
            <TeamCard key={t.id} team={t} reload={load} />
          ))}
        </ul>
      )}
    </div>
  )
}
