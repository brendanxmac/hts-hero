import { NextResponse } from "next/server";
import { isRefusal } from "@/libs/tariff-tracker/team";
import { renameTeam, setUpWorkspace, teamOverview } from "@/libs/tariff-tracker/teamActions";
import { refusal, teamRoute } from "@/libs/tariff-tracker/teamRoute";

export const dynamic = "force-dynamic";

// The signed-in person's team, for the Team tab: everyone on it, open invites (admins), the plan;
// null when they're not on one
export const GET = teamRoute(async ({ user, db }) => NextResponse.json(await teamOverview(db, user.id)));

// Renames the team (admins), or sets up a Classify team's Duty Guard workspace ({ setUp: true })
export const PATCH = teamRoute(async ({ user, db }, req) => {
  const body = (await req.json().catch(() => ({}))) as { name?: string; setUp?: boolean };
  const res = body.setUp ? await setUpWorkspace(db, user.id) : await renameTeam(db, user.id, String(body.name ?? ""));
  if (isRefusal(res)) return refusal(res);
  return NextResponse.json(await teamOverview(db, user.id));
});
