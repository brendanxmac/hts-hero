import { NextResponse } from "next/server";
import { createAdminClient, createClient } from "@/app/api/supabase/server";
import { readTeamContext } from "@/libs/tariff-tracker/access";
import { fetchUser } from "@/libs/supabase/user";
import { readTrackerSubscription } from "@/libs/tariff-tracker/subscription";

export const dynamic = "force-dynamic";

// The signed-in customer's Duty Guard subscription in Stripe (renewal, cancellation, a failed
// payment), for the plan card; null without one. Asked only on a paid plan.
export async function GET() {
  try {
    const {
      data: { user },
    } = await createClient().auth.getUser();
    if (!user) return NextResponse.json(null);
    // On a team, the subscription is the payer's: nobody else's billing is shown
    const team = await readTeamContext(createAdminClient(), user.id);
    if (team?.team.duty_guard_at && team.team.owner_id !== user.id && team.team.billing_user_id !== user.id) return NextResponse.json(null);
    const profile = await fetchUser(user.id);
    if (!profile?.stripe_customer_id) return NextResponse.json(null);
    return NextResponse.json(await readTrackerSubscription(profile.stripe_customer_id));
  } catch (e) {
    console.error("Error reading Duty Guard subscription:", e);
    return NextResponse.json({ error: "Couldn't load your subscription" }, { status: 500 });
  }
}
