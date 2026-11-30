"use client";

import { ReactNode, useCallback, useEffect, useMemo, useState } from "react";
import toast from "react-hot-toast";
import { useUser } from "@/contexts/UserContext";
import { MixpanelEvent, registerMixpanelSuperProperties, setUserProperties, trackEvent } from "@/libs/mixpanel";
import {
  ANONYMOUS_ACCESS,
  canSpendCheck,
  CheckKind,
  checksLeft,
  freeCheck,
  hasAudits,
  hasChecked,
  isPaid,
  NO_USAGE,
  TrackerAccess,
  trackerAccessFrom,
  trialNotStarted,
} from "@/libs/tariff-tracker/plan";
import { REVERSE_TRIAL } from "@/components/pricing-calculator/lib/pricing";
import { TrackerAccessContext, TrackerAccessValue, UpgradeTrigger } from "./accessContext";
import { PREMIUM_FEATURES, PremiumFeature } from "./features";
import { currentPath, signupHref } from "./signup";
import { LimitDialog } from "./LimitDialog";
import { UpgradeDialog } from "./UpgradeDialog";
import { sameWorkspace, Workspace, workspaceFor } from "../workspace";

// Loads the visitor's plan (from /api/tracker/access, which decides), spends the usage-based
// trial's checks (through /api/tracker/checks, which enforces them) and owns the way up: the
// plans dialog. Around the whole Duty Guard.

// Signed in, plan unknown (the request failed): the free plan, without a trial date (so nothing
// says the trial ended); the server decides what's actually covered
const FALLBACK_ACCESS: TrackerAccess = { ...trackerAccessFrom({ usage: NO_USAGE, activePlans: [], trialStartedAt: "2000-01-01T00:00:00Z", now: Infinity }), trialEndsAt: null };

export const TrackerAccessProvider = ({ children }: { children: ReactNode }) => {
  const { user, isLoading: userLoading } = useUser();
  const [access, setAccess] = useState<TrackerAccess>(ANONYMOUS_ACCESS);
  const [loading, setLoading] = useState(true);
  // Kept after closing, so the dialog's text doesn't change while it fades out
  const [dialog, setDialog] = useState<{ feature: PremiumFeature; open: boolean }>({ feature: "plan", open: false });
  const closeDialog = () => setDialog((d) => ({ ...d, open: false }));
  const userId = user?.id ?? null;

  const load = useCallback(async () => {
    // An admin's trial preview (?trialPreview=, see the access route), kept while they move around
    const stage = new URL(window.location.href).searchParams.get("trialPreview");
    if (stage) window.sessionStorage.setItem("tracker-trial-preview", stage);
    const preview = stage ?? window.sessionStorage.getItem("tracker-trial-preview");
    const res = await fetch(`/api/tracker/access${preview && preview !== "off" ? `?trialPreview=${encodeURIComponent(preview)}` : ""}`, { cache: "no-store" });
    if (!res.ok) throw new Error(`Access request failed (${res.status})`);
    return (await res.json()) as TrackerAccess;
  }, []);

  useEffect(() => {
    if (userLoading) return;
    if (!userId) {
      setAccess(ANONYMOUS_ACCESS);
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    load()
      .then((next) => !cancelled && setAccess(next))
      .catch((e) => {
        console.error("Error loading Duty Guard access:", e);
        // Spending a check asks the server
        if (!cancelled) setAccess(FALLBACK_ACCESS);
      })
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [userId, userLoading, load]);

  // On every event after this, and on the profile: the account's Duty Guard plan, to split any
  // report by plan. Trial Started and Trial Ended are sent by the server (libs/tariff-tracker/trialEvents.ts)
  useEffect(() => {
    if (!userId || loading || access.preview) return;
    registerMixpanelSuperProperties({ tracker_plan: access.kind, is_paying: isPaid(access) });
    setUserProperties({ tracker_plan: access.kind, is_paying: isPaid(access), paid_plan: access.paidPlan ?? null });
  }, [userId, loading, access]);

  // Back from Stripe checkout (or a plan change): the webhook may land a moment after the redirect, so look twice
  useEffect(() => {
    if (!userId || typeof window === "undefined") return;
    const url = new URL(window.location.href);
    // Or from a plan change in the billing portal (?plan=changed)
    const checkout = url.searchParams.get("checkout") === "success";
    const changed = url.searchParams.get("plan") === "changed";
    if (!checkout && !changed) return;
    url.searchParams.delete("checkout");
    url.searchParams.delete("plan");
    window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}`);
    const purchased = url.searchParams.get("purchased");
    url.searchParams.delete("purchased");
    window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}`);
    toast.success(changed ? "Your plan is updated." : purchased ? `Thanks! You're on ${purchased}.` : "Thanks! Your plan is active.");
    const refresh = () => {
      load()
        .then(setAccess)
        .catch((e: unknown) => console.error("Error refreshing Duty Guard access:", e));
    };
    const retry = setTimeout(refresh, 4000);
    refresh();
    return () => clearTimeout(retry);
  }, [userId, load]);

  // After something on the server changed the plan (the first imports start the trial)
  const refreshAccess = useCallback(() => {
    if (!userId) return;
    load()
      .then(setAccess)
      .catch((e: unknown) => console.error("Error refreshing Duty Guard access:", e));
  }, [userId, load]);

  // Kept the same object while it's the same workspace, so a fresh plan doesn't reload the data
  const [workspace, setWorkspace] = useState<Workspace | null | undefined>(undefined);
  useEffect(() => {
    const next = workspaceFor(userId, access, loading || userLoading);
    setWorkspace((prev) => (sameWorkspace(prev, next) ? prev : next));
  }, [userId, access, loading, userLoading]);

  // On every event: whether the account is on a team, and its role there
  useEffect(() => {
    if (!userId || loading || access.preview) return;
    registerMixpanelSuperProperties({ on_team: Boolean(access.team?.workspace), team_role: access.team?.role ?? null });
  }, [userId, loading, access]);

  const value: TrackerAccessValue = useMemo(() => {
    const signedIn = Boolean(userId);
    // Upgrade Opened is the plans dialog on screen; at the limit, the limit dialog comes first
    // (its "See plans" opens the plans)
    const openUpgrade = (feature: PremiumFeature, trigger: UpgradeTrigger = "user") => {
      // On a team, the owner's plan covers everyone and only the owner changes it
      const team = access.team;
      if (team?.workspace && team.role !== "owner") {
        toast(`${team.ownerName ? `${team.ownerName}, your team's owner,` : "Your team's owner"} manages the plan. Ask them to upgrade.`, { duration: 6000 });
        trackEvent(MixpanelEvent.DUTY_GUARD_UPGRADE_OPENED, { feature, plan: access.kind, trigger, blocked: "team_member" });
        return;
      }
      setDialog({ feature, open: true });
      if (feature === "limit") trackEvent(MixpanelEvent.DUTY_GUARD_LIMIT_DIALOG_SHOWN, { plan: access.kind, pair_limit: access.pairLimit });
      else trackEvent(MixpanelEvent.DUTY_GUARD_UPGRADE_OPENED, { feature, plan: access.kind, trigger });
    };
    const toSignup = () => (window.location.href = signupHref(currentPath()));

    const spendCheck = async (kind: CheckKind, ref: string, feature: PremiumFeature) => {
      if (!signedIn) {
        toSignup();
        return false;
      }
      if (freeCheck(access, kind, ref)) return true;
      if (!canSpendCheck(access, kind, ref)) {
        trackEvent(MixpanelEvent.DUTY_GUARD_ALLOWANCE_USED_UP, { kind, feature });
        openUpgrade(feature);
        return false;
      }
      try {
        const res = await fetch("/api/tracker/checks", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ kind, ref }),
        });
        const body = (await res.json()) as TrackerAccess & { error?: string; access?: TrackerAccess };
        if (!res.ok) {
          if (body.access) setAccess(body.access);
          if (res.status === 402) openUpgrade(feature);
          else toast.error(body.error ?? "Couldn't run that check.");
          return false;
        }
        setAccess(body);
        trackEvent(MixpanelEvent.DUTY_GUARD_CHECK_SPENT, { kind, feature, left: checksLeft(body, kind) });
        return true;
      } catch {
        toast.error("Couldn't run that check. Please try again.");
        return false;
      }
    };

    return {
      loading: loading || userLoading,
      signedIn,
      email: user?.email ?? null,
      access,
      paid: isPaid(access),
      savingsLeft: checksLeft(access, "savings"),
      auditsLeft: checksLeft(access, "audit"),
      spendCheck,
      openUpgrade,
      unlock: (feature) => {
        trackEvent(MixpanelEvent.LOCKED_FEATURE_CTA_CLICKED, { feature, plan: access.kind, page: "tracker" });
        if (!signedIn) toSignup();
        else openUpgrade(feature);
      },
      unlockLabel: !signedIn ? "Create a free account" : "See plans",
      refreshAccess,
      workspace,
    };
  }, [access, loading, userLoading, userId, user?.email, refreshAccess, workspace]);

  // Back from the calculator's sign-up for a Duty Guard feature (`trial=<feature>`): the trial is
  // already on, so say what it includes. `upgrade=<feature>` opens the plans for that feature,
  // unless the plan has it already.
  useEffect(() => {
    if (value.loading || !value.signedIn || typeof window === "undefined") return;
    const url = new URL(window.location.href);
    const upgrade = url.searchParams.get("upgrade");
    const trial = url.searchParams.has("trial");
    if (!upgrade && !trial) return;
    url.searchParams.delete("upgrade");
    url.searchParams.delete("trial");
    window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}`);
    if (trial && !value.paid) {
      toast.success(
        trialNotStarted(value.access)
          ? `Your ${REVERSE_TRIAL.days}-day free trial is ready. It starts when you add your imports to Duty Guard.`
          : value.access.kind === "trial"
          ? `Your ${REVERSE_TRIAL.days}-day free trial is on: everything in Duty Guard.`
          : "Your free plan is on: Tariff News alerts, sourcing insights and your whole catalog.",
        { duration: 6000 }
      );
    }
    // A Duty Guard Pro plan has it all; an alerts plan can still move up (the upsell emails land here)
    if (upgrade && !(value.paid && hasAudits(value.access))) value.openUpgrade(upgrade in PREMIUM_FEATURES ? (upgrade as PremiumFeature) : "plan", "link");
  }, [value]);

  return (
    <TrackerAccessContext.Provider value={value}>
      {children}
      {/* At the limit, the limit first (LimitDialog), then the plans */}
      <LimitDialog
        open={dialog.open && dialog.feature === "limit"}
        access={access}
        onSeePlans={() => {
          setDialog({ feature: "tracking", open: true });
          trackEvent(MixpanelEvent.DUTY_GUARD_UPGRADE_OPENED, { feature: "tracking", from: "limit", plan: access.kind, trigger: "user" });
        }}
        onClose={closeDialog}
      />
      <UpgradeDialog
        open={dialog.open && dialog.feature !== "limit"}
        feature={dialog.feature}
        access={access}
        onClose={closeDialog}
      />
    </TrackerAccessContext.Provider>
  );
};
