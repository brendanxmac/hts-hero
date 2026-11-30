"use client";

import { FormEvent, useEffect, useState } from "react";
import toast from "react-hot-toast";
import { UserGroupIcon, XMarkIcon } from "@heroicons/react/20/solid";
import { Dialog } from "@/components/ui/Dialog";
import { Select } from "@/components/ui/Select";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import * as ui from "@/components/ui/styles";
import * as tt from "@/components/ui/styles/tracker";
import { trackerSans } from "@/components/ui/font";
import { THEME } from "@/components/ui/theme";
import { MixpanelEvent, trackEvent } from "@/libs/mixpanel";
import { seatLimit, teamsAvailable } from "@/libs/tariff-tracker/team";
import { useTrackerAccess } from "../access/accessContext";
import { closeInviteDialog, teamChanged, useInviteDialog } from "./teamStore";

// Invites people to the team by email (DESIGN_SYSTEM §15 dialogs). With no team yet, the first
// invite makes one: the person inviting owns it, as an admin, and their imports move in. Each
// address gets an email with a link that works for 7 days. Portals out of Duty Guard, so it
// carries Duty Guard's look itself.

const ROLE_OPTIONS = [
  { value: "user" as const, label: "Member", description: "Works with the team's imports, audits and savings" },
  { value: "admin" as const, label: "Admin", description: "Also invites and manages people" },
];

const ACCESS_OPTIONS = [
  { id: "edit" as const, label: "Can Edit" },
  { id: "view" as const, label: "View Only" },
];

const parseEmails = (text: string) =>
  Array.from(
    new Set(
      text
        .split(/[\s,;]+/)
        .map((e) => e.trim().toLowerCase())
        .filter(Boolean)
    )
  );

export const InviteDialog = () => {
  const { open, from } = useInviteDialog();
  const { access, refreshAccess, openUpgrade } = useTrackerAccess();
  const [emails, setEmails] = useState("");
  const [role, setRole] = useState<"user" | "admin">("user");
  const [level, setLevel] = useState<"edit" | "view">("edit");
  const [teamName, setTeamName] = useState("");
  const [sending, setSending] = useState(false);
  const [refusal, setRefusal] = useState<{ message: string; reason: string } | null>(null);

  const team = access.team;
  const creating = !team;
  const settingUp = !!team && !team.workspace;
  const limit = seatLimit(access);
  const isOwner = !team || team.role === "owner";
  const list = parseEmails(emails);

  useEffect(() => {
    if (!open) return;
    setRefusal(null);
    trackEvent(MixpanelEvent.DUTY_GUARD_TEAM_INVITE_OPENED, { from, plan: access.kind, on_team: Boolean(team?.workspace) });
    // Once per opening
  }, [open]);

  const close = () => {
    if (sending) return;
    closeInviteDialog();
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!list.length) return;
    setSending(true);
    setRefusal(null);
    try {
      const res = await fetch("/api/tracker/team/invites", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ emails: list, role, access: role === "admin" ? "edit" : level, teamName: creating ? teamName : undefined }),
      });
      const body = await res.json();
      if (!res.ok) {
        setRefusal({ message: body.error ?? "Couldn't send the invites.", reason: body.reason ?? "" });
        return;
      }
      const results = (body.results ?? []) as { email: string; status: string }[];
      const sent = results.filter((r) => r.status === "invited" || r.status === "resent").length;
      const skipped = results.filter((r) => r.status === "member").map((r) => r.email);
      const invalid = results.filter((r) => r.status === "invalid").map((r) => r.email);
      trackEvent(MixpanelEvent.DUTY_GUARD_TEAM_INVITES_SENT, { from, count: sent, role, access: role === "admin" ? "edit" : level, created: Boolean(body.created), plan: access.kind });
      if (sent) toast.success(body.created ? `Your team is set up. ${sent === 1 ? "Invite sent" : `${sent} invites sent`}.` : sent === 1 ? "Invite sent." : `${sent} invites sent.`);
      if (skipped.length) toast(`${skipped.join(", ")} ${skipped.length === 1 ? "is" : "are"} already on your team.`);
      if (invalid.length) toast.error(`Not an email address: ${invalid.join(", ")}`);
      setEmails("");
      teamChanged();
      // A new team: the plan, the trial and the data are the team's now
      if (body.created || settingUp) refreshAccess();
      closeInviteDialog();
    } catch {
      setRefusal({ message: "Couldn't send the invites. Please try again.", reason: "" });
    } finally {
      setSending(false);
    }
  };

  const seatsLine = !teamsAvailable(access)
    ? null
    : !Number.isFinite(limit)
      ? "Your free trial includes your whole team: invite as many people as you like."
      : `Your plan covers ${limit} ${limit === 1 ? "person" : "people"}, you included.`;

  return (
    <Dialog open={open} onClose={close} className="relative z-50">
      <div className="fixed inset-0 bg-black/50" aria-hidden />
      <div className="fixed inset-0 flex items-center justify-center p-4">
        <Dialog.Panel className={`${THEME} hts-tracker ${trackerSans.className} ${tt.panel} relative flex max-h-[92vh] w-full max-w-lg flex-col overflow-y-auto p-6 shadow-2xl sm:p-7`}>
          <button type="button" onClick={close} className="absolute right-4 top-4 rounded-full p-1.5 text-base-content/60 hover:bg-tt-soft hover:text-base-content">
            <XMarkIcon className="h-5 w-5" aria-hidden />
            <span className="sr-only">Close</span>
          </button>
          <form onSubmit={submit} className="flex flex-col gap-5">
            <div className="flex flex-col gap-3">
              <span className="flex h-12 w-12 items-center justify-center rounded-full bg-primary/10 text-primary" aria-hidden>
                <UserGroupIcon className="h-6 w-6" />
              </span>
              <Dialog.Title className={`${tt.display} m-0 pr-6 text-2xl font-semibold leading-tight text-base-content`}>
                {creating ? "Invite Your Team" : `Invite People to ${team.name}`}
              </Dialog.Title>
              <p className="m-0 text-sm leading-relaxed text-base-content/70">
                Everyone on your team sees the same imports, entry audits and savings, so nobody keeps their own spreadsheet. Each person sets up their own alerts.
              </p>
            </div>

            {creating && (
              <label className="flex flex-col gap-1.5">
                <span className={ui.fieldLabel}>Team Name</span>
                <input className={ui.input} value={teamName} onChange={(e) => setTeamName(e.target.value)} placeholder="Your company's name" maxLength={80} />
                <span className={tt.caption}>Your imports, audits and savings move into the team. You&apos;ll be its owner.</span>
              </label>
            )}
            {settingUp && (
              <p className={`${ui.notice("primary")} m-0 text-sm`}>
                This sets up Duty Guard for {team.name}: your imports, audits and savings move into the team and you become its owner. Everyone already on {team.name} will see them.
              </p>
            )}

            <label className="flex flex-col gap-1.5">
              <span className={ui.fieldLabel}>Email Addresses</span>
              <textarea
                className={`${ui.textarea} min-h-24`}
                value={emails}
                onChange={(e) => setEmails(e.target.value)}
                placeholder="sam@company.com, kim@company.com"
                autoFocus
                required
              />
              <span className={tt.caption}>Separate addresses with commas or new lines.{list.length > 1 ? ` ${list.length} people.` : ""}</span>
            </label>

            <div className="flex flex-col gap-1.5">
              <span className={ui.fieldLabel}>Role</span>
              <Select<"user" | "admin"> value={role} onChange={setRole} options={ROLE_OPTIONS} label="Role" className="w-full" buttonClassName="w-full" />
            </div>
            {role === "user" && (
              <div className="flex flex-col gap-1.5">
                <span className={ui.fieldLabel}>Access</span>
                <SegmentedControl<"edit" | "view"> label="Access" options={ACCESS_OPTIONS} value={level} onChange={setLevel} fullWidth />
                <span className={tt.caption}>{level === "view" ? "Sees everything, changes nothing. Still gets their own alerts." : "Adds and edits imports, logs audits and works on savings."}</span>
              </div>
            )}

            {seatsLine && <p className={`${tt.caption} m-0`}>{seatsLine}</p>}

            {refusal && (
              <div className={`${ui.notice("warning")} flex flex-col gap-2 text-sm`}>
                <span>{refusal.message}</span>
                {(refusal.reason === "seats" || refusal.reason === "plan") && isOwner && (
                  <button
                    type="button"
                    className={`${ui.link} self-start`}
                    onClick={() => {
                      closeInviteDialog();
                      openUpgrade("plan");
                    }}
                  >
                    See plans
                  </button>
                )}
              </div>
            )}

            <div className="flex flex-wrap items-center justify-end gap-2">
              <button type="button" className={ui.button({ variant: "secondary" })} onClick={close} disabled={sending}>
                Cancel
              </button>
              <button type="submit" className={ui.button({ variant: "primary" })} disabled={sending || !list.length}>
                {sending ? "Sending…" : list.length > 1 ? `Send ${list.length} Invites` : "Send Invite"}
              </button>
            </div>
          </form>
        </Dialog.Panel>
      </div>
    </Dialog>
  );
};
