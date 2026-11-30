import AdminTeams from "@/components/admin/teams/AdminTeams"
import { guardAdmin } from "@/libs/admin/access"

export const dynamic = "force-dynamic"
export const metadata = {
  title: "Teams | HTS Hero Admin",
  robots: { index: false, follow: false },
}

// Every Duty Guard team, and trial extensions for teams and people (libs/admin/teams.ts)
export default async function AdminTeamsPage() {
  await guardAdmin()
  return <AdminTeams />
}
