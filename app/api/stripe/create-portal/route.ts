import { NextResponse, NextRequest } from "next/server";
import Stripe from "stripe";
import { createAdminClient, createClient } from "@/app/api/supabase/server";
import { readTeamContext, readTrackerAccess } from "@/libs/tariff-tracker/access";
import { canChangePlan, isRefusal } from "@/libs/tariff-tracker/team";
import { createCustomerPortal } from "@/libs/stripe";
import { fetchUser } from "../../../../libs/supabase/user";
import { isSellablePlan } from "@/libs/tariff-tracker/plan";
import { trackerPlanChangeFlow } from "@/libs/tariff-tracker/subscription";
import { isSaleLive, SALE_COUPON_ID } from "@/libs/black-friday";

export async function POST(req: NextRequest) {
  try {
    const supabase = createClient();

    const body = await req.json();

    const {
      data: { user },
    } = await supabase.auth.getUser();

    // User who are not logged in can't make a purchase
    if (!user) {
      return NextResponse.json(
        { error: "You must be logged in to view billing information." },
        { status: 401 }
      );
    } else if (!body.returnUrl) {
      return NextResponse.json(
        { error: "Return URL is required" },
        { status: 400 }
      );
    }

    // Get user profile
    const userProfile = await fetchUser(user?.id);

    if (!userProfile?.stripe_customer_id) {
      return NextResponse.json(
        {
          error: "You don't have a billing account yet. Make a purchase first.",
        },
        { status: 400 }
      );
    }

    const tracker = body.app === "tracker";
    // On a team, only the owner changes the Duty Guard plan
    if (tracker && body.changePlan) {
      const team = await readTeamContext(createAdminClient(), user.id);
      const allowed = team?.team.duty_guard_at ? canChangePlan(team.team, user.id) : null;
      if (isRefusal(allowed)) return NextResponse.json({ error: allowed.message }, { status: 403 });
      // The owner of a team still paid by its old owner: the plan is in their Billing, not this one's
      if (team?.team.duty_guard_at && team.team.billing_user_id && team.team.billing_user_id !== user.id && team.team.owner_id === user.id) {
        const access = await readTrackerAccess(createAdminClient(), user.id);
        if (access.kind === "paid" && access.team?.billedTo && !access.team.pays) {
          return NextResponse.json({ error: `Your team's plan is billed to ${access.team.billedTo}. They can change it in their Billing.` }, { status: 409 });
        }
      }
    }
    // A Duty Guard plan change (`changePlan`: true, or the plan to move to): opens on Stripe's confirm
    // page for that plan, or its plan picker, and comes back with ?plan=changed
    const changeTo = typeof body.changePlan === "string" && isSellablePlan(body.changePlan) ? body.changePlan : null;
    const flows =
      tracker && body.changePlan
        ? await trackerPlanChangeFlow(userProfile.stripe_customer_id, changeTo, withParam(body.returnUrl, "plan", "changed"), body.billing === "annual" || body.billing === "monthly" ? body.billing : undefined, isSaleLive() ? SALE_COUPON_ID : null).catch((e): Stripe.BillingPortal.SessionCreateParams.FlowData[] => {
            console.error("Couldn't read Duty Guard subscription:", e);
            return [];
          })
        : [];

    const stripePortalUrl = await createCustomerPortal({
      customerId: userProfile.stripe_customer_id,
      returnUrl: body.returnUrl,
      // "tracker": Duty Guard's billing portal (switching between its tiers only)
      app: tracker ? "tracker" : undefined,
      flows,
    });

    return NextResponse.json({
      url: stripePortalUrl,
    });
  } catch (e) {
    console.error(e);
    return NextResponse.json({ error: e?.message }, { status: 500 });
  }
}

const withParam = (url: string, key: string, value: string) => {
  const next = new URL(url);
  next.searchParams.set(key, value);
  return next.toString();
};
