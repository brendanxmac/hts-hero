import { NextResponse } from "next/server";
import { isRefusal } from "@/libs/tariff-tracker/team";
import { leaveTeam } from "@/libs/tariff-tracker/teamActions";
import { refusal, teamRoute } from "@/libs/tariff-tracker/teamRoute";

export const dynamic = "force-dynamic";

// Leaves the team: the person loses its data and goes back to their own (the owner hands over first)
export const POST = teamRoute(async ({ user, db }) => {
  const res = await leaveTeam(db, user.id);
  if (isRefusal(res)) return refusal(res);
  return NextResponse.json({ ok: true });
});
