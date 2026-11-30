import { ReactElement } from "react"
import { render } from "@react-email/render"
import DutyGuardLaunchEmail, { dutyGuardLaunchSubject, type DutyGuardLaunchEmailProps } from "./marketing/duty-guard/DutyGuardLaunchEmail"
import WelcomeEmail, { welcomeSubject, type WelcomeEmailProps } from "./account/WelcomeEmail"
import TeamInviteEmail, { teamInviteSubject, type TeamInviteEmailProps } from "./account/TeamInviteEmail"
import PurchaseConfirmationEmail, { purchaseConfirmationSubject, type PurchaseConfirmationEmailProps } from "./account/PurchaseConfirmationEmail"
import PlaybookEmail, { playbookSubject, type PlaybookEmailProps } from "./leads/PlaybookEmail"
import AuditRequestReceivedEmail, { auditRequestReceivedSubject, type AuditRequestReceivedEmailProps } from "./leads/AuditRequestReceivedEmail"
import InternalNoticeEmail, { internalNoticeSubject, type InternalNoticeEmailProps } from "./internal/InternalNoticeEmail"
import AdminDigestEmail, { adminDigestSubject, type AdminDigestEmailProps } from "./internal/AdminDigestEmail"
import NewsConfirmEmail, { newsConfirmSubject, type NewsConfirmEmailProps } from "./tariff-updates/NewsConfirmEmail"
import DigestAlertsEmail, { digestAlertsSubject, type DigestAlertsEmailProps } from "./tariff-updates/DigestAlertsEmail"
import NewsWelcomeEmail, { newsWelcomeSubject, type NewsWelcomeEmailProps } from "./tariff-updates/NewsWelcomeEmail"
import NewsManageLinkEmail, { newsManageLinkSubject, type NewsManageLinkEmailProps } from "./tariff-updates/NewsManageLinkEmail"
import OnboardingEmail, { onboardingSubject, type OnboardingEmailProps } from "./onboarding/OnboardingEmail"
import TrackerFindingsEmail, { trackerFindingsSubject, type TrackerFindingsEmailProps } from "./onboarding/TrackerFindingsEmail"
import TrackerIntroEmail, { trackerIntroSubject, type TrackerIntroEmailProps } from "./onboarding/TrackerIntroEmail"
import ProductTourEmail, { productTourSubject, type ProductTourEmailProps } from "./onboarding/ProductTourEmail"
import TrialEmail, { trialSubject, type TrialEmailProps } from "./onboarding/TrialEmail"
import TrialEducationEmail, { trialEducationSubject, type TrialEducationEmailProps } from "./onboarding/TrialEducationEmail"
import AuditsUpsellEmail, { auditsUpsellSubject, type AuditsUpsellEmailProps } from "./onboarding/AuditsUpsellEmail"
import ClassifyOnboardingEmail, { classifyOnboardingSubject, type ClassifyOnboardingEmailProps } from "./onboarding/ClassifyOnboardingEmail"
import WatchingEmail, { watchingSubject, type WatchingEmailProps } from "./onboarding/WatchingEmail"
import ImpactAlertEmail, { impactAlertSubject, type ImpactAlertEmailProps } from "./tariff-updates/ImpactAlertEmail"
import TariffDigestEmail, { DIGEST_NEWS_PATH, tariffDigestSubject, type TariffDigestEmailProps } from "./tariff-updates/TariffDigestEmail"
import TariffNewsEmail, { tariffNewsSubject, type TariffNewsEmailProps } from "./tariff-updates/TariffNewsEmail"
import { updateUrl } from "./kit/parts"
import { MARKETING_PREFIX, type MarketingEmailProps } from "./kit/marketing"
import { MARKETING_EMAILS } from "./marketing/manifest.generated"
import { SITE } from "./kit/brand"
import { AUTHORITIES } from "../libs/tariff-updates/types"
import { chatDate, rateChange, type ChatMessage } from "./chat"

export { slackPayload, teamsPayload, type ChatMessage } from "./chat"

// Every template the outbox can send, by name. Messages store a template name and its props, not
// HTML, so they're rendered when reviewed and again when sent (a template fix applies to messages
// still waiting). Each template also says how it reads in Slack and Teams (emails/chat.ts).

interface Template<P> {
  subject: (props: P) => string
  email: (props: P) => ReactElement
  // Templates that only ever go by email (receipts, confirmations) have none
  chat?: (props: P) => ChatMessage
}

const template = <P,>(t: Template<P>) => t

export const TEMPLATES = {
  tariff_news: template<TariffNewsEmailProps>({
    subject: tariffNewsSubject,
    email: (p) => <TariffNewsEmail {...p} />,
    chat: (p) => ({
      title: p.step ? `${p.step}: ${p.update.title}` : p.update.title,
      tone: p.update.tone,
      eyebrow: `US tariff news · ${p.update.authorityLabel}`,
      summary: [p.note ? `*${p.note}*` : null, p.update.summary].filter(Boolean).join("\n\n"),
      facts: [
        { label: "Stage", value: p.update.stageLabel },
        ...(p.update.effectiveOn ? [{ label: "Effective", value: chatDate(p.update.effectiveOn) }] : []),
        ...(p.update.countriesLabel ? [{ label: "Countries", value: p.update.countriesLabel }] : []),
      ],
      actions: [{ label: "Read the update", url: updateUrl(p.update.slug, "tariff-news-chat") }],
    }),
  }),
  tariff_digest: template<TariffDigestEmailProps>({
    subject: tariffDigestSubject,
    email: (p) => <TariffDigestEmail {...p} />,
    chat: (p) => ({
      title: `${p.updates.length} US tariff ${p.updates.length === 1 ? "update" : "updates"} this week`,
      tone: "brand",
      eyebrow: `Weekly tariff digest · ${p.period}`,
      summary: p.note ? `*${p.note}*` : undefined,
      rows: p.updates.slice(0, 8).map((u) => ({
        label: u.title,
        url: updateUrl(u.slug, "tariff-digest-chat"),
        detail: [u.authorityLabel, u.stageLabel, u.effectiveOn ? `effective ${chatDate(u.effectiveOn)}` : null, u.countriesLabel].filter(Boolean).join(" · "),
      })),
      notes: p.updates.length > 8 ? [`…and ${p.updates.length - 8} more this week`] : undefined,
      actions: [
        p.signedIn
          ? { label: "See all your tariff news", url: `${SITE}${DIGEST_NEWS_PATH}&utm_source=chat&utm_medium=chat&utm_campaign=tariff-digest` }
          : { label: "See every tariff update", url: `${SITE}/tariff-updates?utm_source=chat&utm_medium=chat&utm_campaign=tariff-digest` },
      ],
    }),
  }),
  impact_alert: template<ImpactAlertEmailProps>({
    subject: impactAlertSubject,
    email: (p) => <ImpactAlertEmail {...p} />,
    chat: (p) => {
      const adcvd = p.update.authorityLabel === AUTHORITIES.ad_cvd
      const onlyRemoved = !p.imports.length && !p.beyond && p.removed.length > 0
      const shown = p.imports.slice(0, 6)
      return {
        title: impactAlertSubject(p),
        tone: onlyRemoved ? "down" : adcvd ? "heads-up" : "up",
        eyebrow: ["Tariff alert", p.update.authorityLabel, p.update.countriesLabel].filter(Boolean).join(" · "),
        summary: `*${p.update.title}*\n${[p.update.stageLabel, p.update.effectiveOn ? `Effective ${chatDate(p.update.effectiveOn)}` : null].filter(Boolean).join(" · ")}`,
        rows: [
          ...shown.map((i) => {
            const change = rateChange(i.beforePct, i.afterPct)
            return {
              label: `${i.code} · ${i.country}`,
              detail: [i.description, i.lists?.length ? `In ${i.lists.join(", ")}` : ""].filter(Boolean).join(" · ") || undefined,
              value: i.level === "likely" || !change ? (adcvd ? "May be covered" : "May apply") : change.value,
              tone: i.level === "likely" || !change ? ("heads-up" as const) : change.tone,
            }
          }),
          ...p.removed.slice(0, 6 - shown.length).map((r) => ({ label: `${r.code} · ${r.country}`, detail: r.description || undefined, value: "No longer affected", tone: "down" as const })),
        ],
        notes: [
          ...(p.imports.length > 6 ? [`…and ${p.imports.length - 6} more of your imports`] : []),
          ...(p.beyond ? [`It may also affect ${p.beyond} more of your imports outside your alerts.`] : []),
        ],
        actions: [
          { label: "See the impact on my imports", url: `${SITE}/duty-guard?tab=impact&update=${encodeURIComponent(p.update.slug)}&utm_source=chat&utm_medium=chat&utm_campaign=impact-alert` },
          { label: "Read the update", url: updateUrl(p.update.slug, "impact-alert-chat") },
        ],
      }
    },
  }),
  duty_guard_launch: template<DutyGuardLaunchEmailProps>({ subject: dutyGuardLaunchSubject, email: (p) => <DutyGuardLaunchEmail {...p} /> }),
  welcome: template<WelcomeEmailProps>({ subject: welcomeSubject, email: (p) => <WelcomeEmail {...p} /> }),
  team_invite: template<TeamInviteEmailProps>({ subject: teamInviteSubject, email: (p) => <TeamInviteEmail {...p} /> }),
  watching: template<WatchingEmailProps>({ subject: watchingSubject, email: (p) => <WatchingEmail {...p} /> }),
  purchase_confirmation: template<PurchaseConfirmationEmailProps>({ subject: purchaseConfirmationSubject, email: (p) => <PurchaseConfirmationEmail {...p} /> }),
  playbook: template<PlaybookEmailProps>({ subject: playbookSubject, email: (p) => <PlaybookEmail {...p} /> }),
  audit_request_received: template<AuditRequestReceivedEmailProps>({ subject: auditRequestReceivedSubject, email: (p) => <AuditRequestReceivedEmail {...p} /> }),
  news_confirm: template<NewsConfirmEmailProps>({ subject: newsConfirmSubject, email: (p) => <NewsConfirmEmail {...p} /> }),
  digest_alerts: template<DigestAlertsEmailProps>({ subject: digestAlertsSubject, email: (p) => <DigestAlertsEmail {...p} /> }),
  news_welcome: template<NewsWelcomeEmailProps>({ subject: newsWelcomeSubject, email: (p) => <NewsWelcomeEmail {...p} /> }),
  // Retired 2026-11-04 (an address already subscribed gets news_welcome): keeps past messages opening
  news_manage_link: template<NewsManageLinkEmailProps>({ subject: newsManageLinkSubject, email: (p) => <NewsManageLinkEmail {...p} /> }),
  onboarding: template<OnboardingEmailProps>({ subject: onboardingSubject, email: (p) => <OnboardingEmail {...p} /> }),
  // Retired: keeps its past messages opening in the outbox
  founder_note: template<OnboardingEmailProps>({ subject: (p) => onboardingSubject({ ...p, step: 2 }), email: (p) => <OnboardingEmail {...p} step={2} /> }),
  tracker_findings: template<TrackerFindingsEmailProps>({ subject: trackerFindingsSubject, email: (p) => <TrackerFindingsEmail {...p} /> }),
  tracker_intro: template<TrackerIntroEmailProps>({ subject: trackerIntroSubject, email: (p) => <TrackerIntroEmail {...p} /> }),
  product_tour: template<ProductTourEmailProps>({ subject: productTourSubject, email: (p) => <ProductTourEmail {...p} /> }),
  trial: template<TrialEmailProps>({ subject: trialSubject, email: (p) => <TrialEmail {...p} /> }),
  trial_education: template<TrialEducationEmailProps>({ subject: trialEducationSubject, email: (p) => <TrialEducationEmail {...p} /> }),
  audits_upsell: template<AuditsUpsellEmailProps>({ subject: auditsUpsellSubject, email: (p) => <AuditsUpsellEmail {...p} /> }),
  classify_onboarding: template<ClassifyOnboardingEmailProps>({ subject: classifyOnboardingSubject, email: (p) => <ClassifyOnboardingEmail {...p} /> }),
  internal_notice: template<InternalNoticeEmailProps>({ subject: internalNoticeSubject, email: (p) => <InternalNoticeEmail {...p} /> }),
  admin_digest: template<AdminDigestEmailProps>({ subject: adminDigestSubject, email: (p) => <AdminDigestEmail {...p} /> }),
}

export type TemplateName = keyof typeof TEMPLATES

export const isTemplate = (name: string): name is TemplateName => name in TEMPLATES

// A marketing email (emails/marketing/, "marketing:<campaign>/<File>") as a template: the subject
// comes from the message (typed in the Content Studio), else the file's own
const marketingTemplate = (name: string): Template<Record<string, unknown>> | null => {
  if (!name.startsWith(MARKETING_PREFIX)) return null
  const mod = MARKETING_EMAILS[name.slice(MARKETING_PREFIX.length)]
  if (!mod) return null
  const Email = mod.default
  return {
    subject: (p) => (typeof p.subject === "string" && p.subject.trim()) || mod.subject || "A note from HTS Hero",
    email: (p) => <Email {...(p as unknown as MarketingEmailProps)} preview={(typeof p.preview === "string" && p.preview) || mod.preview || ""} />,
  }
}

const templateFor = (name: string) => {
  const t = isTemplate(name) ? (TEMPLATES[name] as unknown as Template<Record<string, unknown>>) : marketingTemplate(name)
  if (!t) throw new Error(`No email template named ${name}`)
  return t
}

// The batch's note and subject are added at render time, so editing them in the outbox changes
// every message
const withNote = (props: Record<string, unknown>, note: string | null | undefined) => (note ? { ...props, note } : props)

export const renderEmail = async (name: string, props: Record<string, unknown>, note?: string | null, subject?: string | null) => {
  const t = templateFor(name)
  const p = withNote(props, note)
  const element = t.email(p)
  const [html, text] = await Promise.all([render(element), render(element, { plainText: true })])
  return { subject: subject?.trim() || t.subject(p), html, text }
}

export const subjectOf = (name: string, props: Record<string, unknown>) => templateFor(name).subject(props)

export const renderChat = (name: string, props: Record<string, unknown>, note?: string | null): ChatMessage => {
  const chat = templateFor(name).chat
  if (!chat) throw new Error(`${name} only goes by email`)
  return chat(withNote(props, note))
}
