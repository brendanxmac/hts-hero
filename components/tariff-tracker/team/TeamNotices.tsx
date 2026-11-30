"use client";

import { useEffect, useState } from "react";
import { EyeIcon, LockClosedIcon, UserGroupIcon, UserPlusIcon, XMarkIcon } from "@heroicons/react/20/solid";
import * as ui from "@/components/ui/styles";
import * as tt from "@/components/ui/styles/tracker";
import { shouldNudgeInvite } from "@/libs/tariff-tracker/team";
import { useTrackerAccess } from "../access/accessContext";
import { useTrackerNav } from "../shell/TrackerNav";
import { openInviteDialog } from "./teamStore";

// The team's notices around Duty Guard: the screen for someone the team's plan doesn't cover, the
// line for view-only people, and the nudges to invite a team (the Home card, the sidebar button).

// In place of every section, for someone on a team whose plan doesn't cover them (it ended, or has
// fewer seats than people): they see nothing of the team's until the owner buys or frees a seat.
// The Team tab still opens, to see who's on it and leave.
export const TeamLocked = () => {
  const { access } = useTrackerAccess();
  const nav = useTrackerNav();
  const team = access.team;
  if (!team) return null;
  return (
    <section className={`${tt.panel} ${tt.panelPad} mx-auto mt-10 flex max-w-xl flex-col items-start gap-4`}>
      <span className="flex h-12 w-12 items-center justify-center rounded-full bg-warning/15 text-warning" aria-hidden>
        <LockClosedIcon className="h-6 w-6" />
      </span>
      <h1 className={`${tt.display} m-0 text-2xl font-semibold text-base-content`}>
        {team.lockedReason === "seats" ? `${team.name}'s Plan Is Full` : `${team.name}'s Plan Has Ended`}
      </h1>
      <p className={`${tt.body} m-0`}>
        {team.lockedReason === "seats"
          ? `${team.name}'s plan covers fewer people than are on the team, so you can't see its imports for now.`
          : `${team.name}'s free trial or plan has ended, so you can't see the team's imports for now.`}{" "}
        {team.ownerName ? `${team.ownerName}, the team's owner,` : "The team's owner"} can choose a plan to bring everyone back.
      </p>
      <button type="button" className={ui.button({ variant: "secondary" })} onClick={() => nav.openTab("team")}>
        <UserGroupIcon className="h-4 w-4" aria-hidden />
        See Your Team
      </button>
    </section>
  );
};

// Above the sections, for view-only people: why nothing they change sticks
export const ViewOnlyBanner = () => {
  const { access } = useTrackerAccess();
  const team = access.team;
  if (!team?.workspace || !team.covered || team.access !== "view") return null;
  return (
    <div className={`${ui.notice("primary")} mb-3 flex items-center gap-2 text-sm`}>
      <EyeIcon className="h-4 w-4 shrink-0" aria-hidden />
      You have view-only access to {team.name}&apos;s Duty Guard. Your alerts are still your own. Ask a team admin for edit access.
    </div>
  );
};

const DISMISSED_KEY = "hts-hero-duty-guard-invite-nudge-dismissed";

// On Home, once there are imports: invite the team (on the trial, or a plan with room for more
// than one), until a team is under way or it's dismissed on this device
export const InviteNudge = () => {
  const { access, loading } = useTrackerAccess();
  const [dismissed, setDismissed] = useState(true);
  useEffect(() => {
    try {
      setDismissed(window.localStorage.getItem(DISMISSED_KEY) === "1");
    } catch {
      setDismissed(false);
    }
  }, []);
  if (loading || dismissed || !shouldNudgeInvite(access)) return null;
  const dismiss = () => {
    setDismissed(true);
    try {
      window.localStorage.setItem(DISMISSED_KEY, "1");
    } catch {
      // Shown again next visit
    }
  };
  return (
    <section className={`${tt.panel} relative flex flex-wrap items-center gap-4 px-5 py-4 sm:px-6`}>
      <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary" aria-hidden>
        <UserGroupIcon className="h-5 w-5" />
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <h2 className={tt.sectionTitle}>Bring Your Team Into Duty Guard</h2>
        <p className={`${tt.subtitle} m-0`}>
          Invite the people you work with: everyone sees these imports, audits and savings, and gets their own alerts.
          {access.kind === "trial" ? " Your free trial includes your whole team." : ""}
        </p>
      </div>
      <div className="flex items-center gap-2">
        <button type="button" className={ui.button({ variant: "primary", size: "sm" })} onClick={() => openInviteDialog("home")}>
          <UserPlusIcon className="h-4 w-4" aria-hidden />
          Invite Your Team
        </button>
        <button type="button" onClick={dismiss} className="rounded-full p-1.5 text-base-content/60 hover:bg-tt-soft hover:text-base-content" aria-label="Not now">
          <XMarkIcon className="h-4 w-4" aria-hidden />
        </button>
      </div>
    </section>
  );
};

// In the sidebar's foot, while it makes sense to invite (shouldNudgeInvite)
export const InviteTab = ({ collapsed }: { collapsed: boolean }) => {
  const { access, loading } = useTrackerAccess();
  if (loading || !shouldNudgeInvite(access)) return null;
  return collapsed ? (
    <button
      type="button"
      onClick={() => openInviteDialog("sidebar")}
      title="Invite Your Team"
      aria-label="Invite Your Team"
      className="flex h-10 w-10 items-center justify-center self-center rounded-xl text-primary transition-colors hover:bg-tt-side-active focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-primary/40"
    >
      <UserPlusIcon className="h-5 w-5" aria-hidden />
    </button>
  ) : (
    <button
      type="button"
      onClick={() => openInviteDialog("sidebar")}
      className="flex h-10 items-center gap-3 rounded-xl px-3 text-left text-sm font-semibold text-primary transition-colors hover:bg-tt-side-active focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-primary/40"
    >
      <UserPlusIcon className="h-[18px] w-[18px] shrink-0" aria-hidden />
      <span className="flex-1 truncate">Invite Your Team</span>
    </button>
  );
};
