import { TrackerAccess } from "./plan";

// Duty Guard teams: the rules, worked out the same way on the server (which decides) and in the
// browser (which shows them). A team shares one workspace: its imports, entry audits, savings and
// checks. Everyone keeps their own alert settings.
//
// - Teams come with the trial (any number of people) and the paid plans (as many people as the
//   plan has alert emails: 1, 3, 6 or 20, the owner included). Not with the free plan.
// - The owner's plan covers the team, and only the owner changes it. The owner is always covered
//   (on the free plan once nothing pays, with what the free plan has).
// - When the plan lapses, or covers fewer people than the team has, those past it lose access until
//   someone buys a plan or a seat frees up. Seats go to the owner, then admins, then by join date.
// - Admins invite and remove people, promote and demote others and set their edit or view access,
//   never their own. The owner hands the team over to another member.
// - Someone already paying for Duty Guard cancels before joining a team; someone on a team can't buy.

export type TeamRole = "owner" | "admin" | "member";
export type TeamAccessLevel = "edit" | "view";

// users.role values that make someone an admin of their team
const ADMIN_ROLES = ["admin", "superAdmin"];

export interface TeamRow {
  id: string;
  name: string | null;
  owner_id: string | null;
  billing_user_id?: string | null;
  duty_guard_at: string | null;
  trial_started_at: string | null;
  trial_ends_override?: string | null;
}

export interface TeamMemberRow {
  id: string;
  email: string | null;
  name?: string | null;
  role: string | null;
  team_access?: string | null;
  team_joined_at?: string | null;
  created_at: string;
}

// What the browser gets about the person's team (TrackerAccess.team)
export interface TeamInfo {
  id: string;
  name: string;
  // The team's Duty Guard workspace is set up: false for a team from Classify that hasn't yet, whose
  // people keep their own data until an admin sets it up
  workspace: boolean;
  role: TeamRole;
  access: TeamAccessLevel;
  // The team's plan covers this person; false: they've no access to its data
  covered: boolean;
  lockedReason: LockReason | null;
  // People the plan covers; null when it's any number (the trial)
  seats: number | null;
  members: number;
  ownerName: string | null;
  // The plan is paid by someone other than the owner (ownership was handed over)
  billedTo: string | null;
  // This person pays for the team's plan now (the owner, or the old owner after a handover)
  pays?: boolean;
}

export type LockReason = "plan" | "seats";

export const memberRole = (team: Pick<TeamRow, "owner_id">, member: Pick<TeamMemberRow, "id" | "role">): TeamRole =>
  team.owner_id === member.id ? "owner" : ADMIN_ROLES.includes(member.role ?? "") ? "admin" : "member";

export const isTeamAdmin = (role: TeamRole) => role === "owner" || role === "admin";

// Owners and admins always edit; everyone else as set
export const memberAccess = (team: Pick<TeamRow, "owner_id">, member: Pick<TeamMemberRow, "id" | "role" | "team_access">): TeamAccessLevel =>
  isTeamAdmin(memberRole(team, member)) ? "edit" : member.team_access === "view" ? "view" : "edit";

// Teams come with the trial and the paid plans
export const teamsAvailable = (access: Pick<TrackerAccess, "kind">) => access.kind === "trial" || access.kind === "paid";

// How many people the plan covers, the owner included: any number on the trial, the plan's alert
// emails on a paid one, nobody on the free plan
export const seatLimit = (access: Pick<TrackerAccess, "kind" | "entitlements">): number =>
  access.kind === "trial" ? Infinity : access.kind === "paid" ? Math.max(1, access.entitlements.alertEmails) : 0;

// Who gets the seats when there are fewer than people: the owner, then admins, then whoever joined first
export const seatOrder = <M extends Pick<TeamMemberRow, "id" | "role" | "team_joined_at" | "created_at">>(team: Pick<TeamRow, "owner_id">, members: M[]): M[] => {
  const rank = (m: M) => ({ owner: 0, admin: 1, member: 2 })[memberRole(team, m)];
  const joined = (m: M) => m.team_joined_at ?? m.created_at;
  return [...members].sort((a, b) => rank(a) - rank(b) || joined(a).localeCompare(joined(b)) || a.id.localeCompare(b.id));
};

// Whether the team's plan covers this person, and why not
export const memberCoverage = (
  team: Pick<TeamRow, "owner_id">,
  members: Pick<TeamMemberRow, "id" | "role" | "team_joined_at" | "created_at">[],
  access: Pick<TrackerAccess, "kind" | "entitlements">,
  userId: string
): { covered: boolean; reason: LockReason | null } => {
  if (team.owner_id === userId) return { covered: true, reason: null };
  if (!teamsAvailable(access)) return { covered: false, reason: "plan" };
  const index = seatOrder(team, members).findIndex((m) => m.id === userId);
  if (index === -1) return { covered: false, reason: "seats" };
  return index < seatLimit(access) ? { covered: true, reason: null } : { covered: false, reason: "seats" };
};

// The access a person past the team's plan has: nothing of the team's
export const lockedAccess = (access: TrackerAccess): TrackerAccess => ({
  ...access,
  kind: "free",
  paidPlan: null,
  pairLimit: 0,
  entitlements: { audits: false, chat: false, alertEmails: 0 },
});

export type Refusal = { ok: false; reason: string; message: string };
export type Decision = { ok: true } | Refusal;
const no = (reason: string, message: string): Refusal => ({ ok: false, reason, message });

// A refusal, typed (the project's TypeScript settings don't narrow on `ok` alone)
export const isRefusal = (r: { ok: boolean } | null | undefined): r is Refusal => !!r && r.ok === false;
const yes: Decision = { ok: true };

// Starting a team (the first invite): on the trial or a paid plan
export const canCreateTeam = ({ access, teamId }: { access: Pick<TrackerAccess, "kind">; teamId: string | null }): Decision => {
  if (teamId) return no("on_team", "You're already on a team.");
  if (!teamsAvailable(access)) return no("plan", "Teams come with a Duty Guard plan. Choose one to invite your team.");
  return yes;
};

// Seats taken: people on the team plus invites still open
const seatsTaken = (members: number, openInvites: number) => members + openInvites;

export const canInvite = ({
  role,
  access,
  members,
  openInvites,
  adding = 1,
}: {
  role: TeamRole;
  access: Pick<TrackerAccess, "kind" | "entitlements">;
  members: number;
  openInvites: number;
  adding?: number;
}): Decision => {
  if (!isTeamAdmin(role)) return no("not_admin", "Only team admins can invite people.");
  if (!teamsAvailable(access)) return no("plan", "Your team's plan has ended. The owner can choose a plan to invite people again.");
  const limit = seatLimit(access);
  if (seatsTaken(members, openInvites) + adding > limit) {
    return no(
      "seats",
      limit <= 1
        ? "Your plan is for one person. Upgrade to add your team."
        : `Your plan covers ${limit} people, and your team (with open invites) already fills it. Upgrade for more, or remove someone first.`
    );
  }
  return yes;
};

// Where the joiner's own Duty Guard subscription stands: none, cancelled (runs to its end, never
// renews), or active (would renew)
export type PayingStatus = "none" | "cancelling" | "active";

export interface InviteRow {
  id: string;
  team_id: string;
  email: string;
  role: "user" | "admin";
  access: TeamAccessLevel;
  expires_at: string;
  accepted_at: string | null;
  revoked_at: string | null;
}

export const INVITE_DAYS = 7;

// Invite emails one person can send a day (new and re-sent): enough for any real team, and a cap on
// anyone using our address to mail strangers
export const INVITES_PER_DAY = 100;

// A team name goes into emails from us: plain words only, no links or markup
export const cleanTeamName = (name: string | null | undefined) =>
  (name ?? "")
    .replace(/[<>]/g, "")
    .replace(/\b(?:https?:\/\/|www\.)\S*/gi, "")
    .replace(/\b\S+\.(?:com|net|org|io|co|ru|cn|xyz|top|info|biz|link|click|app|me|ly)(?:\/\S*)?\b/gi, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80);

export const inviteOpen = (invite: Pick<InviteRow, "expires_at" | "accepted_at" | "revoked_at">, now = Date.now()) =>
  !invite.accepted_at && !invite.revoked_at && Date.parse(invite.expires_at) > now;

const sameEmail = (a: string | null | undefined, b: string | null | undefined) =>
  !!a && !!b && a.trim().toLowerCase() === b.trim().toLowerCase();

export const canJoin = ({
  invite,
  email,
  currentTeamId,
  paying,
  teamAccess,
  members,
  now = Date.now(),
}: {
  invite: InviteRow | null;
  // The signed-in person's account email
  email: string | null;
  currentTeamId: string | null;
  paying: PayingStatus;
  // The team's plan
  teamAccess: Pick<TrackerAccess, "kind" | "entitlements">;
  // People on the team now
  members: number;
  now?: number;
}): Decision => {
  if (!invite) return no("not_found", "This invite link isn't valid. Ask your team admin for a new one.");
  if (invite.accepted_at) return no("used", "This invite has already been used.");
  if (invite.revoked_at) return no("revoked", "This invite was withdrawn. Ask your team admin for a new one.");
  if (Date.parse(invite.expires_at) <= now) return no("expired", "This invite has expired. Ask your team admin to send a new one.");
  if (!sameEmail(invite.email, email)) return no("wrong_email", `This invite is for ${invite.email}. Sign in with that email to join.`);
  if (currentTeamId === invite.team_id) return no("already_member", "You're already on this team.");
  if (currentTeamId) return no("on_team", "You're on another team. Leave it first, then open this invite again.");
  if (paying === "active") return no("paying", "You have your own Duty Guard plan. Cancel it in Billing first, then join: your team's plan will cover you.");
  if (!teamsAvailable(teamAccess)) return no("plan", "This team's plan has ended. Ask the owner to choose a plan, then open this invite again.");
  if (members + 1 > seatLimit(teamAccess)) return no("seats", "This team's plan covers as many people as it has already. Ask your team admin to upgrade or make room.");
  return yes;
};

export type MemberChange = "remove" | "make_admin" | "make_member" | "set_view" | "set_edit" | "transfer";

export const canChangeMember = ({
  team,
  actor,
  target,
  change,
  targetPays,
}: {
  team: Pick<TeamRow, "owner_id">;
  actor: Pick<TeamMemberRow, "id" | "role">;
  target: Pick<TeamMemberRow, "id" | "role"> | null;
  change: MemberChange;
  // The target pays for the team's plan (billing_user_id with a plan running)
  targetPays?: boolean;
}): Decision => {
  const actorRole = memberRole(team, actor);
  if (!target) return no("not_member", "That person isn't on your team.");
  if (change === "transfer") {
    if (actorRole !== "owner") return no("not_owner", "Only the owner can hand over the team.");
    if (actor.id === target.id) return no("self", "You're already the owner.");
    return yes;
  }
  if (!isTeamAdmin(actorRole)) return no("not_admin", "Only team admins can manage people.");
  if (actor.id === target.id) return no("self", change === "remove" ? "To leave the team, use Leave Team." : "You can't change your own role or access.");
  const targetRole = memberRole(team, target);
  if (targetRole === "owner") return no("owner", "The owner can't be changed. They can hand the team over first.");
  if (change === "remove" && targetPays) return no("payer", "This person pays for your team's plan. The owner needs a plan of their own before they're removed.");
  if (change === "set_view" && targetRole === "admin") return no("admin_edits", "Admins always have edit access. Make them a member first.");
  return yes;
};

export const canLeave = ({ team, userId, pays }: { team: Pick<TeamRow, "owner_id">; userId: string; pays: boolean }): Decision => {
  if (team.owner_id === userId) return no("owner", "You own this team. Hand it over to someone else before you leave.");
  if (pays) return no("payer", "You pay for this team's plan. The owner needs a plan of their own before you leave.");
  return yes;
};

// Only the owner chooses or changes the plan; a member on a team can't buy their own
// The owner, or whoever still pays after handing the team over (billing stays with the purchase:
// they can change or cancel it in Billing)
export const canChangePlan = (team: Pick<TeamRow, "owner_id"> & Partial<Pick<TeamRow, "billing_user_id">> | null, userId: string): Decision => {
  if (!team) return yes;
  if (team.owner_id === userId) return yes;
  if (team.billing_user_id && team.billing_user_id === userId) return yes;
  return no("not_owner", "Your team's owner manages the plan.");
};

// Whether to show this person plans, prices and sales: on their own, the owner of a team whose
// workspace is set up, or whoever pays for it. Everyone else can't buy (canChangePlan), so they see
// the team's plan.
export const managesPlan = (access: Pick<TrackerAccess, "team">) => !access.team?.workspace || access.team.role === "owner" || access.team.pays === true;

// Whether the browser may write the workspace: personal, or the team with edit access and covered
export const canEditWorkspace = (access: Pick<TrackerAccess, "team">) => {
  const team = access.team;
  if (!team || !team.workspace) return true;
  return team.covered && team.access === "edit";
};


// Nudge to invite the team: signed in, on the trial or a paid plan with room, and no team yet (or
// an admin of one with only themselves)
export const shouldNudgeInvite = (access: TrackerAccess) => {
  if (access.kind === "anonymous" || !teamsAvailable(access)) return false;
  if (!access.team) return seatLimit(access) > 1;
  return isTeamAdmin(access.team.role) && access.team.members <= 1 && (access.team.seats === null || access.team.seats > 1);
};
