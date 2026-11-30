import { NextResponse } from "next/server";
import type { User } from "@supabase/supabase-js";
import { createAdminClient, createClient } from "@/app/api/supabase/server";
import { sendTransactional } from "@/libs/email/outbox";
import { readTrackerSubscription } from "./subscription";
import type { Refusal } from "./team";

// What the team API routes (app/api/tracker/team) share: the signed-in user and a service-role
// client, refusals as 4xx with their message, and the ways out to email and Stripe.

type Admin = ReturnType<typeof createAdminClient>;

const STATUS: Record<string, number> = {
  not_admin: 403,
  not_owner: 403,
  self: 400,
  owner: 409,
  payer: 409,
  plan: 402,
  seats: 402,
  rate: 429,
  paying: 409,
  on_team: 409,
  already_member: 409,
  wrong_email: 403,
  not_found: 404,
  used: 410,
  revoked: 410,
  expired: 410,
  no_team: 404,
  not_member: 404,
};

export const refusal = (r: Refusal) => NextResponse.json({ error: r.message, reason: r.reason }, { status: STATUS[r.reason] ?? 400 });

export const teamRoute =
  <A extends unknown[]>(handler: (ctx: { user: User; db: Admin }, req: Request, ...rest: A) => Promise<Response>) =>
  async (req: Request, ...rest: A) => {
    try {
      const {
        data: { user },
      } = await createClient().auth.getUser();
      if (!user) return NextResponse.json({ error: "Sign in to manage your team." }, { status: 401 });
      return await handler({ user, db: createAdminClient() }, req, ...rest);
    } catch (e) {
      console.error("Team request failed:", e);
      return NextResponse.json({ error: "Something went wrong. Please try again." }, { status: 500 });
    }
  };

const REASON = "You're getting this because a teammate invited this email address to their Duty Guard team on HTS Hero.";

export const sendInviteEmail =
  (db: Admin) =>
  async (m: { email: string; token: string; teamName: string; inviterName: string; admin: boolean; viewOnly: boolean; expiresAt: string }) => {
    const joinPath = `/team/join?token=${encodeURIComponent(m.token)}`;
    await sendTransactional(db, {
      recipient: m.email,
      template: "team_invite",
      props: { teamName: m.teamName, inviterName: m.inviterName, joinPath, admin: m.admin, viewOnly: m.viewOnly, expiresAt: m.expiresAt, footer: { reason: REASON } },
    });
  };

// Whether a Stripe subscription will renew (for "cancel your own plan before joining")
export const subscriptionStatus = async (customerId: string) => {
  const sub = await readTrackerSubscription(customerId);
  return sub ? { cancelsAt: sub.cancelsAt } : null;
};
