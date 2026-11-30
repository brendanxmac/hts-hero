"use client";

import { useCallback, useEffect, useState } from "react";
import toast from "react-hot-toast";
import { CheckCircleIcon, EnvelopeIcon, LockClosedIcon, UserGroupIcon, UserPlusIcon } from "@heroicons/react/20/solid";
import { Select } from "@/components/ui/Select";
import * as ui from "@/components/ui/styles";
import * as tt from "@/components/ui/styles/tracker";
import { MixpanelEvent, trackEvent } from "@/libs/mixpanel";
import { isTeamAdmin, MemberChange, seatLimit, TeamRole, teamsAvailable } from "@/libs/tariff-tracker/team";
import type { TeamOverview } from "@/libs/tariff-tracker/teamActions";
import { useTrackerAccess } from "../access/accessContext";
import { SECTIONS } from "../sections";
import { SectionHeader } from "../shell/SectionPage";
import { openInviteDialog, teamChanged, useInviteDialog } from "./teamStore";

// The Team tab (DESIGN_SYSTEM §15): who's on the team, their role and access, open invites, and
// the plan's seats. Admins manage people here; the owner hands the team over. With no team yet,
// why a team helps and the way to start one (the first invite). Signed out, the way to sign up.

const TEAM = SECTIONS.find((s) => s.slug === "team")!;

const ROLE_LABEL: Record<TeamRole, string> = { owner: "Owner", admin: "Admin", member: "Member" };

type Member = TeamOverview["members"][number];

const formatDay = (iso: string) => new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });

const post = async (url: string, body: unknown, method = "POST") => {
  const res = await fetch(url, { method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error ?? "Something went wrong. Please try again.");
  return json;
};

// What an admin can do to someone, as menu choices
const choicesFor = (me: TeamRole, m: Member) => {
  if (m.you || m.role === "owner" || !isTeamAdmin(me)) return [];
  const out: { value: MemberChange; label: string }[] = [];
  if (m.role === "member") {
    out.push({ value: "make_admin", label: "Make Admin" });
    out.push(m.access === "view" ? { value: "set_edit", label: "Allow Editing" } : { value: "set_view", label: "Make View Only" });
  } else out.push({ value: "make_member", label: "Make Member" });
  if (me === "owner") out.push({ value: "transfer", label: "Make Owner" });
  out.push({ value: "remove", label: "Remove from Team" });
  return out;
};

const CONFIRM: Partial<Record<MemberChange, (name: string, team: string) => string>> = {
  remove: (name, team) => `Remove ${name} from ${team}? They lose access to the team's imports, audits and savings straight away.`,
  transfer: (name, team) =>
    `Make ${name} the owner of ${team}? They'll manage the plan from now on and you'll stay on as an admin. If you pay for the plan, it keeps covering the team until you cancel it.`,
};

export const TeamPage = () => {
  const { access, signedIn, loading, refreshAccess, unlock, openUpgrade } = useTrackerAccess();
  const { version } = useInviteDialog();
  const [overview, setOverview] = useState<TeamOverview | null | undefined>(undefined);
  const [busy, setBusy] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/tracker/team", { cache: "no-store" });
      if (!res.ok) throw new Error(String(res.status));
      setOverview(await res.json());
    } catch (e) {
      console.error("Loading the team:", e);
      setOverview(null);
    }
  }, []);

  useEffect(() => {
    if (!signedIn || loading) return;
    void load();
  }, [signedIn, loading, load, version]);

  const act = async (key: string, run: () => Promise<unknown>, done: string, after?: () => void) => {
    setBusy(key);
    try {
      const next = await run();
      if (next && typeof next === "object" && "members" in (next as object)) setOverview(next as TeamOverview);
      else await load();
      toast.success(done);
      after?.();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Something went wrong. Please try again.");
    } finally {
      setBusy(null);
    }
  };

  const change = (m: Member, value: MemberChange) => {
    const name = m.name || m.email || "this person";
    const confirmText = CONFIRM[value]?.(name, overview?.team.name ?? "your team");
    if (confirmText && !window.confirm(confirmText)) return;
    void act(
      `member:${m.id}`,
      () => post("/api/tracker/team/members", { userId: m.id, change: value }),
      value === "remove" ? `${name} was removed.` : value === "transfer" ? `${name} owns the team now.` : "Saved.",
      () => {
        trackEvent(MixpanelEvent.DUTY_GUARD_TEAM_MEMBER_CHANGED, { change: value });
        if (value === "transfer") refreshAccess();
      }
    );
  };

  const leave = () => {
    if (!overview) return;
    if (!window.confirm(`Leave ${overview.team.name}? You'll lose access to the team's imports, audits and savings, and go back to your own.`)) return;
    void act("leave", () => post("/api/tracker/team/leave", {}), `You left ${overview.team.name}.`, () => {
      trackEvent(MixpanelEvent.DUTY_GUARD_TEAM_LEFT, {});
      refreshAccess();
    });
  };

  const setUp = () =>
    act("setup", () => post("/api/tracker/team", { setUp: true }, "PATCH"), "Duty Guard is set up for your team.", () => {
      refreshAccess();
      teamChanged();
    });

  const saveName = () => {
    if (renaming === null) return;
    const name = renaming.trim();
    if (!name || name === overview?.team.name) return setRenaming(null);
    void act("rename", () => post("/api/tracker/team", { name }, "PATCH"), "Team renamed.", () => {
      setRenaming(null);
      refreshAccess();
    });
  };

  const revoke = (id: string, email: string) =>
    act(`invite:${id}`, () => post(`/api/tracker/team/invites?id=${encodeURIComponent(id)}`, undefined, "DELETE"), `The invite to ${email} was withdrawn.`);

  const resend = (email: string, role: string, level: string) =>
    act(`resend:${email}`, () => post("/api/tracker/team/invites", { emails: [email], role, access: level }), `A new invite went to ${email}.`);

  // Signed out
  if (!signedIn && !loading) {
    return (
      <div className="flex flex-col gap-module">
        <SectionHeader section={TEAM} />
        <Intro onStart={() => unlock("plan")} cta="Create a free account" />
      </div>
    );
  }

  if (loading || overview === undefined) {
    return (
      <div className="flex flex-col gap-module" aria-busy="true">
        <SectionHeader section={TEAM} />
        <div className={`${ui.skeleton} h-64 w-full`} />
      </div>
    );
  }

  // No team yet
  if (!overview) {
    const can = teamsAvailable(access);
    const solo = can && seatLimit(access) <= 1;
    return (
      <div className="flex flex-col gap-module">
        <SectionHeader section={TEAM} />
        <Intro
          onStart={() => (can && !solo ? openInviteDialog("team_tab") : openUpgrade("plan"))}
          cta={can && !solo ? "Invite Your Team" : "See plans"}
          note={
            !can
              ? "Teams come with the free trial and every paid plan. Choose a plan to invite your team."
              : solo
                ? "Your plan is for one person. Upgrade to a plan for 25 products or more to add your team."
                : access.kind === "trial"
                  ? "Your free trial includes your whole team: invite as many people as you like."
                  : `Your plan covers ${seatLimit(access)} people, you included.`
          }
        />
      </div>
    );
  }

  const { team, role, plan, members, invites } = overview;
  const admin = isTeamAdmin(role);
  const seats = plan.seats;
  const taken = members.length + invites.length;

  // A team from Classify that hasn't set up Duty Guard yet. Setting it up needs a trial or a paid
  // plan (the admin's covers the team): without one, the way to a plan instead of a button that
  // would only be refused.
  if (!team.workspace) {
    const canSetUp = admin && teamsAvailable(access);
    return (
      <div className="flex flex-col gap-module">
        <SectionHeader section={TEAM} summary={`You're on ${team.name}. Its Duty Guard isn't set up yet, so everyone's imports are still their own.`} />
        <section className={`${tt.panel} ${tt.panelPad} flex flex-col gap-4`}>
          <h2 className={tt.title}>Share Duty Guard with {team.name}</h2>
          <p className={`${tt.body} m-0 max-w-2xl`}>
            {!admin
              ? `Ask an admin of ${team.name} to set up Duty Guard for the team. Until then, your imports are your own.`
              : canSetUp
                ? `Setting it up moves your imports, audits and savings into ${team.name}, and everyone on the team sees them. You become its owner, and your plan covers the team.`
                : `Teams come with the free trial and every paid plan, and your plan has ended. Choose a plan to set up Duty Guard for ${team.name}: your imports, audits and savings move into the team, and your plan covers it.`}
          </p>
          {canSetUp && (
            <button type="button" className={`${ui.button({ variant: "primary" })} self-start`} onClick={() => void setUp()} disabled={busy === "setup"}>
              {busy === "setup" ? "Setting Up…" : `Set Up Duty Guard for ${team.name}`}
            </button>
          )}
          {admin && !canSetUp && (
            <button type="button" className={`${ui.button({ variant: "primary" })} self-start`} onClick={() => openUpgrade("plan")}>
              See plans
            </button>
          )}
          <MemberList members={members} role={role} busy={busy} onChange={change} workspace={false} />
        </section>
      </div>
    );
  }

  const planLine =
    plan.kind === "trial"
      ? `Free trial${plan.trialEndsAt ? ` until ${formatDay(plan.trialEndsAt)}` : ""} · any number of people`
      : plan.kind === "paid"
        ? `${plan.paidPlan} · covers ${seats} ${seats === 1 ? "person" : "people"}${invites.length ? ` · ${invites.length} invited` : ""}`
        : "Free plan · teams need a plan";

  return (
    <div className="flex flex-col gap-module">
      <SectionHeader
        section={TEAM}
        summary={`${team.name} · ${members.length} ${members.length === 1 ? "person" : "people"} · ${planLine}`}
        actions={
          admin && (
            <button type="button" className={ui.button({ variant: "primary" })} onClick={() => openInviteDialog("team_tab")}>
              <UserPlusIcon className="h-4 w-4" aria-hidden />
              Invite People
            </button>
          )
        }
      />

      {plan.kind === "free" && (
        <div className={`${ui.notice("warning")} flex flex-wrap items-center justify-between gap-3 text-sm`}>
          <span>
            {role === "owner"
              ? "Your team's plan has ended, so the rest of your team can't see its imports. Choose a plan to bring them back."
              : "Your team's plan has ended. The owner can choose a plan to bring everyone back."}
          </span>
          {role === "owner" && (
            <button type="button" className={ui.button({ variant: "primary", size: "sm" })} onClick={() => openUpgrade("plan")}>
              See plans
            </button>
          )}
        </div>
      )}
      {plan.kind === "paid" && seats !== null && members.length > seats && (
        <div className={`${ui.notice("warning")} text-sm`}>
          Your plan covers {seats} people and your team has {members.length}, so {members.length - seats} can&apos;t see the team&apos;s imports.{" "}
          {role === "owner" ? "Upgrade, or remove people, to bring them back." : "The owner can upgrade to bring them back."}
        </div>
      )}

      <section className={`${tt.panel} flex flex-col`}>
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-base-300 px-5 py-4 sm:px-6">
          {renaming !== null ? (
            <form
              className="flex flex-wrap items-center gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                saveName();
              }}
            >
              <input className={`${ui.input} w-64`} value={renaming} onChange={(e) => setRenaming(e.target.value)} maxLength={80} autoFocus aria-label="Team name" />
              <button type="submit" className={ui.button({ variant: "primary", size: "sm" })} disabled={busy === "rename"}>
                Save
              </button>
              <button type="button" className={ui.button({ variant: "ghost", size: "sm" })} onClick={() => setRenaming(null)}>
                Cancel
              </button>
            </form>
          ) : (
            <div className="flex items-center gap-3">
              <h2 className={tt.title}>People on {team.name}</h2>
              {admin && (
                <button type="button" className={`${ui.link} text-sm`} onClick={() => setRenaming(team.name)}>
                  Rename
                </button>
              )}
            </div>
          )}
          {seats !== null && (
            <span className={tt.chip(taken >= seats ? "warning" : "neutral")}>
              {taken} of {seats} people
            </span>
          )}
        </div>
        <MemberList members={members} role={role} busy={busy} onChange={change} workspace />
      </section>

      {admin && invites.length > 0 && (
        <section className={`${tt.panel} flex flex-col`}>
          <div className="border-b border-base-300 px-5 py-4 sm:px-6">
            <h2 className={tt.title}>Invites Waiting</h2>
            <p className={`${tt.subtitle} m-0`}>Each link works for 7 days. Open invites count toward the people your plan covers.</p>
          </div>
          <ul className="m-0 flex list-none flex-col divide-y divide-base-300 p-0">
            {invites.map((i) => (
              <li key={i.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3 sm:px-6">
                <div className="flex min-w-0 items-center gap-3">
                  <EnvelopeIcon className="h-4 w-4 shrink-0 text-base-content/50" aria-hidden />
                  <div className="flex min-w-0 flex-col">
                    <span className="truncate text-sm font-medium text-base-content">{i.email}</span>
                    <span className={tt.caption}>
                      {i.role === "admin" ? "Admin" : i.access === "view" ? "Member, view only" : "Member"} · expires {formatDay(i.expiresAt)}
                    </span>
                  </div>
                </div>
                <div className="flex items-center gap-1">
                  <button type="button" className={ui.button({ variant: "ghost", size: "sm" })} onClick={() => void resend(i.email, i.role, i.access)} disabled={busy !== null}>
                    Resend
                  </button>
                  <button type="button" className={ui.button({ variant: "ghost", size: "sm" })} onClick={() => void revoke(i.id, i.email)} disabled={busy !== null}>
                    Withdraw
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className={`${tt.panel} ${tt.panelPad} flex flex-col gap-3`}>
        <h2 className={tt.title}>How Your Team Shares Duty Guard</h2>
        <ul className="m-0 flex list-none flex-col gap-2 p-0">
          {[
            "Everyone sees the same imports, entry audits and savings, and the team's checks.",
            "Each person sets up their own alerts: where they go, and which kinds of tariff news they get.",
            "Admins invite and remove people and choose who can edit. The owner manages the plan.",
            "Someone who leaves loses access to the team's data. What they added stays with the team.",
          ].map((line) => (
            <li key={line} className={`${tt.body} flex items-start gap-2`}>
              <CheckCircleIcon className="mt-0.5 h-4 w-4 shrink-0 text-success" aria-hidden />
              {line}
            </li>
          ))}
        </ul>
        {role !== "owner" && (
          <button type="button" className={`${ui.button({ variant: "secondary", size: "sm" })} mt-2 self-start`} onClick={leave} disabled={busy === "leave"}>
            Leave Team
          </button>
        )}
        {role === "owner" && members.length > 1 && <p className={`${tt.caption} m-0`}>To leave, make someone else the owner first.</p>}
      </section>
    </div>
  );
};

const Intro = ({ onStart, cta, note }: { onStart: () => void; cta: string; note?: string }) => (
  <section className={`${tt.panel} ${tt.panelPad} flex flex-col gap-4`}>
    <span className="flex h-12 w-12 items-center justify-center rounded-full bg-primary/10 text-primary" aria-hidden>
      <UserGroupIcon className="h-6 w-6" />
    </span>
    <h2 className={`${tt.display} m-0 text-2xl font-semibold text-base-content`}>Work on Your Imports Together</h2>
    <p className={`${tt.body} m-0 max-w-2xl`}>
      Invite the people you work with. Everyone sees the same imports, entry audits and savings, so nobody keeps their own spreadsheet, and each person gets alerts the
      way they like them.
    </p>
    {note && <p className={`${tt.caption} m-0`}>{note}</p>}
    <button type="button" className={`${ui.button({ variant: "primary" })} self-start`} onClick={onStart}>
      <UserPlusIcon className="h-4 w-4" aria-hidden />
      {cta}
    </button>
  </section>
);

const MemberList = ({
  members,
  role,
  busy,
  onChange,
  workspace,
}: {
  members: Member[];
  role: TeamRole;
  busy: string | null;
  onChange: (m: Member, change: MemberChange) => void;
  workspace: boolean;
}) => (
  <ul className="m-0 flex list-none flex-col divide-y divide-base-300 p-0">
    {members.map((m) => {
      const choices = workspace ? choicesFor(role, m) : [];
      return (
        <li key={m.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3 sm:px-6">
          <div className="flex min-w-0 items-center gap-3">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-tt-soft text-sm font-semibold text-base-content/80" aria-hidden>
              {(m.name || m.email || "?").charAt(0).toUpperCase()}
            </span>
            <div className="flex min-w-0 flex-col">
              <span className="truncate text-sm font-medium text-base-content">
                {m.name || m.email}
                {m.you && <span className="text-base-content/60"> (you)</span>}
              </span>
              {m.name && <span className={`${tt.caption} truncate`}>{m.email}</span>}
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {!m.covered && (
              <span className={tt.chip("warning")} title="The team's plan doesn't cover them right now">
                <LockClosedIcon className="mr-1 inline h-3 w-3" aria-hidden />
                Not Covered
              </span>
            )}
            <span className={tt.chip(m.role === "owner" ? "primary" : "neutral")}>{ROLE_LABEL[m.role]}</span>
            {workspace && <span className={tt.chip("neutral")}>{m.access === "view" ? "View Only" : "Can Edit"}</span>}
            {choices.length > 0 && (
              <Select<MemberChange | "">
                value=""
                onChange={(v) => v && onChange(m, v)}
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
      );
    })}
  </ul>
);
