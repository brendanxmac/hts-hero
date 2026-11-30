import { createHash, randomBytes, randomUUID } from "crypto";
import { SupabaseClient } from "@supabase/supabase-js";
import { hasActivePlan, readTeamById, readTeamContext, readTeamPlanAccess, readTrackerAccess, readTrial, TeamContext } from "./access";
import {
  canChangeMember,
  canCreateTeam,
  canInvite,
  canJoin,
  cleanTeamName,
  canLeave,
  Decision,
  INVITE_DAYS,
  INVITES_PER_DAY,
  InviteRow,
  inviteOpen,
  isRefusal,
  isTeamAdmin,
  MemberChange,
  memberAccess,
  memberCoverage,
  memberRole,
  PayingStatus,
  Refusal,
  seatLimit,
  TeamAccessLevel,
  TeamMemberRow,
  TeamRole,
} from "./team";

// What the team API routes (app/api/tracker/team) do, with the service role. Every change checks
// the rules in team.ts first, and is written to team_events.

type Db = SupabaseClient;

export type ActionResult<T = object> = ({ ok: true } & T) | Refusal;

const DAY = 24 * 60 * 60 * 1000;

// users.role kept for the site's own admins: never changed by joining or leaving a team
const SITE_ROLES = ["superAdmin", "importer"];
export const roleAfter = (current: string | null, next: "user" | "admin") => (SITE_ROLES.includes(current ?? "") ? current : next);

export const must = <T>(res: { data: T; error: { message: string } | null }, what: string): T => {
  if (res.error) throw new Error(`${what}: ${res.error.message}`);
  return res.data;
};

export const logEvent = async (db: Db, teamId: string, kind: string, actorId: string | null, subjectId: string | null = null, details: Record<string, unknown> | null = null) => {
  const { error } = await db.from("team_events").insert({ team_id: teamId, actor_id: actorId, subject_id: subjectId, kind, details });
  if (error) console.error(`Logging team event ${kind}:`, error.message);
};

export const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

export const isEmail = (s: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s) && s.length <= 320;

export const normalizeEmails = (raw: string[] | string) =>
  Array.from(
    new Set(
      (Array.isArray(raw) ? raw : raw.split(/[\s,;]+/))
        .map((e) => e.trim().toLowerCase())
        .filter(Boolean)
    )
  );

// A team name from what we know: the company in the email domain, else the person's name
export const defaultTeamName = (email: string | null, name: string | null) => {
  const domain = email?.split("@")[1]?.toLowerCase() ?? "";
  const personal = ["gmail.com", "yahoo.com", "hotmail.com", "outlook.com", "icloud.com", "aol.com", "live.com", "msn.com", "proton.me", "protonmail.com", "me.com"];
  if (domain && !personal.includes(domain)) {
    const company = domain.split(".").slice(-2, -1)[0] ?? domain;
    return company.charAt(0).toUpperCase() + company.slice(1);
  }
  const first = name?.trim().split(/\s+/)[0];
  return first ? `${first}'s Team` : "My Team";
};

export const readProfile = async (db: Db, userId: string) =>
  must(
    await db.from("users").select("id, email, name, role, team_id, team_access, team_joined_at, created_at, stripe_customer_id").eq("id", userId).maybeSingle(),
    "Loading the profile"
  ) as (TeamMemberRow & { team_id: string | null; stripe_customer_id: string | null }) | null;

// Brings someone's own Duty Guard data into the team: their catalog, entry audits, savings and their
// history, and the checks they'd spent. Used when they create the team (or set up a Classify team's
// workspace); people who join later keep theirs apart.
export const moveIntoTeam = async (db: Db, userId: string, teamId: string) => {
  const catalog = must(await db.from("tracker_catalogs").select("items, adjustments").eq("user_id", userId).maybeSingle(), "Loading their catalog") as {
    items: unknown;
    adjustments: unknown;
  } | null;
  const existing = must(await db.from("tracker_team_catalogs").select("team_id").eq("team_id", teamId).maybeSingle(), "Loading the team's catalog");
  if (catalog && !existing) {
    must(
      await db.from("tracker_team_catalogs").insert({ team_id: teamId, items: catalog.items, adjustments: catalog.adjustments, version: 1, updated_by: userId }),
      "Saving the team's catalog"
    );
  }
  // Only once it's in the team: if the team already had a catalog, theirs stays theirs
  if (catalog && !existing) must(await db.from("tracker_catalogs").delete().eq("user_id", userId), "Clearing their own catalog");
  for (const table of ["tracker_entries", "tracker_opportunities", "tracker_opportunity_events", "tracker_checks"]) {
    must(await db.from(table).update({ team_id: teamId }).eq("user_id", userId).is("team_id", null), `Moving ${table}`);
  }
};

// Starts a team with this person as its owner and admin, and their data in it. On the trial (the
// team carries it on) or a paid plan.
export const createTeam = async (db: Db, userId: string, name: string | null): Promise<ActionResult<{ teamId: string }>> => {
  const profile = await readProfile(db, userId);
  if (!profile) return { ok: false, reason: "no_profile", message: "Your account isn't ready yet. Please try again in a moment." };
  const access = await readTrackerAccess(db, userId);
  const allowed = canCreateTeam({ access, teamId: profile.team_id });
  if (isRefusal(allowed)) return allowed;
  const trial = await readTrial(db, userId);
  const teamId = randomUUID();
  const now = new Date().toISOString();
  must(
    await db.from("teams").insert({
      id: teamId,
      name: cleanTeamName(name) || defaultTeamName(profile.email, profile.name ?? null),
      owner_id: userId,
      duty_guard_at: now,
      trial_started_at: trial.startedAt,
      trial_ends_override: trial.endsOverride,
      // A Duty Guard team: it gives nobody Classify (libs/supabase/user.ts)
      classify_team: false,
    }),
    "Creating the team"
  );
  // Only while they're still on no team: two tabs inviting at once make one team, not two
  const joined = must(
    await db
      .from("users")
      .update({ team_id: teamId, role: roleAfter(profile.role, "admin"), team_access: "edit", team_joined_at: now })
      .eq("id", userId)
      .is("team_id", null)
      .select("id"),
    "Adding the owner"
  ) as { id: string }[];
  if (!joined.length) {
    await db.from("teams").delete().eq("id", teamId);
    return { ok: false, reason: "on_team", message: "You're already on a team." };
  }
  await moveIntoTeam(db, userId, teamId);
  await logEvent(db, teamId, "created", userId);
  return { ok: true, teamId };
};

// A team from Classify, set up for Duty Guard by one of its admins: they become its owner (their
// plan covers it) and bring their data; everyone else on it keeps theirs apart
export const setUpWorkspace = async (db: Db, userId: string): Promise<ActionResult<{ teamId: string }>> => {
  const ctx = await readTeamContext(db, userId);
  if (!ctx) return { ok: false, reason: "no_team", message: "You're not on a team." };
  if (ctx.team.duty_guard_at) return { ok: true, teamId: ctx.team.id };
  const me = ctx.members.find((m) => m.id === userId)!;
  if (!isTeamAdmin(memberRole(ctx.team, me))) return { ok: false, reason: "not_admin", message: "Ask a team admin to set up Duty Guard for your team." };
  const access = await readTrackerAccess(db, userId);
  if (access.kind !== "trial" && access.kind !== "paid") return { ok: false, reason: "plan", message: "Teams come with a Duty Guard plan. Choose one to set up your team." };
  // Someone else on it paying for their own plan would be billed twice: they cancel first
  for (const m of ctx.members) {
    if (m.id !== userId && (await hasActivePlan(db, m.id))) {
      return { ok: false, reason: "member_paying", message: `${m.name || m.email} has their own Duty Guard plan. They need to cancel it before your team shares one.` };
    }
  }
  const trial = await readTrial(db, userId);
  // Only while it isn't set up: two admins at once, the first wins and the second just joins it
  const setUp = must(
    await db
      .from("teams")
      .update({ owner_id: userId, duty_guard_at: new Date().toISOString(), trial_started_at: trial.startedAt, trial_ends_override: trial.endsOverride })
      .eq("id", ctx.team.id)
      .is("duty_guard_at", null)
      .select("id"),
    "Setting up the workspace"
  ) as { id: string }[];
  if (!setUp.length) return { ok: true, teamId: ctx.team.id };
  must(await db.from("users").update({ team_joined_at: new Date().toISOString() }).eq("id", userId), "Dating the owner's seat");
  await moveIntoTeam(db, userId, ctx.team.id);
  await logEvent(db, ctx.team.id, "workspace_set_up", userId);
  return { ok: true, teamId: ctx.team.id };
};

export const openInvites = async (db: Db, teamId: string, now = Date.now()) => {
  const rows = must(
    await db.from("team_invites").select("id, team_id, email, role, access, expires_at, accepted_at, revoked_at, created_at, invited_by").eq("team_id", teamId).is("accepted_at", null).is("revoked_at", null),
    "Loading invites"
  ) as (InviteRow & { created_at: string; invited_by: string | null })[];
  return rows.filter((i) => inviteOpen(i, now));
};

// One invite: a new link (renewing the open one, or closing an expired one first), recorded and
// emailed. Returns the link's token. Used by admins of the team, and by the site admin.
export const issueInvite = async (
  db: Db,
  m: { teamId: string; email: string; role: "user" | "admin"; access: TeamAccessLevel; invitedBy: string | null; existingId: string | null; teamName: string; inviterName: string },
  send: (args: { email: string; token: string; teamName: string; inviterName: string; admin: boolean; viewOnly: boolean; expiresAt: string }) => Promise<void>
) => {
  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + INVITE_DAYS * DAY).toISOString();
  if (m.existingId) {
    must(
      await db.from("team_invites").update({ token_hash: hashToken(token), expires_at: expiresAt, role: m.role, access: m.access, invited_by: m.invitedBy }).eq("id", m.existingId),
      "Renewing an invite"
    );
  } else {
    // An expired one still blocks the address in the open-invite index: it's closed first
    must(await db.from("team_invites").update({ revoked_at: new Date().toISOString() }).eq("team_id", m.teamId).eq("email", m.email).is("accepted_at", null).is("revoked_at", null), "Closing an old invite");
    must(
      await db.from("team_invites").insert({ team_id: m.teamId, email: m.email, role: m.role, access: m.access, token_hash: hashToken(token), invited_by: m.invitedBy, expires_at: expiresAt }),
      "Saving an invite"
    );
  }
  await logEvent(db, m.teamId, m.existingId ? "invite_resent" : "invited", m.invitedBy, null, { email: m.email, role: m.role, access: m.access });
  try {
    await send({ email: m.email, token, teamName: m.teamName, inviterName: m.inviterName, admin: m.role === "admin", viewOnly: m.access === "view", expiresAt });
  } catch (e) {
    console.error("Sending a team invite:", e instanceof Error ? e.message : e);
  }
  return token;
};

export interface InviteOutcome {
  email: string;
  status: "invited" | "resent" | "member" | "invalid";
  // The link, only in development (to try it without email)
  token?: string;
}

// Invites people by email (creating the team first when there's none). `send` emails each invite;
// it's passed in so the routes send with the outbox and tests don't.
export const invite = async (
  db: Db,
  actorId: string,
  input: { emails: string[] | string; role?: "user" | "admin"; access?: TeamAccessLevel; teamName?: string | null },
  send: (args: { email: string; token: string; teamName: string; inviterName: string; admin: boolean; viewOnly: boolean; expiresAt: string }) => Promise<void>
): Promise<ActionResult<{ teamId: string; created: boolean; results: InviteOutcome[] }>> => {
  const emails = normalizeEmails(input.emails);
  if (!emails.length) return { ok: false, reason: "no_emails", message: "Add an email address to invite." };
  if (emails.length > 50) return { ok: false, reason: "too_many", message: "Invite up to 50 people at a time." };
  const role = input.role === "admin" ? "admin" : "user";
  const access: TeamAccessLevel = role === "admin" ? "edit" : input.access === "view" ? "view" : "edit";

  // A day's invite emails, from this person
  const since = new Date(Date.now() - DAY).toISOString();
  const { count: sentToday, error: countError } = await db
    .from("team_events")
    .select("id", { count: "exact", head: true })
    .eq("actor_id", actorId)
    .in("kind", ["invited", "invite_resent"])
    .gte("created_at", since);
  if (countError) throw new Error(`Counting invites: ${countError.message}`);
  if ((sentToday ?? 0) + emails.length > INVITES_PER_DAY) {
    return { ok: false, reason: "rate", message: `You can send up to ${INVITES_PER_DAY} invites a day. Try again tomorrow, or email us if you need more.` };
  }

  let ctx = await readTeamContext(db, actorId);
  let created = false;
  if (!ctx) {
    // Checked before the team is made, so a plan for one person doesn't leave an empty team behind
    const personal = await readTrackerAccess(db, actorId);
    const room = canInvite({ role: "owner", access: personal, members: 1, openInvites: 0, adding: emails.length });
    if (isRefusal(room)) return room;
    const made = await createTeam(db, actorId, input.teamName ?? null);
    if (isRefusal(made)) return made;
    created = true;
    ctx = await readTeamById(db, made.teamId);
  } else if (!ctx.team.duty_guard_at) {
    const set = await setUpWorkspace(db, actorId);
    if (isRefusal(set)) return set;
    ctx = await readTeamById(db, ctx.team.id);
  }
  if (!ctx) throw new Error("The team went missing");
  const me = ctx.members.find((m) => m.id === actorId);
  if (!me) return { ok: false, reason: "not_member", message: "You're not on this team." };
  const planAccess = await readTeamPlanAccess(db, ctx.team);
  const open = await openInvites(db, ctx.team.id);
  const memberEmails = new Set(ctx.members.map((m) => m.email?.toLowerCase()).filter(Boolean));
  const fresh = emails.filter((e) => isEmail(e) && !memberEmails.has(e) && !open.some((i) => i.email === e));
  const allowed = canInvite({ role: memberRole(ctx.team, me), access: planAccess, members: ctx.members.length, openInvites: open.length, adding: fresh.length });
  if (isRefusal(allowed)) return allowed;

  const inviterName = me.name?.trim() || me.email || "Your teammate";
  const teamName = ctx.team.name?.trim() || "your team";
  const results: InviteOutcome[] = [];
  for (const email of emails) {
    if (!isEmail(email)) {
      results.push({ email, status: "invalid" });
      continue;
    }
    if (memberEmails.has(email)) {
      results.push({ email, status: "member" });
      continue;
    }
    const existing = open.find((i) => i.email === email);
    const token = await issueInvite(db, { teamId: ctx.team.id, email, role, access, invitedBy: actorId, existingId: existing?.id ?? null, teamName, inviterName }, send);
    results.push({ email, status: existing ? "resent" : "invited", ...(process.env.NODE_ENV !== "production" && { token }) });
  }
  return { ok: true, teamId: ctx.team.id, created, results };
};

const requireAdminOf = async (db: Db, actorId: string): Promise<{ ctx: TeamContext; role: TeamRole } | Refusal> => {
  const ctx = await readTeamContext(db, actorId);
  if (!ctx) return { ok: false, reason: "no_team", message: "You're not on a team." };
  const me = ctx.members.find((m) => m.id === actorId)!;
  const role = memberRole(ctx.team, me);
  if (!isTeamAdmin(role)) return { ok: false, reason: "not_admin", message: "Only team admins can do that." };
  return { ctx, role };
};

export const revokeInvite = async (db: Db, actorId: string, inviteId: string): Promise<ActionResult> => {
  const admin = await requireAdminOf(db, actorId);
  if ("ok" in admin) return admin;
  const rows = must(
    await db.from("team_invites").update({ revoked_at: new Date().toISOString() }).eq("id", inviteId).eq("team_id", admin.ctx.team.id).is("accepted_at", null).is("revoked_at", null).select("email"),
    "Withdrawing the invite"
  ) as { email: string }[];
  if (!rows.length) return { ok: false, reason: "not_found", message: "That invite isn't open any more." };
  await logEvent(db, admin.ctx.team.id, "invite_revoked", actorId, null, { email: rows[0].email });
  return { ok: true };
};

// The invite behind a link, and the team it's for (for the join page)
export const readInvite = async (db: Db, token: string) => {
  const invite = must(
    await db.from("team_invites").select("id, team_id, email, role, access, expires_at, accepted_at, revoked_at, invited_by").eq("token_hash", hashToken(token)).maybeSingle(),
    "Loading the invite"
  ) as (InviteRow & { invited_by: string | null }) | null;
  if (!invite) return null;
  const ctx = await readTeamById(db, invite.team_id);
  const inviter = ctx?.members.find((m) => m.id === invite.invited_by);
  return { invite, teamName: ctx?.team.name?.trim() || "a team", inviterName: inviter ? inviter.name?.trim() || inviter.email : null };
};

// Whether someone pays for their own Duty Guard plan, and whether it'll renew. `subscription` reads
// Stripe (passed in: the routes ask Stripe, tests don't).
export const payingStatus = async (
  db: Db,
  userId: string,
  subscription: (customerId: string) => Promise<{ cancelsAt: string | null } | null>
): Promise<PayingStatus> => {
  if (!(await hasActivePlan(db, userId))) return "none";
  const profile = await readProfile(db, userId);
  if (!profile?.stripe_customer_id) return "active";
  const sub = await subscription(profile.stripe_customer_id).catch((): null => null);
  if (!sub) return "active";
  return sub.cancelsAt ? "cancelling" : "active";
};

// signInEmail: the address they signed in with (auth), which only they control. The profile's copy
// can be edited from the browser, so the routes always pass this.
export const checkJoin = async (
  db: Db,
  userId: string,
  token: string,
  subscription: (customerId: string) => Promise<{ cancelsAt: string | null } | null>,
  signInEmail?: string | null
): Promise<Decision & { invite?: InviteRow; ctx?: TeamContext | null }> => {
  const found = await readInvite(db, token);
  const profile = await readProfile(db, userId);
  const ctx = found ? await readTeamById(db, found.invite.team_id) : null;
  if (found && !ctx) return { ok: false, reason: "not_found", message: "This team no longer exists." };
  const planAccess = ctx ? await readTeamPlanAccess(db, ctx.team) : null;
  const decision = canJoin({
    invite: found?.invite ?? null,
    email: (signInEmail !== undefined ? signInEmail : profile?.email) ?? null,
    currentTeamId: profile?.team_id ?? null,
    paying: found && profile ? await payingStatus(db, userId, subscription) : "none",
    teamAccess: planAccess ?? { kind: "free", entitlements: { audits: false, chat: false, alertEmails: 0 } },
    members: ctx?.members.length ?? 0,
  });
  return { ...decision, invite: found?.invite, ctx };
};

export const acceptInvite = async (
  db: Db,
  userId: string,
  token: string,
  subscription: (customerId: string) => Promise<{ cancelsAt: string | null } | null>,
  signInEmail?: string | null
): Promise<ActionResult<{ teamId: string }>> => {
  const check = await checkJoin(db, userId, token, subscription, signInEmail);
  if (isRefusal(check)) return check;
  const invite = check.invite!;
  const profile = (await readProfile(db, userId))!;
  const now = new Date().toISOString();
  // Claimed first, so the same link can't be used twice at once
  const claimed = must(
    await db.from("team_invites").update({ accepted_at: now, accepted_by: userId }).eq("id", invite.id).is("accepted_at", null).is("revoked_at", null).select("id"),
    "Claiming the invite"
  ) as { id: string }[];
  if (!claimed.length) return { ok: false, reason: "used", message: "This invite has already been used." };
  must(
    await db
      .from("users")
      .update({ team_id: invite.team_id, role: roleAfter(profile.role, invite.role === "admin" ? "admin" : "user"), team_access: invite.access, team_joined_at: now })
      .eq("id", userId)
      .is("team_id", null),
    "Joining the team"
  );
  // Two people taking the last seat at once: the later one steps back
  const ctx = await readTeamById(db, invite.team_id);
  const me = ctx?.members.find((m) => m.id === userId);
  if (!ctx || !me) {
    must(await db.from("team_invites").update({ accepted_at: null, accepted_by: null }).eq("id", invite.id), "Releasing the invite");
    return { ok: false, reason: "on_team", message: "You're on another team. Leave it first, then open this invite again." };
  }
  const planAccess = await readTeamPlanAccess(db, ctx.team);
  if (ctx.members.length > seatLimit(planAccess) && !memberCoverage(ctx.team, ctx.members, planAccess, userId).covered) {
    must(await db.from("users").update({ team_id: null, role: roleAfter(profile.role, "user"), team_access: "edit", team_joined_at: null }).eq("id", userId), "Stepping back");
    must(await db.from("team_invites").update({ accepted_at: null, accepted_by: null }).eq("id", invite.id), "Releasing the invite");
    return { ok: false, reason: "seats", message: "This team's plan covers as many people as it has already. Ask your team admin to upgrade or make room." };
  }
  await logEvent(db, invite.team_id, "joined", userId, userId, { role: invite.role, access: invite.access });
  return { ok: true, teamId: invite.team_id };
};

// Whether this person pays for their team's plan (a handover left billing with them)
const paysFor = async (db: Db, ctx: TeamContext, userId: string) =>
  (ctx.team.billing_user_id === userId || ctx.team.owner_id === userId) && (await hasActivePlan(db, userId));

export const offTeam = async (db: Db, member: TeamMemberRow) =>
  must(
    await db.from("users").update({ team_id: null, role: roleAfter(member.role, "user"), team_access: "edit", team_joined_at: null }).eq("id", member.id),
    "Taking them off the team"
  );

export const leaveTeam = async (db: Db, userId: string): Promise<ActionResult> => {
  const ctx = await readTeamContext(db, userId);
  if (!ctx) return { ok: false, reason: "no_team", message: "You're not on a team." };
  const allowed = canLeave({ team: ctx.team, userId, pays: ctx.team.billing_user_id === userId && (await hasActivePlan(db, userId)) });
  if (isRefusal(allowed)) return allowed;
  await offTeam(db, ctx.members.find((m) => m.id === userId)!);
  await logEvent(db, ctx.team.id, "left", userId, userId);
  return { ok: true };
};

export const changeMember = async (db: Db, actorId: string, targetId: string, change: MemberChange): Promise<ActionResult> => {
  const ctx = await readTeamContext(db, actorId);
  if (!ctx) return { ok: false, reason: "no_team", message: "You're not on a team." };
  const actor = ctx.members.find((m) => m.id === actorId)!;
  const target = ctx.members.find((m) => m.id === targetId) ?? null;
  const allowed = canChangeMember({ team: ctx.team, actor, target, change, targetPays: target ? await paysFor(db, ctx, target.id) : false });
  if (isRefusal(allowed)) return allowed;
  const t = target!;
  switch (change) {
    case "remove":
      await offTeam(db, t);
      break;
    case "make_admin":
      must(await db.from("users").update({ role: roleAfter(t.role, "admin"), team_access: "edit" }).eq("id", t.id), "Making them an admin");
      break;
    case "make_member":
      must(await db.from("users").update({ role: roleAfter(t.role, "user") }).eq("id", t.id), "Making them a member");
      break;
    case "set_view":
    case "set_edit":
      must(await db.from("users").update({ team_access: change === "set_view" ? "view" : "edit" }).eq("id", t.id), "Changing their access");
      break;
    case "transfer": {
      // The old owner stays an admin. Their plan keeps covering the team until it ends: billing
      // stays with the purchase
      const oldOwnerPays = await hasActivePlan(db, actorId);
      must(
        await db
          .from("teams")
          .update({ owner_id: t.id, billing_user_id: oldOwnerPays ? actorId : ctx.team.billing_user_id === t.id ? null : ctx.team.billing_user_id ?? null })
          .eq("id", ctx.team.id),
        "Handing over the team"
      );
      must(await db.from("users").update({ role: roleAfter(t.role, "admin"), team_access: "edit" }).eq("id", t.id), "Making the new owner an admin");
      break;
    }
  }
  await logEvent(db, ctx.team.id, change, actorId, t.id);
  return { ok: true };
};

export const renameTeam = async (db: Db, actorId: string, name: string): Promise<ActionResult> => {
  const admin = await requireAdminOf(db, actorId);
  if ("ok" in admin) return admin;
  const clean = cleanTeamName(name);
  if (!clean) return { ok: false, reason: "no_name", message: "Give your team a name (words only, no links)." };
  must(await db.from("teams").update({ name: clean }).eq("id", admin.ctx.team.id), "Renaming the team");
  await logEvent(db, admin.ctx.team.id, "renamed", actorId, null, { name: clean });
  return { ok: true };
};

// What the Team tab shows: everyone on the team (with their role, access and whether the plan
// covers them), open invites for admins, and the team's plan in brief
export const teamOverview = async (db: Db, userId: string) => {
  const ctx = await readTeamContext(db, userId);
  if (!ctx) return null;
  const me = ctx.members.find((m) => m.id === userId)!;
  const role = memberRole(ctx.team, me);
  const planAccess = ctx.team.duty_guard_at ? await readTeamPlanAccess(db, ctx.team) : await readTrackerAccess(db, userId);
  const members = ctx.members.map((m) => ({
    id: m.id,
    name: m.name?.trim() || null,
    email: m.email,
    role: memberRole(ctx.team, m),
    access: memberAccess(ctx.team, m),
    joinedAt: m.team_joined_at ?? null,
    covered: ctx.team.duty_guard_at ? memberCoverage(ctx.team, ctx.members, planAccess, m.id).covered : true,
    you: m.id === userId,
  }));
  const invites = isTeamAdmin(role)
    ? (await openInvites(db, ctx.team.id)).map((i) => ({ id: i.id, email: i.email, role: i.role, access: i.access, expiresAt: i.expires_at, createdAt: i.created_at }))
    : [];
  const limit = seatLimit(planAccess);
  return {
    team: { id: ctx.team.id, name: ctx.team.name?.trim() || "Your Team", workspace: !!ctx.team.duty_guard_at },
    role,
    plan: { kind: planAccess.kind, paidPlan: planAccess.paidPlan, trialEndsAt: planAccess.trialEndsAt, seats: Number.isFinite(limit) ? limit : null },
    members: members.sort((a, b) => ({ owner: 0, admin: 1, member: 2 })[a.role] - ({ owner: 0, admin: 1, member: 2 })[b.role] || (a.name ?? a.email ?? "").localeCompare(b.name ?? b.email ?? "")),
    invites,
  };
};

export type TeamOverview = NonNullable<Awaited<ReturnType<typeof teamOverview>>>;

// ── The site admin (/admin/teams) ──

// Gives a team, or one person, a later trial end
export const extendTrial = async (db: Db, target: { teamId?: string; userId?: string }, endsAt: string, actorId: string | null): Promise<ActionResult> => {
  if (Number.isNaN(Date.parse(endsAt))) return { ok: false, reason: "bad_date", message: "Pick a date." };
  const iso = new Date(endsAt).toISOString();
  if (target.teamId) {
    must(await db.from("teams").update({ trial_ends_override: iso }).eq("id", target.teamId), "Extending the team's trial");
    // A trial that never started (no imports yet) starts now, so the new end means something
    must(await db.from("teams").update({ trial_started_at: new Date().toISOString() }).eq("id", target.teamId).is("trial_started_at", null), "Starting the team's trial");
    await logEvent(db, target.teamId, "trial_extended", actorId, null, { ends_at: iso });
    return { ok: true };
  }
  if (target.userId) {
    const existing = must(await db.from("tracker_onboarding").select("user_id").eq("user_id", target.userId).maybeSingle(), "Loading their trial");
    if (existing) must(await db.from("tracker_onboarding").update({ trial_ends_override: iso }).eq("user_id", target.userId), "Extending their trial");
    else must(await db.from("tracker_onboarding").insert({ user_id: target.userId, trial_ends_override: iso, trial_started_at: new Date().toISOString() }), "Extending their trial");
    must(await db.from("tracker_onboarding").update({ trial_started_at: new Date().toISOString() }).eq("user_id", target.userId).is("trial_started_at", null), "Starting their trial");
    return { ok: true };
  }
  return { ok: false, reason: "no_target", message: "Pick a team or a person." };
};
