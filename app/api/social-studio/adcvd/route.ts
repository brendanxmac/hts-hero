import { NextResponse } from "next/server"
import { errorResponse } from "@/libs/hts-revision-diff/route-helpers"
import { requireSocialStudio } from "@/libs/social-studio/access"
import { recentAdcvd } from "@/libs/social-studio/adcvd"

export const dynamic = "force-dynamic"
// Next caches supabase-js fetches in route handlers; AD/CVD data must be fresh
export const fetchCache = "force-no-store"

// The last 90 days of AD/CVD updates, for the studio's AD/CVD tab
export async function GET() {
  const { db, denied } = await requireSocialStudio()
  if (denied) return denied
  try {
    return NextResponse.json({ updates: await recentAdcvd(db, 90) })
  } catch (e) {
    return errorResponse(e)
  }
}
