import { NextResponse } from "next/server";
import { MemberChange, isRefusal } from "@/libs/tariff-tracker/team";
import { changeMember, teamOverview } from "@/libs/tariff-tracker/teamActions";
import { refusal, teamRoute } from "@/libs/tariff-tracker/teamRoute";

export const dynamic = "force-dynamic";

const CHANGES: MemberChange[] = ["remove", "make_admin", "make_member", "set_view", "set_edit", "transfer"];

// Changes someone on the team: remove them, make them an admin or a member, set view or edit
// access (admins, never themselves), or hand the team over to them (the owner)
export const POST = teamRoute(async ({ user, db }, req) => {
  const body = (await req.json().catch(() => ({}))) as { userId?: string; change?: string };
  if (!body.userId || !CHANGES.includes(body.change as MemberChange)) return NextResponse.json({ error: "Unknown change." }, { status: 400 });
  const res = await changeMember(db, user.id, body.userId, body.change as MemberChange);
  if (isRefusal(res)) return refusal(res);
  return NextResponse.json(await teamOverview(db, user.id));
});
