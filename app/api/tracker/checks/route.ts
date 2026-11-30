import { NextRequest, NextResponse } from "next/server";
import { createAdminClient, createClient } from "@/app/api/supabase/server";
import { readTrackerAccess } from "@/libs/tariff-tracker/access";
import { canSpendCheck, CheckKind, freeCheck } from "@/libs/tariff-tracker/plan";
import { canEditWorkspace } from "@/libs/tariff-tracker/team";

export const dynamic = "force-dynamic";

const KINDS: CheckKind[] = ["savings", "audit"];
// A product key ("6110202010-CN") or an entry id (uuid)
const REF = /^[A-Za-z0-9-]{1,80}$/;

// Spends one check from the usage-based trial (PRICING.md): a savings check on one import, or an
// audit check on one entry. Checking the same one again is free. Written with the service role,
// so the browser can't hand itself more than the allowance. Duty Guard Pro plans' savings follow the
// plan's coverage; their audits are unlimited but still recorded, for the 10 Audit guarantee.
export async function POST(req: NextRequest) {
  try {
    const {
      data: { user },
    } = await createClient().auth.getUser();
    if (!user) {
      return NextResponse.json({ error: "Create a free account to check your imports." }, { status: 401 });
    }

    const { kind, ref } = (await req.json().catch(() => ({}))) as { kind?: string; ref?: string };
    if (!KINDS.includes(kind as CheckKind) || typeof ref !== "string" || !REF.test(ref)) {
      return NextResponse.json({ error: "Unknown check." }, { status: 400 });
    }

    const admin = createAdminClient();
    const access = await readTrackerAccess(admin, user.id);
    if (freeCheck(access, kind as CheckKind, ref)) return NextResponse.json(access);
    // On a team the checks are the team's: view-only people, and those past its plan, can't spend them
    if (!canEditWorkspace(access)) {
      const error = access.team?.covered === false
        ? "Your team's plan doesn't cover you right now. Ask your team's owner about the plan."
        : "You have view-only access to your team's Duty Guard. Ask a team admin for edit access.";
      return NextResponse.json({ error, access }, { status: 403 });
    }
    if (!canSpendCheck(access, kind as CheckKind, ref)) {
      return NextResponse.json(
        { error: kind === "savings" ? "Savings checks come with Duty Guard Pro." : "Audit checks come with Duty Guard Pro.", access },
        { status: 402 }
      );
    }

    const teamId = access.team?.workspace ? access.team.id : null;
    const { error } = await admin.from("tracker_checks").insert({ user_id: user.id, kind, ref, ...(teamId && { team_id: teamId }) });
    // A second click that raced the first: the check exists, so report it
    if (error && error.code !== "23505") throw error;

    return NextResponse.json(await readTrackerAccess(admin, user.id));
  } catch (e) {
    console.error("Error spending a Duty Guard check:", e);
    return NextResponse.json({ error: "Couldn't run that check. Please try again." }, { status: 500 });
  }
}
