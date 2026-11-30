"use client"

import { FormEvent, useCallback, useEffect, useState } from "react"
import toast from "react-hot-toast"
import * as ui from "@/components/ui/styles"
import * as tt from "@/components/ui/styles/tracker"
import type { AdminPerson, AdminTeam } from "@/libs/admin/teams"

// /admin/teams: every team (newest first) with its owner, people, plan and seats, and a way to give
// any team, or one person, a longer trial. A trial that never started starts on the day it's extended.

const DAY = 86_400_000
// In UTC, like the date picked: a trial set to end on Dec 10 ends at 23:59 UTC that day
const day = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" }) : "Not started")
const inputDate = (ms: number) => new Date(ms).toISOString().slice(0, 10)
const planLabel = (p: { kind: string; paidPlan: string | null; trialEndsAt: string | null }) =>
  p.kind === "paid" ? p.paidPlan ?? "Paid" : p.kind === "trial" ? `Trial · ends ${day(p.trialEndsAt)}` : "Free"
const PLAN_TONE = { paid: "success", trial: "primary", free: "neutral" } as const

const Extend = ({ current, onSave, busy }: { current: string | null; onSave: (endsAt: string) => void; busy: boolean }) => {
  // From today, or the trial's end when that's later (fixed when the form opens)
  const [from] = useState(() => Math.max(Date.now(), current ? Date.parse(current) : 0))
  const [date, setDate] = useState(() => inputDate(from + 7 * DAY))
  return (
    <form
      className="flex flex-wrap items-center gap-2"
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
      <input type="date" className={`${ui.inputSm} w-40`} value={date} onChange={(e) => setDate(e.target.value)} aria-label="Trial ends on" />
      <button type="submit" className={ui.button({ variant: "primary", size: "sm" })} disabled={busy}>
        Extend Trial
      </button>
    </form>
  )
}

export default function AdminTeams() {
  const [teams, setTeams] = useState<AdminTeam[] | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [email, setEmail] = useState("")
  const [person, setPerson] = useState<AdminPerson | null | undefined>(undefined)

  const load = useCallback(async () => {
    const res = await fetch("/api/admin/teams", { cache: "no-store" })
    const body = await res.json()
    if (!res.ok) return toast.error(body.error ?? "Couldn't load teams")
    setTeams(body.teams)
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  const extend = async (target: { teamId?: string; userId?: string }, endsAt: string) => {
    setBusy(target.teamId ?? target.userId ?? "")
    try {
      const res = await fetch("/api/admin/teams", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...target, endsAt }) })
      const body = await res.json()
      if (!res.ok) throw new Error(body.error)
      toast.success(`Trial extended to ${day(endsAt)}`)
      await load()
      if (target.userId) await lookUp()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Couldn't extend the trial")
    } finally {
      setBusy(null)
    }
  }

  const lookUp = async (e?: FormEvent) => {
    e?.preventDefault()
    if (!email.trim()) return
    const res = await fetch(`/api/admin/teams?email=${encodeURIComponent(email.trim())}`, { cache: "no-store" })
    const body = await res.json()
    if (!res.ok) return toast.error(body.error ?? "Couldn't look them up")
    setPerson(body.person)
  }

  return (
    <div className="flex flex-col gap-4">
      <header className={`${tt.panel} flex flex-col gap-1 px-5 py-5 sm:px-6`}>
        <h1 className={tt.pageTitle}>Teams</h1>
        <p className={`${tt.subtitle} m-0`}>Every Duty Guard team, its people and plan. Extend any team&apos;s or person&apos;s trial.</p>
      </header>

      <section className={`${tt.panel} flex flex-col gap-3 p-5`}>
        <h2 className={tt.title}>One Person&apos;s Trial</h2>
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
            {!person.team?.workspace && <Extend current={person.trialEndsAt} busy={busy === person.id} onSave={(endsAt) => void extend({ userId: person.id }, endsAt)} />}
          </div>
        )}
      </section>

      {teams === null ? (
        <div className={`${ui.skeleton} h-64 w-full`} />
      ) : !teams.length ? (
        <p className={`${tt.panel} ${tt.body} m-0 p-5`}>No teams yet.</p>
      ) : (
        <ul className="m-0 flex list-none flex-col gap-3 p-0">
          {teams.map((t) => (
            <li key={t.id} className={`${tt.panel} flex flex-col gap-3 p-5`}>
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="flex min-w-0 flex-col gap-1">
                  <span className="flex flex-wrap items-center gap-2">
                    <span className={tt.title}>{t.name}</span>
                    <span className={tt.chip(PLAN_TONE[t.plan.kind as keyof typeof PLAN_TONE] ?? "neutral")}>{planLabel(t.plan)}</span>
                    {!t.workspace && <span className={tt.chip("warning")}>Classify only: Duty Guard not set up</span>}
                  </span>
                  <span className={tt.caption}>
                    Owner: {t.owner ? t.owner.name || t.owner.email : "none"} · {t.members.length} {t.members.length === 1 ? "person" : "people"}
                    {t.plan.seats ? ` of ${t.plan.seats} seats` : ""}
                    {t.invites ? ` · ${t.invites} invited` : ""} · made {day(t.createdAt)}
                    {t.trialEndsOverride ? ` · trial extended to ${day(t.trialEndsOverride)}` : ""}
                  </span>
                </div>
                {t.workspace && t.plan.kind !== "paid" && <Extend current={t.plan.trialEndsAt} busy={busy === t.id} onSave={(endsAt) => void extend({ teamId: t.id }, endsAt)} />}
              </div>
              <ul className="m-0 flex list-none flex-wrap gap-2 p-0">
                {t.members.map((m) => (
                  <li key={m.id} className={tt.chip(m.covered ? "neutral" : "warning")} title={m.covered ? undefined : "Not covered by the plan"}>
                    {m.name || m.email} · {m.role}
                    {m.access === "view" ? " · view only" : ""}
                  </li>
                ))}
              </ul>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
