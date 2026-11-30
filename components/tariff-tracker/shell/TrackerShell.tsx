"use client";

import { managesPlan } from "@/libs/tariff-tracker/team";
import { InviteTab, ViewOnlyBanner } from "../team/TeamNotices";
import { arrivalSource, EXPAND_SIDEBAR_EVENT } from "../onboarding/arrival";
import { FinishSetupBanner } from "../onboarding/FinishSetupBanner";
import { MouseEvent, ReactNode, useEffect, useState } from "react";
import { ChevronDoubleLeftIcon, ChevronDoubleRightIcon, LockClosedIcon, PlayCircleIcon } from "@heroicons/react/20/solid";
import Image from "next/image";
import Link from "next/link";
import logo from "@/app/logo.svg";
import config from "@/config";
import { trackerSans } from "@/components/ui/font";
import * as tt from "@/components/ui/styles/tracker";
import { THEME } from "@/components/ui/theme";
import { useTrackerAccess } from "../access/accessContext";
import { AccountMenu, PlanBanner, PlanCard } from "../plan";
import { TrialDialog } from "../plan/trial";
import { SECTIONS, sectionUrl, TrackerSection } from "../sections";
import { openFeatureTour } from "../onboarding/tour/tourStore";
import { ThemeSwitch } from "./ThemeSwitch";
import { NavMeta, useNavMeta } from "./useNavMeta";
import { useTrackerNav } from "./TrackerNav";
import { FLOW_SLOT_ID } from "./FlowPage";
import { useHomeWaitsForImports } from "./useNoImportsYet";
import { ListSwitcher } from "../lists/ListSwitcher";
import { ListsDialogHost } from "../lists/ListsDialog";
import { switchList } from "../lists/actions";
import { SaleBanner } from "@/components/sale/SaleBanner";
import { SalePopup } from "@/components/sale/SalePopup";

// Duty Guard as an app (DESIGN_SYSTEM.md §15): a floating sidebar, dark in both modes,
// beside the open section. Each tab's dot and count say what's waiting there (free checks left,
// on the trial); paid-only tabs carry a lock until a plan unlocks them, and still open onto what
// they'd show.
// The plan, the account and light/dark sit at its foot. On narrow screens the sidebar becomes a
// row of tabs across the top. Tabs are real links, but a plain click switches tabs in place.

const useTabLink = (section: TrackerSection) => {
  const { tab, openTab } = useTrackerNav();
  const active = section.slug === tab;
  return {
    active,
    props: {
      href: sectionUrl(section.slug),
      role: "tab",
      "aria-selected": active,
      "aria-controls": `tt-panel-${section.slug}`,
      onClick: (e: MouseEvent<HTMLAnchorElement>) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
        e.preventDefault();
        openTab(section.slug);
      },
    },
  };
};

const DOTS: Record<NavMeta["tone"], string> = {
  error: "bg-error",
  success: "bg-success",
  warning: "bg-warning",
  primary: "bg-primary",
  neutral: "bg-base-content/25",
};

// One style for every count (DESIGN_SYSTEM.md §15 "Sidebar"): a small pill, neutral for a count,
// cobalt for something new, green for money, amber for what needs a look
const META_TEXT: Record<NavMeta["tone"], string> = {
  error: "bg-error/15 text-error",
  success: "bg-success/15 text-success",
  warning: "bg-warning/15 text-warning",
  primary: "bg-primary/20 text-primary",
  neutral: "bg-tt-side-active text-base-content/70",
};

const SidebarTab = ({ section, meta, locked, collapsed }: { section: TrackerSection; meta?: NavMeta; locked: boolean; collapsed: boolean }) => {
  const { active, props } = useTabLink(section);
  // Collapsed: the section's icon alone, its name as the tooltip, and its dot when something waits
  if (collapsed)
    return (
      <a
        {...props}
        id={`tt-tab-${section.slug}`}
        title={meta ? `${section.label} · ${meta.text}` : section.label}
        aria-label={section.label}
        className={`relative flex h-10 w-10 items-center justify-center self-center rounded-xl transition-colors focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-primary/40 ${active ? "bg-tt-side-active text-base-content" : "text-base-content/70 hover:bg-tt-side-active hover:text-base-content"
          } ${section.ready ? "" : "opacity-60"}`}
      >
        <section.Icon className="h-5 w-5" aria-hidden />
        {meta && meta.tone !== "neutral" && <span className={`absolute right-1.5 top-1.5 h-2 w-2 rounded-full ${DOTS[meta.tone]}`} aria-hidden />}
      </a>
    );
  return (
    <a
      {...props}
      id={`tt-tab-${section.slug}`}
      className={`flex h-10 items-center gap-3 rounded-xl px-3 text-sm transition-colors focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-primary/40 ${active ? "bg-tt-side-active font-semibold text-base-content" : "font-medium text-base-content/70 hover:bg-tt-side-active hover:text-base-content"
        } ${section.ready ? "" : "opacity-60"}`}
    >
      {/* The section's icon, as in the collapsed sidebar; what's waiting shows on the right */}
      <section.Icon className={`h-[18px] w-[18px] shrink-0 ${active ? "text-base-content" : "text-base-content/60"}`} aria-hidden />
      <span className="flex-1 truncate">{section.label}</span>
      {locked ? (
        <LockClosedIcon className="h-3.5 w-3.5 text-base-content/60" aria-label="Paid plans" />
      ) : (
        meta && (
          <span className={`rounded-full px-2 py-0.5 text-[0.7rem] font-semibold tabular-nums ${META_TEXT[meta.tone]}`} title={meta.title}>
            {meta.text}
          </span>
        )
      )}
    </a>
  );
};

const TopTab = ({ section }: { section: TrackerSection }) => {
  const { active, props } = useTabLink(section);
  return (
    <a
      {...props}
      className={`whitespace-nowrap rounded-full px-3.5 py-1.5 text-sm font-medium ${active ? "bg-base-content text-base-100" : "text-base-content/70 hover:bg-tt-soft"}`}
    >
      {section.label}
    </a>
  );
};

// The feature tour, any time: in the sidebar's foot, looking like a tab but opening over the page
const TourTab = ({ collapsed }: { collapsed: boolean }) =>
  collapsed ? (
    <button
      type="button"
      onClick={() => openFeatureTour("sidebar")}
      title="Product Tour"
      aria-label="Product Tour"
      className="flex h-10 w-10 items-center justify-center self-center rounded-xl text-base-content/70 transition-colors hover:bg-tt-side-active hover:text-base-content focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-primary/40"
    >
      <PlayCircleIcon className="h-5 w-5" aria-hidden />
    </button>
  ) : (
    <button
      type="button"
      onClick={() => openFeatureTour("sidebar")}
      className="flex h-10 items-center gap-3 rounded-xl px-3 text-left text-sm font-medium text-base-content/70 transition-colors hover:bg-tt-side-active hover:text-base-content focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-primary/40"
    >
      <PlayCircleIcon className="h-[18px] w-[18px] shrink-0 text-base-content/60" aria-hidden />
      <span className="flex-1 truncate">Product Tour</span>
    </button>
  );

const GROUPS = [{ label: "Workspace", id: "workspace" }] as const;

// The sections in the sidebar (some are left out for now: sections.ts)
const SHOWN = SECTIONS.filter((s) => !s.hidden);

// While the app is open the page itself never scrolls: only the section does. Anything added to
// the page outside the app (tooltips, chat) can't stretch it.
const useLockPageScroll = () => {
  useEffect(() => {
    const targets = [document.documentElement, document.body];
    targets.forEach((el) => el.classList.add("overflow-hidden"));
    return () => targets.forEach((el) => el.classList.remove("overflow-hidden"));
  }, []);
};

// The sidebar folds down to its icons, for more room; remembered on this device. An arrival from
// Get Alerts or Stop Overpaying (arrival.ts) starts folded, without saving it, so the import they
// asked for is what they see; "Explore Duty Guard" on its panel opens it
const COLLAPSED_KEY = "hts-hero-tariff-tracker-sidebar-collapsed";

export const TrackerShell = ({ children }: { children: ReactNode }) => {
  useLockPageScroll();
  const [collapsed, setCollapsed] = useState(false);
  useEffect(() => {
    if (arrivalSource()) {
      setCollapsed(true);
    } else {
      try {
        setCollapsed(window.localStorage.getItem(COLLAPSED_KEY) === "1");
      } catch {
        // Not critical
      }
    }
    const expand = () => setCollapsed(false);
    window.addEventListener(EXPAND_SIDEBAR_EVENT, expand);
    return () => window.removeEventListener(EXPAND_SIDEBAR_EVENT, expand);
  }, []);
  const toggleCollapsed = () =>
    setCollapsed((was) => {
      try {
        window.localStorage.setItem(COLLAPSED_KEY, was ? "0" : "1");
      } catch {
        // Not critical
      }
      return !was;
    });
  // A link to one list (?list=, from an alert or the "are you affected" check) shows it; the
  // account's lists may still be loading, and the list shows as soon as it's here
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const list = params.get("list");
    if (!list) return;
    switchList(list, "link");
    params.delete("list");
    const query = params.toString();
    window.history.replaceState(null, "", `${window.location.pathname}${query ? `?${query}` : ""}`);
  }, []);
  const { paid, loading, access } = useTrackerAccess();
  // Plans, prices and sales are for whoever can buy: not a team's other members
  const buyer = managesPlan(access);
  const meta = useNavMeta();
  // No imports yet: no Home (the setup page is on Your Imports), and a visit to it lands there
  const noImports = useHomeWaitsForImports();
  const shown = noImports ? SHOWN.filter((s) => s.slug !== "overview") : SHOWN;

  return (
    // Exactly the screen's height, and the box everything inside is positioned in (relative,
    // overflow hidden): an absolutely positioned dropdown, popover or screen-reader label far down
    // a scrolled section would otherwise be placed against the page and stretch it past the app
    <div className={`${THEME} hts-tracker ${trackerSans.className} relative flex h-svh flex-col overflow-hidden bg-base-200 lg:flex-row lg:gap-4 lg:p-4`}>
      <aside
        className={`hts-tracker-on-dark relative hidden shrink-0 flex-col gap-5 rounded-lg bg-tt-side text-base-content transition-[width] lg:flex ${collapsed ? "w-18 px-2 py-4" : "w-64 p-4 2xl:w-72"}`}
      >
        <div className={`flex items-center gap-2.5 pt-1 ${collapsed ? "flex-col" : "px-2"}`}>
          <Link href="/" className="flex shrink-0 items-center rounded-full bg-base-content p-1" aria-label={`${config.appName} home`}>
            <Image src={logo} alt="" className="w-6" priority width={24} height={24} />
          </Link>
          {!collapsed && (
            <div className="flex min-w-0 flex-1 flex-col">
              <span className={`${tt.display} truncate text-[0.95rem] font-semibold`}>Duty Guard</span>
              <span className="truncate text-xs text-base-content/60">{config.appName}</span>
            </div>
          )}
          <button
            type="button"
            onClick={toggleCollapsed}
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-base-content/60 transition-colors hover:bg-tt-side-active hover:text-base-content"
            aria-label={collapsed ? "Expand the menu" : "Collapse the menu"}
            title={collapsed ? "Expand the menu" : "Collapse the menu"}
          >
            {collapsed ? <ChevronDoubleRightIcon className="h-4 w-4" aria-hidden /> : <ChevronDoubleLeftIcon className="h-4 w-4" aria-hidden />}
          </button>
        </div>
        {/* The list every tab shows (one per client, say) */}
        <ListSwitcher look={collapsed ? "collapsed" : "sidebar"} source="sidebar" />
        <nav role="tablist" aria-orientation="vertical" aria-label="Duty Guard" className="relative flex flex-1 flex-col gap-4 overflow-y-auto">
          {GROUPS.map((group) => (
            <div key={group.label} className="flex flex-col gap-1">
              {collapsed ? (
                <span className="mx-auto mb-1 h-px w-6 bg-base-content/20" aria-hidden />
              ) : (
                <span className="px-3 pb-1 text-[0.7rem] font-bold uppercase tracking-wider text-base-content/60">{group.label}</span>
              )}
              {shown.filter((s) => s.group === group.id).map((section) => (
                <SidebarTab key={section.slug} section={section} meta={meta[section.slug]} locked={section.paidOnly && section.ready && !paid && !loading} collapsed={collapsed} />
              ))}
            </div>
          ))}
          {/* Help sits apart from the daily work, above the plan */}
          <div className="mt-auto flex flex-col gap-1">
            <InviteTab collapsed={collapsed} />
            <TourTab collapsed={collapsed} />
            {shown.filter((s) => s.group === "foot").map((section) => (
              <SidebarTab key={section.slug} section={section} meta={meta[section.slug]} locked={false} collapsed={collapsed} />
            ))}
          </div>
        </nav>
        {!collapsed && <PlanCard />}
        <div className={`flex items-center gap-1 ${collapsed ? "flex-col" : ""}`}>
          {!collapsed && (
            <div className="min-w-0 flex-1">
              <AccountMenu />
            </div>
          )}
          <ThemeSwitch />
        </div>
      </aside>

      {/* Phones and tablets; the sidebar's tabs carry the ids the panels point to */}
      <nav role="tablist" aria-label="Duty Guard" className="flex shrink-0 gap-1 overflow-x-auto border-b border-base-300 bg-base-100 px-2 py-2 lg:hidden">
        {shown.map((section) => (
          <TopTab key={section.slug} section={section} />
        ))}
        <button
          type="button"
          onClick={() => openFeatureTour("sidebar")}
          className="whitespace-nowrap rounded-full px-3.5 py-1.5 text-sm font-medium text-base-content/70 hover:bg-tt-soft"
        >
          Product Tour
        </button>
      </nav>

      {/* The one scroller: positioned, so what's absolutely positioned inside scrolls (and is
          clipped) with it */}
      <div className="relative flex min-h-0 min-w-0 flex-1">
        <main className="relative min-h-0 min-w-0 flex-1 overflow-y-auto">
          <div className="px-4 pt-4 empty:hidden sm:px-6 lg:px-2 lg:pt-0">
            {/* A sale (libs/black-friday.ts), above everything else, while it's on */}
            {buyer && <SaleBanner inApp />}
            <ViewOnlyBanner />
            <FinishSetupBanner />
            {/* <PlanBanner /> */}
            <TrialDialog />
          </div>
          {children}
        </main>
        {/* A flow open over the content, beside the sidebar (FlowPage: the entry audit, the
            savings review); empty, it isn't there */}
        <div id={FLOW_SLOT_ID} className="absolute inset-0 z-30 empty:hidden" />
      </div>
      <ListsDialogHost />
      {buyer && <SalePopup />}
    </div>
  );
};
