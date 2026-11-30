"use client";

import { Suspense, useCallback, useEffect, useState } from "react";
import Image from "next/image";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { UserGroupIcon } from "@heroicons/react/20/solid";
import config from "@/config";
import logo from "@/app/logo.svg";
import { useUser } from "@/contexts/UserContext";
import { MixpanelEvent, trackEvent } from "@/libs/mixpanel";
import { THEME } from "@/components/ui/theme";
import { trackerDisplay, trackerSans } from "@/components/ui/font";
import * as ui from "@/components/ui/styles";
import * as tt from "@/components/ui/styles/tracker";

// Where a team invite's link lands (/team/join?token=…): what they're joining and who asked, then
// the way in. Signed out: create a free account with the invited email (or sign in), and come back
// here. Signed in with that email: join, and land in the team's Duty Guard. Otherwise, why not and
// what to do about it (another email, another team, a plan of their own to cancel first).

interface InviteInfo {
  invite: { teamName: string; inviterName: string | null; email: string; role: string; access: string; open: boolean };
  signedIn: boolean;
  email?: string;
  canJoin?: boolean;
  reason?: string;
  error?: string;
}

const card = `${tt.panel} ${tt.panelPad} flex w-full max-w-md flex-col gap-5`;

function JoinContent() {
  const params = useSearchParams();
  const token = params.get("token") ?? "";
  const { user, isLoading, signOut } = useUser();
  const [info, setInfo] = useState<InviteInfo | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [joining, setJoining] = useState(false);

  const load = useCallback(async () => {
    setFailed(null);
    try {
      const res = await fetch(`/api/tracker/team/join?token=${encodeURIComponent(token)}`, { cache: "no-store" });
      const body = await res.json();
      if (!res.ok) setFailed(body.error ?? "This invite link isn't valid.");
      else setInfo(body);
    } catch {
      setFailed("Couldn't load this invite. Please try again.");
    }
  }, [token]);

  useEffect(() => {
    if (isLoading) return;
    if (!token) {
      setFailed("This invite link is missing its code. Open the link in your invite email again.");
      return;
    }
    void load();
  }, [token, isLoading, user?.id, load]);

  const here = `/team/join?token=${encodeURIComponent(token)}`;

  const join = async () => {
    setJoining(true);
    try {
      const res = await fetch("/api/tracker/team/join", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token }) });
      const body = await res.json();
      if (!res.ok) {
        setInfo((i) => (i ? { ...i, canJoin: false, reason: body.reason, error: body.error } : i));
        return;
      }
      trackEvent(MixpanelEvent.DUTY_GUARD_TEAM_JOINED, { role: info?.invite.role, access: info?.invite.access });
      window.location.href = "/duty-guard?tab=overview";
    } catch {
      setInfo((i) => (i ? { ...i, canJoin: false, error: "Couldn't join the team. Please try again." } : i));
    } finally {
      setJoining(false);
    }
  };

  const invite = info?.invite;
  const roleLine = invite ? (invite.role === "admin" ? "as an admin" : invite.access === "view" ? "with view-only access" : "as a member") : "";

  return (
    <main className={`${THEME} hts-tracker ${trackerSans.className} ${trackerDisplay.variable} flex min-h-screen w-full flex-col items-center gap-8 bg-base-200 px-4 py-14 sm:py-24`}>
      <Link href="/" className="flex items-center gap-2.5 rounded-full">
        <Image src={logo} alt="" width={36} height={36} priority />
        <span className={`${tt.display} text-2xl font-bold text-base-content`}>{config.appName}</span>
      </Link>

      {failed ? (
        <section className={card}>
          <h1 className={`${tt.display} m-0 text-2xl font-semibold text-base-content`}>This Invite Doesn&apos;t Work</h1>
          <p className={`${tt.body} m-0`}>{failed}</p>
          <Link href="/duty-guard" className={`${ui.button({ variant: "secondary" })} self-start`}>
            Open Duty Guard
          </Link>
        </section>
      ) : !info || !invite ? (
        <div className={`${ui.skeleton} h-72 w-full max-w-md`} aria-busy="true" />
      ) : (
        <section className={card}>
          <span className="flex h-12 w-12 items-center justify-center rounded-full bg-primary/10 text-primary" aria-hidden>
            <UserGroupIcon className="h-6 w-6" />
          </span>
          <div className="flex flex-col gap-2">
            <h1 className={`${tt.display} m-0 text-2xl font-semibold leading-tight text-base-content`}>Join {invite.teamName} on Duty Guard</h1>
            <p className={`${tt.body} m-0`}>
              {invite.inviterName ? `${invite.inviterName} invited` : "You've been invited:"} {invite.email} to join {invite.teamName} {roleLine}. You&apos;ll see the same
              imports, entry audits and savings as the rest of the team, and set up your own alerts.
            </p>
          </div>

          {!info.signedIn ? (
            <div className="flex flex-col gap-3">
              <Link
                href={`/signup?for=team&email=${encodeURIComponent(invite.email)}&redirect=${encodeURIComponent(here)}`}
                className={ui.button({ variant: "primary", size: "lg" })}
              >
                Create a Free Account to Join
              </Link>
              <Link href={`${config.auth.loginUrl}?redirect=${encodeURIComponent(here)}`} className={ui.button({ variant: "secondary" })}>
                I Have an Account: Sign In
              </Link>
              <p className={`${tt.caption} m-0`}>Use {invite.email}: the invite only works for that address.</p>
            </div>
          ) : info.canJoin ? (
            <button type="button" className={ui.button({ variant: "primary", size: "lg" })} onClick={() => void join()} disabled={joining}>
              {joining ? "Joining…" : `Join ${invite.teamName}`}
            </button>
          ) : (
            <div className="flex flex-col gap-3">
              <p className={`${ui.notice("warning")} m-0 text-sm`}>{info.error ?? "You can't join this team right now."}</p>
              {info.reason === "wrong_email" && (
                <button
                  type="button"
                  className={ui.button({ variant: "secondary" })}
                  onClick={async () => {
                    await signOut();
                    window.location.href = `${config.auth.loginUrl}?redirect=${encodeURIComponent(here)}`;
                  }}
                >
                  Sign In as {invite.email}
                </button>
              )}
              {info.reason === "paying" && (
                <Link href="/duty-guard?tab=overview" className={ui.button({ variant: "secondary" })}>
                  Open Duty Guard to Cancel My Plan
                </Link>
              )}
              {info.reason === "on_team" && (
                <Link href="/duty-guard?tab=team" className={ui.button({ variant: "secondary" })}>
                  Open My Team to Leave It
                </Link>
              )}
              {(info.reason === "paying" || info.reason === "on_team") && (
                <button type="button" className={`${ui.link} self-start text-sm`} onClick={() => void load()}>
                  Done? Check again
                </button>
              )}
              {info.reason === "already_member" && (
                <Link href="/duty-guard" className={ui.button({ variant: "primary" })}>
                  Open Duty Guard
                </Link>
              )}
            </div>
          )}
        </section>
      )}
    </main>
  );
}

export default function JoinTeamPage() {
  return (
    <Suspense fallback={<div className="min-h-screen bg-base-200" />}>
      <JoinContent />
    </Suspense>
  );
}
