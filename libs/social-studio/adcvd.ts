import type { SupabaseClient } from "@supabase/supabase-js"
import { todayIso } from "../../components/duty-calculator/lib/format"
import type { Theme, Tone } from "../../social/brand"
import type { AdCvdProps, AdCvdRate, Post, SourceLink } from "../../social/types"
import { ACCESS_URL, CBP_MESSAGES_URL, EVENTS, frDocUrl, ratesSet, type CaseRow, type EventRow, type EventType, type Rates } from "../adcvd/types"
import { importsUnder, isKnownCountry, postCountry } from "./data"
import { censusCodeLink, dedupe, htsLink } from "./sources"

// AD/CVD posts for the studio's AD/CVD tab, from what the AD/CVD processing already stored: the
// /tariff-updates entries with authority "ad_cvd" (one per proceeding), their notices
// (adcvd_events) and their cases (adcvd_cases). No Claude call: every word and number is the
// data's, so a post is made in a second and costs nothing. Rates are the ones Commerce set
// (dumping margins, subsidy rates), in %, never a duty amount.

type Db = SupabaseClient

export interface AdcvdRow {
  slug: string
  title: string
  last_activity_at: string
  countries: string[]
  event: EventType | null
  event_label: string
  top_rate: string | null
  cases: number
}

interface Update {
  id: string
  slug: string
  title: string
  summary: string
  countries: string[]
  hts_codes: string[]
  products: string | null
  last_activity_at: string
}

const UPDATE_COLUMNS = "id, slug, title, summary, countries, hts_codes, products, last_activity_at"

// Where an event puts a case on the track (petition, investigation, preliminary, final, order)
const STEP: Partial<Record<EventType, number>> = {
  itc_institution: 0,
  initiation: 1,
  prelim: 2,
  itc_prelim: 2,
  final: 3,
  itc_final: 3,
  order: 4,
  continuation: 4,
  suspension: 4,
  circumvention: 4,
  scope_ruling: 4,
  revocation: 4,
  termination: 1,
}

const TONE: Partial<Record<EventType, Tone>> = {
  itc_institution: "heads-up",
  scope_ruling: "heads-up",
  termination: "down",
  revocation: "down",
}

const pct = (n: number) => `${Number(n.toFixed(2))}%`

// "11.6–142.11%", "88.96%", "up to 12%"
const rateText = (r: Rates) =>
  r.low !== null && r.high !== null ? (r.low === r.high ? pct(r.low) : `${Number(r.low.toFixed(2))}–${pct(r.high)}`) : r.high !== null ? `up to ${pct(r.high)}` : r.all_others !== null ? pct(r.all_others) : ""

const topOf = (r: Rates) => Math.max(r.high ?? 0, r.all_others ?? 0, r.low ?? 0)

// "Certain Oil Country Tubular Goods" → "oil country tubular goods"; keeps acronyms and units
const productText = (product: string) =>
  product
    .replace(/^certain\s+/i, "")
    .split(" ")
    .map((w) => (/^[A-Z][a-z]/.test(w) && !/^[A-Z][a-z]*[A-Z]/.test(w) ? w.toLowerCase() : w))
    .join(" ")

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)

// A short poster headline for where the case stands (the update's title stays in the dek's place
// on the update page; it's long, written for a feed)
const headlineFor = (event: EventType | null, product: string, law: string, top: string | null) => capital(headlineText(event, product, law, top))

const headlineText = (event: EventType | null, product: string, law: string, top: string | null) => {
  const what = productText(product)
  switch (event) {
    case "itc_institution":
      return `New ${law} petition: ${what}`
    case "initiation":
      return `${law} investigation opens on ${what}`
    case "prelim":
      return top ? `Preliminary ${law} rates up to ${top} on ${what}` : `Preliminary ${law} determination on ${what}`
    case "final":
      return top ? `Final ${law} rates up to ${top} on ${what}` : `Final ${law} determination on ${what}`
    case "itc_prelim":
      return `ITC preliminary vote in ${law} case on ${what}`
    case "itc_final":
      return `ITC final vote in ${law} case on ${what}`
    case "order":
      return `New ${law} order on ${what}`
    case "continuation":
      return `${law} order on ${what} extended five more years`
    case "revocation":
      return `${law} order on ${what} revoked`
    case "termination":
      return `${law} investigation on ${what} ends`
    case "suspension":
      return `Suspension agreement in ${law} case on ${what}`
    case "circumvention":
      return `Circumvention inquiry: ${law} order on ${what}`
    case "scope_ruling":
      return `Scope ruling: ${law} order on ${what}`
    default:
      return `${law} update: ${what}`
  }
}

// A pill over the headline: the news in two words
const KICKER: Partial<Record<EventType, string>> = {
  itc_institution: "New petition",
  initiation: "New case",
  prelim: "New rates",
  final: "Final rates",
  itc_prelim: "ITC vote",
  itc_final: "ITC vote",
  order: "New order",
  continuation: "Extended",
  revocation: "Revoked",
  termination: "Case closed",
  suspension: "Suspended",
  circumvention: "Circumvention",
  scope_ruling: "Scope ruling",
}

// The alert layout's question to the people this touches: "Importing plywood from China?"
const hookFor = (product: string, countries: string[]) => {
  const names = countries.map((c) => postCountry(c).name)
  const from = names.length === 0 || names.length > 3 ? "" : ` from ${names.length === 1 ? names[0] : `${names.slice(0, -1).join(", ")} or ${names[names.length - 1]}`}`
  return `Importing ${productText(product)}${from}?`
}

// The summary's first sentence, or as many words as fit
const shortDek = (summary: string) => {
  // "U.S." would end the first sentence early
  const text = summary.replace(/\s+/g, " ").replace(/\bU\.S\./g, "US").replace(/\b(Nos?|Inc|Co|Corp|Ltd)\./g, "$1").trim()
  const first = text.match(/^.+?[.!?](?=\s|$)/)?.[0] ?? text
  return first.length <= 200 ? first : `${first.slice(0, 199).replace(/\s+\S*$/, "")}…`
}

const loadDetail = async (db: Db, updateId: string) => {
  const { data: rows } = await db.from("adcvd_events").select("*").eq("update_id", updateId).order("published_on", { ascending: false })
  const events = (rows ?? []) as EventRow[]
  const numbers = Array.from(new Set(events.map((e) => e.case_number).filter((n): n is string => !!n)))
  const { data: caseRows } = numbers.length ? await db.from("adcvd_cases").select("*").in("case_number", numbers) : { data: [] as CaseRow[] }
  return { events, cases: (caseRows ?? []) as CaseRow[] }
}

// Each case's latest rates from this proceeding's newest notice that set them. When no notice in
// it set any (a five-year review, an order notice), the cases' own latest rates. A proceeding can
// share a product with an older order; its cases' rates aren't this proceeding's, so they're left
// out whenever the proceeding set rates of its own.
const caseRates = (events: EventRow[], cases: CaseRow[]) => {
  const own = cases
    .map((c) => ({ c, r: events.find((e) => e.case_number === c.case_number && ratesSet(e.rates))?.rates ?? null }))
    .filter((x): x is { c: CaseRow; r: Rates } => !!x.r)
  const rated = own.length ? own : cases.filter((c) => ratesSet(c.rates)).map((c) => ({ c, r: c.rates! }))
  return rated.sort((a, b) => topOf(b.r) - topOf(a.r))
}

// The event an update's title names, for updates whose notices aren't linked (and to break ties)
const TITLE_EVENTS: [RegExp, EventType][] = [
  [/^Petition filed/i, "itc_institution"],
  [/^Commerce opens/i, "initiation"],
  [/^ITC preliminary vote/i, "itc_prelim"],
  [/^ITC final vote/i, "itc_final"],
  [/^Commerce sets preliminary/i, "prelim"],
  [/^Commerce makes final/i, "final"],
  [/continued for five more years$/i, "continuation"],
  [/revoked$/i, "revocation"],
  [/investigation on .* ends$/i, "termination"],
  [/^Suspension agreement/i, "suspension"],
  [/^Circumvention inquiry/i, "circumvention"],
  [/^Scope ruling/i, "scope_ruling"],
  [/order on /i, "order"],
]
const titleEvent = (title: string) => TITLE_EVENTS.find(([re]) => re.test(title))?.[1] ?? null

// Where the update stands: the event its title names when a notice on the latest date has it,
// else the most advanced event on that date, else the title's
const leadEvent = (title: string, events: Pick<EventRow, "event" | "published_on">[]): EventType | null => {
  const named = titleEvent(title)
  const latest = events.filter((e) => e.published_on === events[0]?.published_on)
  if (!latest.length) return named
  if (named && latest.some((e) => e.event === named)) return named
  return latest.reduce((best, e) => ((STEP[e.event] ?? -1) > (STEP[best.event] ?? -1) ? e : best)).event
}

const lawsOf = (cases: CaseRow[], events: EventRow[], title: string) => {
  const kinds = new Set<string>([...cases.map((c) => c.kind), ...events.flatMap((e) => e.itc_numbers.map((n) => (n.startsWith("701") ? "CVD" : "AD")))])
  // No cases or ITC numbers: the title's own words
  if (!kinds.size) {
    if (/antidumping/i.test(title)) kinds.add("AD")
    if (/countervailing/i.test(title)) kinds.add("CVD")
  }
  if (kinds.has("AD") && kinds.has("CVD")) return { long: "Antidumping + countervailing", short: "AD/CVD" }
  if (kinds.has("CVD")) return { long: "Countervailing duty", short: "countervailing duty" }
  return { long: "Antidumping", short: "antidumping" }
}

// The AD/CVD updates of the past `days`, newest first, with what the list shows
export const recentAdcvd = async (db: Db, days: number): Promise<AdcvdRow[]> => {
  const since = new Date(Date.now() - days * 86400e3).toISOString()
  const { data, error } = await db
    .from("tariff_updates")
    .select(UPDATE_COLUMNS)
    .eq("status", "published")
    .eq("authority", "ad_cvd")
    .gte("last_activity_at", since)
    .order("last_activity_at", { ascending: false })
    .limit(200)
  if (error) throw new Error(`Loading AD/CVD updates: ${error.message}`)
  const updates = (data ?? []) as Update[]
  if (!updates.length) return []
  const { data: eventRows } = await db
    .from("adcvd_events")
    .select("update_id, case_number, event, published_on, rates")
    .in(
      "update_id",
      updates.map((u) => u.id)
    )
    .order("published_on", { ascending: false })
  const byUpdate = new Map<string, Pick<EventRow, "update_id" | "case_number" | "event" | "published_on" | "rates">[]>()
  for (const e of (eventRows ?? []) as Pick<EventRow, "update_id" | "case_number" | "event" | "published_on" | "rates">[]) {
    byUpdate.set(e.update_id!, [...(byUpdate.get(e.update_id!) ?? []), e])
  }
  return updates.map((u) => {
    const events = byUpdate.get(u.id) ?? []
    const event = leadEvent(u.title, events)
    const rated = events.filter((e) => ratesSet(e.rates)).map((e) => topOf(e.rates!))
    return {
      slug: u.slug,
      title: u.title,
      last_activity_at: u.last_activity_at,
      countries: u.countries,
      event,
      event_label: event ? EVENTS[event] : "AD/CVD update",
      top_rate: rated.length ? pct(Math.max(...rated)) : null,
      cases: new Set(events.map((e) => e.case_number).filter(Boolean)).size,
    }
  })
}

const sourcesFor = (u: Update, events: EventRow[], cases: CaseRow[], countries: string[], imports: { value: number; year: number } | null): SourceLink[] => {
  const docs = Array.from(new Map(events.filter((e) => e.agency !== "cbp").map((e) => [e.document_number, e])).values())
  const codes = u.hts_codes.map((c) => c.replace(/\D/g, "")).filter((c) => c.length >= 4)
  return dedupe([
    ...docs.map((e) => ({
      claim: `${EVENTS[e.event]}${e.rates && ratesSet(e.rates) ? `: rates ${rateText(e.rates)}` : ""} (${e.published_on})`,
      label: `Federal Register · ${e.title}`,
      url: e.url || frDocUrl(e.document_number),
      official: true,
    })),
    ...cases
      .filter((c) => c.scope_doc)
      .slice(0, 3)
      .map((c) => ({ claim: `The scope of ${c.case_number}: the goods it covers and its HTS codes`, label: `Federal Register · scope of ${c.case_number}`, url: frDocUrl(c.scope_doc!), official: true })),
    cases.length ? { claim: `Each case's status and rates: ${cases.map((c) => c.case_number).slice(0, 6).join(", ")}`, label: "Commerce (ITA) AD/CVD case search", url: ACCESS_URL, official: true } : null,
    cases.length ? { claim: "What CBP collects at entry", label: "CBP AD/CVD messages", url: CBP_MESSAGES_URL, official: true } : null,
    { claim: "Every notice for this proceeding, and its HTS codes", label: "HTS Hero tariff updates · this action", url: `/tariff-updates/${u.slug}`, official: false },
    ...u.hts_codes.slice(0, 4).map((c) => htsLink(`HTS ${c}, in the scope`, c)),
    ...(imports
      ? codes
          .slice(0, 4)
          .map((c) => censusCodeLink(`At stake: US imports in ${imports.year} under ${c} from ${countries.join(", ")} (add up the scope's codes)`, c, imports.year))
      : []),
  ])
}

// One post for one AD/CVD update
export const adcvdPost = async (db: Db, slug: string, theme: Theme): Promise<Post<"AdCvd">> => {
  const { data, error } = await db.from("tariff_updates").select(UPDATE_COLUMNS).eq("slug", slug).eq("authority", "ad_cvd").single()
  if (error || !data) throw new Error(`No AD/CVD update ${slug}`)
  const u = data as Update
  const { events, cases } = await loadDetail(db, u.id)
  const lead = events[0] ?? null
  const event = leadEvent(u.title, events)
  // An ITC vote in a five-year review is about an order already in place, not a new investigation
  const sunsetVote = (event === "itc_final" || event === "itc_prelim") && /five-year review|sunset review/i.test(u.summary)
  const laws = lawsOf(cases, events, u.title)
  const rated = caseRates(events, cases)
  const rates: AdCvdRate[] = rated
    .filter(({ c }) => c.country && isKnownCountry(c.country))
    .map(({ c, r }) => ({ country: postCountry(c.country!), law: c.kind, rate: rateText(r), allOthers: r.all_others !== null && r.all_others > 0 ? pct(r.all_others) : undefined }))
  const top = rated.length ? pct(topOf(rated[0].r)) : null
  const countries = u.countries.filter((c) => c !== "ALL" && isKnownCountry(c))
  const imports = countries.length ? importsUnder(u.hts_codes, countries) : null
  const product = u.products ?? cases.find((c) => c.product)?.product ?? lead?.product ?? u.title
  const props: AdCvdProps = {
    theme,
    asOf: todayIso(),
    source: "Federal Register · Commerce (ITA) · USITC",
    headline: sunsetVote ? capital(`ITC five-year review vote on ${laws.short} order on ${productText(product)}`) : headlineFor(event, product, laws.short, top),
    dek: u.summary ? shortDek(u.summary) : undefined,
    eventLabel: sunsetVote ? "ITC five-year review vote" : event ? EVENTS[event] : "AD/CVD update",
    laws: laws.long,
    tone: (event ? TONE[event] : undefined) ?? "up",
    step: sunsetVote ? 4 : ((event ? STEP[event] : undefined) ?? 4),
    ended: event === "termination" || event === "revocation" || undefined,
    product: capital(productText(product)),
    countries: countries.map(postCountry),
    rates,
    topRate: top ?? undefined,
    imports: imports && imports.value > 0 ? imports : undefined,
    htsCount: u.hts_codes.length || undefined,
    kicker: sunsetVote ? "ITC vote" : (event ? KICKER[event] : undefined) ?? "",
    hook: hookFor(product, countries),
    caseNumbers: Array.from(new Set(events.map((e) => e.case_number).filter((n): n is string => !!n))).sort(),
    slug: u.slug,
  }
  return {
    key: `adcvd-${u.slug}-${lead?.published_on ?? u.last_activity_at.slice(0, 10)}`,
    template: "AdCvd",
    title: u.title,
    props,
    sources: sourcesFor(u, events, cases, countries, props.imports ?? null),
  }
}
