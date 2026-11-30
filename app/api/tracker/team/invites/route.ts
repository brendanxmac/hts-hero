import { NextResponse } from "next/server";
import { isRefusal } from "@/libs/tariff-tracker/team";
import { invite, revokeInvite, teamOverview } from "@/libs/tariff-tracker/teamActions";
import { refusal, sendInviteEmail, teamRoute } from "@/libs/tariff-tracker/teamRoute";

export const dynamic = "force-dynamic";

// Invites people by email (admins). With no team yet, this makes one: the inviter owns it, as an
// admin, and their imports move into it. Each invite is emailed straight away.
export const POST = teamRoute(async ({ user, db }, req) => {
  const body = (await req.json().catch(() => ({}))) as { emails?: string[] | string; role?: string; access?: string; teamName?: string };
  const res = await invite(
    db,
    user.id,
    {
      emails: body.emails ?? [],
      role: body.role === "admin" ? "admin" : "user",
      access: body.access === "view" ? "view" : "edit",
      teamName: typeof body.teamName === "string" ? body.teamName : null,
    },
    sendInviteEmail(db)
  );
  if (isRefusal(res)) return refusal(res);
  return NextResponse.json({ created: res.created, results: res.results, overview: await teamOverview(db, user.id) });
});

// Withdraws an open invite (?id=)
export const DELETE = teamRoute(async ({ user, db }, req) => {
  const id = new URL(req.url).searchParams.get("id") ?? "";
  const res = await revokeInvite(db, user.id, id);
  if (isRefusal(res)) return refusal(res);
  return NextResponse.json(await teamOverview(db, user.id));
});
