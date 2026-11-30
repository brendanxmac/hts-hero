import { NextResponse } from "next/server";
import { createAdminClient, createClient } from "@/app/api/supabase/server";
import { acceptInvite, checkJoin, readInvite } from "@/libs/tariff-tracker/teamActions";
import { inviteOpen, isRefusal } from "@/libs/tariff-tracker/team";
import { refusal, subscriptionStatus, teamRoute } from "@/libs/tariff-tracker/teamRoute";

export const dynamic = "force-dynamic";

// The invite behind a link (?token=), for the join page: the team, who sent it and the address it's
// for, and, signed in, whether they can join and why not. Works signed out, so the page can say
// what they're joining before they sign up.
export async function GET(req: Request) {
  try {
    const token = new URL(req.url).searchParams.get("token") ?? "";
    const db = createAdminClient();
    const found = token ? await readInvite(db, token) : null;
    if (!found) return NextResponse.json({ error: "This invite link isn't valid. Ask your team admin for a new one.", reason: "not_found" }, { status: 404 });
    const {
      data: { user },
    } = await createClient().auth.getUser();
    const invite = { teamName: found.teamName, inviterName: found.inviterName, email: found.invite.email, role: found.invite.role, access: found.invite.access, open: inviteOpen(found.invite) };
    if (!user) return NextResponse.json({ invite, signedIn: false });
    const check = await checkJoin(db, user.id, token, subscriptionStatus, user.email ?? null);
    return NextResponse.json({ invite, signedIn: true, email: user.email, canJoin: check.ok, ...(isRefusal(check) ? { reason: check.reason, error: check.message } : {}) });
  } catch (e) {
    console.error("Reading a team invite:", e);
    return NextResponse.json({ error: "Couldn't load this invite. Please try again." }, { status: 500 });
  }
}

// Joins the team
export const POST = teamRoute(async ({ user, db }, req) => {
  const body = (await req.json().catch(() => ({}))) as { token?: string };
  const res = await acceptInvite(db, user.id, String(body.token ?? ""), subscriptionStatus, user.email ?? null);
  if (isRefusal(res)) return refusal(res);
  return NextResponse.json({ ok: true, teamId: res.teamId });
});
