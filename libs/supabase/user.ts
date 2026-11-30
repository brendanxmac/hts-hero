import { createSupabaseClient } from "./client";

export enum UserRole {
  IMPORTER = "importer",
  USER = "user",
  ADMIN = "admin",
  SUPER_ADMIN = "superAdmin",
}

export enum ClassificationType {
  STANDARD = "standard",
  PREMIUM = "premium",
}

export interface UserProfile {
  id: string;
  name?: string;
  email: string;
  image?: string;
  team_id?: string;
  role: UserRole;
  stripe_customer_id?: string;
  company_logo?: string;
  company_disclaimer?: string;
  company_address?: string;
  tariff_impact_trial_started_at?: string;
  classification_type?: ClassificationType;
  created_at: string;
  updated_at: string;
}

// Classify reads these profiles to tell who's on a team (unlimited classifications, shared
// history, team admins). A team made from Duty Guard (teams.classify_team false) isn't a Classify
// team, so for Classify, its people are on no team: making or joining one gives nobody Classify.
// Classify teams, and teams from before Duty Guard's, read as always. Duty Guard reads membership
// with the service role, not through these.
type Client = ReturnType<typeof createSupabaseClient>;

export const forClassify = async <T extends Pick<UserProfile, "team_id" | "role">>(supabase: Client, profiles: T[]): Promise<T[]> => {
  const teamIds = Array.from(new Set(profiles.map((p) => p.team_id).filter((id): id is string => !!id)));
  if (!teamIds.length) return profiles;
  const { data, error } = await supabase.from("teams").select("id, classify_team").in("id", teamIds);
  // Before the teams migration there's no column, and no Duty Guard teams: as before
  if (error) return profiles;
  const dutyGuardOnly = new Set((data ?? []).filter((t: { classify_team: boolean | null }) => t.classify_team === false).map((t: { id: string }) => t.id));
  if (!dutyGuardOnly.size) return profiles;
  return profiles.map((p) =>
    p.team_id && dutyGuardOnly.has(p.team_id)
      ? { ...p, team_id: undefined, role: p.role === UserRole.ADMIN ? UserRole.USER : p.role }
      : p
  );
};

const oneForClassify = async <T extends Pick<UserProfile, "team_id" | "role">>(supabase: Client, profile: T | null): Promise<T | null> =>
  profile ? (await forClassify(supabase, [profile]))[0] : null;

export const fetchUsersByTeam = async (
  teamId: string,
): Promise<UserProfile[]> => {
  const supabase = createSupabaseClient();
  const { data, error } = await supabase
    .from("users")
    .select("*")
    .eq("team_id", teamId)
    .order("created_at", { ascending: false });

  if (error) {
    console.error("Failed to fetch users by team:", error);
    throw new Error("Failed to fetch users by team");
  }

  // A Duty Guard team has no members as far as Classify knows
  return (await forClassify(supabase, data as UserProfile[])).filter((u) => u.team_id === teamId);
};

export const fetchUsers = async (userIds: string[]): Promise<UserProfile[]> => {
  const supabase = createSupabaseClient();
  const { data, error } = await supabase
    .from("users")
    .select("*")
    .in("id", userIds);

  if (error) {
    console.error("Failed to fetch users:", error);
    throw new Error("Failed to fetch users");
  }

  return forClassify(supabase, data as UserProfile[]);
};

export const fetchUserByStripeCustomerId = async (stripeCustomerId: string) => {
  const supabase = createSupabaseClient();

  const { data, error } = await supabase
    .from("users")
    .select("*")
    .eq("stripe_customer_id", stripeCustomerId)
    .single<UserProfile>();

  if (error) {
    console.error("Failed to fetch user profile:", error);
    return null;
  }

  return oneForClassify(supabase, data);
};

export const fetchUser = async (userId: string) => {
  const supabase = createSupabaseClient();

  const { data, error } = await supabase
    .from("users")
    .select("*")
    .eq("id", userId)
    .single<UserProfile>();

  if (error) {
    console.error("Failed to fetch user profile:", error);
    return null;
  }

  return oneForClassify(supabase, data);
};

export const fetchUserByEmail = async (
  email: string,
): Promise<UserProfile | null> => {
  const supabase = createSupabaseClient();

  const { data: userProfile, error } = await supabase
    .from("users")
    .select("*")
    .eq("email", email)
    .single();

  if (error) {
    console.error("Failed to fetch user profile by email:", error);
    // TODO: throw error?
    return null;
  }

  return oneForClassify(supabase, userProfile as UserProfile);
};

export const updateUserProfile = async (
  userId: string,
  userProfile: Partial<UserProfile>,
) => {
  const supabase = createSupabaseClient();

  const { data: updatedUserProfile, error } = await supabase
    .from("users")
    .update(userProfile)
    .eq("id", userId)
    .select()
    .single<UserProfile>();

  if (error) {
    console.error("Failed to update user profile:", error);
    // TODO: throw error?
    return null;
  }

  return updatedUserProfile;
};
