import { SupabaseClient } from "@supabase/supabase-js";
import { hasActivePlan, readTeamById, readTeamPlanAccess, readTrial, TeamContext } from "./access";
import { cleanTeamName, isRefusal, MemberChange, memberCoverage, memberRole, Refusal, TeamAccessLevel } from "./team";
import {
  ActionResult,
  defaultTeamName,
  isEmail,
  issueInvite,
  logEvent,
  moveIntoTeam,
  must,
  normalizeEmails,
  offTeam,
  openInvites,
  payingStatus,
  readProfile,
  roleAfter,
} from "./teamActions";

// The site admin's team tools (/admin/teams): make a team for someone, add and remove people,
// change roles and access, hand a team over, rename it, set up a Classify team's Duty Guard, and
// look after its invites. Service role only, behind requireAdmin.
//
// The admin isn't held to the plan: a team can be made, and people added, whatever the owner's
// trial or plan, so a customer can be set up by hand (extend the trial to give them time). Who the
// plan covers still follows it, so the page shows anyone it doesn't. What keeps billing and data
// sound still holds: one team per person, someone paying for their own plan cancels first, and the
// owner is changed only by handing the team over.

type Db = SupabaseClient;
type Send = Parameters<typeof issueInvite>[2];
type Subscription = (customerId: string) => Promise<{ cancelsAt: string | null } | null>;

const ADMIN = { by: "admin" };

const no = (reason: string, message: string): Refusal => ({ ok: false, reason, message });

export const likeLiteral = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

const findByEmail = async (db: Db, email: string) => {
  // Case-insensitive, with _ and % taken literally (they're wildcards to ilike)
  const rows = must(await db.from("users").select("id").ilike("email", likeLiteral(email.trim())).limit(2), "Finding the account") as { id: string }[];
  return rows.length === 1 ? readProfile(db, rows[0].id) : null;
};

const teamOf = async (db: Db, teamId: string): Promise<TeamContext | Refusal> => (await readTeamById(db, teamId)) ?? no("not_found", "That team doesn't exist any more.");

const teamName = (ctx: TeamContext) => ctx.team.name?.trim() || "your team";

export interface AddOutcome {
  email: string;
  status: "added" | "invited" | "resent" | "member" | "on_team" | "paying" | "invalid";
  message?: string;
}

// People onto a team: someone with an account joins it now (no email), anyone else gets an invite
export const adminAddPeople = async (
  db: Db,
  teamId: string,
  input: { emails: string[] | string; role?: "user" | "admin"; access?: TeamAccessLevel },
  send: Send,
  subscription: Subscription
): Promise<ActionResult<{ results: AddOutcome[]; uncovered: number }>> => {
  const ctx = await teamOf(db, teamId);
  if ("ok" in ctx) return ctx;
  if (!ctx.team.duty_guard_at) return no("not_set_up", "Set up this team's Duty Guard first.");
  const emails = normalizeEmails(input.emails);
  if (!emails.length) return no("no_emails", "Add an email address.");
  const role = input.role === "admin" ? "admin" : "user";
  const access: TeamAccessLevel = role === "admin" ? "edit" : input.access === "view" ? "view" : "edit";
  const open = await openInvites(db, teamId);
  const owner = ctx.members.find((m) => m.id === ctx.team.owner_id);
  const inviterName = owner?.name?.trim() || owner?.email || "HTS Hero";
  const results: AddOutcome[] = [];
  for (const email of emails) {
    if (!isEmail(email)) {
      results.push({ email, status: "invalid" });
      continue;
    }
    const person = await findByEmail(db, email);
    if (!person) {
      const existing = open.find((i) => i.email === email);
      await issueInvite(db, { teamId, email, role, access, invitedBy: null, existingId: existing?.id ?? null, teamName: teamName(ctx), inviterName }, send);
      results.push({ email, status: existing ? "resent" : "invited" });
      continue;
    }
    if (person.team_id === teamId) {
      results.push({ email, status: "member" });
      continue;
    }
    if (person.team_id) {
      const other = await readTeamById(db, person.team_id);
      results.push({ email, status: "on_team", message: `On ${other?.team.name ?? "another team"}: take them off it first.` });
      continue;
    }
    if ((await payingStatus(db, person.id, subscription)) === "active") {
      results.push({ email, status: "paying", message: "Pays for their own Duty Guard plan: they cancel it first." });
      continue;
    }
    const joined = must(
      await db
        .from("users")
        .update({ team_id: teamId, role: roleAfter(person.role, role), team_access: access, team_joined_at: new Date().toISOString() })
        .eq("id", person.id)
        .is("team_id", null)
        .select("id"),
      "Adding them"
    ) as { id: string }[];
    if (!joined.length) {
      results.push({ email, status: "on_team", message: "Joined another team just now." });
      continue;
    }
    // An invite they had is used up by this
    must(await db.from("team_invites").update({ accepted_at: new Date().toISOString(), accepted_by: person.id }).eq("team_id", teamId).eq("email", email).is("accepted_at", null).is("revoked_at", null), "Closing their invite");
    await logEvent(db, teamId, "added", null, person.id, { ...ADMIN, role, access });
    results.push({ email, status: "added" });
  }
  // Who the plan doesn't cover now (the admin can extend the trial, or the owner upgrade)
  const after = await readTeamById(db, teamId);
  const plan = after ? await readTeamPlanAccess(db, after.team) : null;
  const uncovered = after && plan ? after.members.filter((m) => !memberCoverage(after.team, after.members, plan, m.id).covered).length : 0;
  return { ok: true, results, uncovered };
};

// A new Duty Guard team for someone with an account: they own it (their imports move in, as when
// they start one), then anyone else is added or invited
export const adminCreateTeam = async (
  db: Db,
  input: { ownerEmail: string; name?: string | null; emails?: string[] | string; role?: "user" | "admin"; access?: TeamAccessLevel },
  send: Send,
  subscription: Subscription
): Promise<ActionResult<{ teamId: string; results: AddOutcome[]; uncovered: number }>> => {
  const owner = await findByEmail(db, input.ownerEmail);
  if (!owner) return no("no_account", `No account for ${input.ownerEmail.trim()}. They sign up first, then you can make their team.`);
  if (owner.team_id) {
    const other = await readTeamById(db, owner.team_id);
    return no("on_team", `${owner.email} is already on ${other?.team.name ?? "a team"}.`);
  }
  const trial = await readTrial(db, owner.id);
  const teamId = crypto.randomUUID();
  const now = new Date().toISOString();
  must(
    await db.from("teams").insert({
      id: teamId,
      name: cleanTeamName(input.name) || defaultTeamName(owner.email, owner.name ?? null),
      owner_id: owner.id,
      duty_guard_at: now,
      trial_started_at: trial.startedAt,
      trial_ends_override: trial.endsOverride,
      classify_team: false,
    }),
    "Creating the team"
  );
  const joined = must(
    await db.from("users").update({ team_id: teamId, role: roleAfter(owner.role, "admin"), team_access: "edit", team_joined_at: now }).eq("id", owner.id).is("team_id", null).select("id"),
    "Adding the owner"
  ) as { id: string }[];
  if (!joined.length) {
    await db.from("teams").delete().eq("id", teamId);
    return no("on_team", `${owner.email} joined a team just now.`);
  }
  await moveIntoTeam(db, owner.id, teamId);
  await logEvent(db, teamId, "created", null, owner.id, ADMIN);
  const others = normalizeEmails(input.emails ?? []).filter((e) => e !== owner.email?.toLowerCase());
  if (!others.length) return { ok: true, teamId, results: [], uncovered: 0 };
  const added = await adminAddPeople(db, teamId, { emails: others, role: input.role, access: input.access }, send, subscription);
  if (isRefusal(added)) return added;
  return { ok: true, teamId, results: added.results, uncovered: added.uncovered };
};

// A Classify team's Duty Guard, set up with the owner the admin picks (someone on it): their
// imports move in, everyone else keeps theirs apart
export const adminSetUpWorkspace = async (db: Db, teamId: string, ownerId: string): Promise<ActionResult> => {
  const ctx = await teamOf(db, teamId);
  if ("ok" in ctx) return ctx;
  if (ctx.team.duty_guard_at) return no("set_up", "This team's Duty Guard is already set up.");
  const owner = ctx.members.find((m) => m.id === ownerId);
  if (!owner) return no("not_member", "Pick someone on the team as its owner.");
  // Someone else on it paying for their own plan would be billed twice
  for (const m of ctx.members) {
    if (m.id !== ownerId && (await hasActivePlan(db, m.id))) {
      return no("member_paying", `${m.name || m.email} pays for their own Duty Guard plan. They cancel it before the team shares one.`);
    }
  }
  const trial = await readTrial(db, ownerId);
  const now = new Date().toISOString();
  const setUp = must(
    await db
      .from("teams")
      .update({ owner_id: ownerId, duty_guard_at: now, trial_started_at: trial.startedAt, trial_ends_override: trial.endsOverride })
      .eq("id", teamId)
      .is("duty_guard_at", null)
      .select("id"),
    "Setting up the workspace"
  ) as { id: string }[];
  if (!setUp.length) return no("set_up", "This team's Duty Guard was just set up.");
  must(await db.from("users").update({ role: roleAfter(owner.role, "admin"), team_access: "edit", team_joined_at: now }).eq("id", ownerId), "Making them the owner");
  await moveIntoTeam(db, ownerId, teamId);
  await logEvent(db, teamId, "workspace_set_up", null, ownerId, ADMIN);
  return { ok: true };
};

// Roles, access, removal and handing over, for anyone on the team. The owner stays an admin with
// edit access and is taken off only after handing the team to someone else.
export const adminChangeMember = async (db: Db, teamId: string, targetId: string, change: MemberChange): Promise<ActionResult> => {
  const ctx = await teamOf(db, teamId);
  if ("ok" in ctx) return ctx;
  const target = ctx.members.find((m) => m.id === targetId);
  if (!target) return no("not_member", "They're not on this team.");
  const isOwner = ctx.team.owner_id === targetId;
  if (isOwner && change !== "make_admin" && change !== "set_edit") {
    return no("owner", "That's the owner. Hand the team to someone else first.");
  }
  switch (change) {
    case "remove":
      await offTeam(db, target);
      break;
    case "make_admin":
      must(await db.from("users").update({ role: roleAfter(target.role, "admin"), team_access: "edit" }).eq("id", targetId), "Making them an admin");
      break;
    case "make_member":
      must(await db.from("users").update({ role: roleAfter(target.role, "user") }).eq("id", targetId), "Making them a member");
      break;
    case "set_view":
      if (memberRole(ctx.team, target) !== "member") return no("admin_view", "Admins always edit. Make them a member first.");
      must(await db.from("users").update({ team_access: "view" }).eq("id", targetId), "Changing their access");
      break;
    case "set_edit":
      must(await db.from("users").update({ team_access: "edit" }).eq("id", targetId), "Changing their access");
      break;
    case "transfer": {
      // As when an owner hands it over: the old owner stays an admin, and their plan keeps covering
      // the team until it ends (billing stays with the purchase)
      const oldOwner = ctx.team.owner_id;
      const oldOwnerPays = oldOwner ? await hasActivePlan(db, oldOwner) : false;
      must(
        await db
          .from("teams")
          .update({ owner_id: targetId, billing_user_id: oldOwnerPays ? oldOwner : ctx.team.billing_user_id === targetId ? null : ctx.team.billing_user_id ?? null })
          .eq("id", teamId),
        "Handing over the team"
      );
      must(await db.from("users").update({ role: roleAfter(target.role, "admin"), team_access: "edit" }).eq("id", targetId), "Making the new owner an admin");
      break;
    }
  }
  await logEvent(db, teamId, change, null, targetId, ADMIN);
  return { ok: true };
};

export const adminRenameTeam = async (db: Db, teamId: string, name: string): Promise<ActionResult> => {
  const clean = cleanTeamName(name);
  if (!clean) return no("no_name", "Give the team a name (words only, no links).");
  const rows = must(await db.from("teams").update({ name: clean }).eq("id", teamId).select("id"), "Renaming the team") as { id: string }[];
  if (!rows.length) return no("not_found", "That team doesn't exist any more.");
  await logEvent(db, teamId, "renamed", null, null, { ...ADMIN, name: clean });
  return { ok: true };
};

export const adminRevokeInvite = async (db: Db, teamId: string, inviteId: string): Promise<ActionResult> => {
  const rows = must(
    await db.from("team_invites").update({ revoked_at: new Date().toISOString() }).eq("id", inviteId).eq("team_id", teamId).is("accepted_at", null).is("revoked_at", null).select("email"),
    "Withdrawing the invite"
  ) as { email: string }[];
  if (!rows.length) return no("not_found", "That invite was already used or withdrawn.");
  await logEvent(db, teamId, "invite_revoked", null, null, { ...ADMIN, email: rows[0].email });
  return { ok: true };
};

// A fresh link for an open (or expired) invite, emailed again
export const adminResendInvite = async (db: Db, teamId: string, inviteId: string, send: Send): Promise<ActionResult> => {
  const ctx = await teamOf(db, teamId);
  if ("ok" in ctx) return ctx;
  const invite = must(
    await db.from("team_invites").select("id, email, role, access, accepted_at, revoked_at").eq("id", inviteId).eq("team_id", teamId).maybeSingle(),
    "Loading the invite"
  ) as { id: string; email: string; role: "user" | "admin"; access: TeamAccessLevel; accepted_at: string | null; revoked_at: string | null } | null;
  if (!invite || invite.accepted_at || invite.revoked_at) return no("not_found", "That invite was already used or withdrawn.");
  const owner = ctx.members.find((m) => m.id === ctx.team.owner_id);
  await issueInvite(
    db,
    { teamId, email: invite.email, role: invite.role, access: invite.access, invitedBy: null, existingId: invite.id, teamName: teamName(ctx), inviterName: owner?.name?.trim() || owner?.email || "HTS Hero" },
    send
  );
  return { ok: true };
};

