import { EmailLayout } from "../../kit/Layout"
import { Cta, Eyebrow, FeatureList, P, ReplyNote, Signature, Subtitle, Title, TRACKER_FEATURES } from "../../kit/parts"
import { siteLink } from "../../kit/brand"
import type { MarketingEmailProps } from "../../kit/marketing"
import { MARKETING_PREVIEW_FOOTER } from "../../kit/marketing"
import { SALE } from "../../../libs/black-friday"

// Black Friday 2026, part 3: the last call, sent Wed Dec 2, the day before the sale ends
// (Thu Dec 3, 11:59pm ET). Same shape as part 2 (BlackFridayReminderEmail.tsx) and sent the same
// way: the Content Studio's Marketing Emails tab with "Account emails on". "Ends tomorrow" is only
// right when it goes out on Dec 2; on Dec 3 change COPY to "ends tonight".

export const subject = `Ends tomorrow: ${SALE.percentOff}% off Duty Guard`
export const preview = `Last chance. Our Black Friday sale ends tomorrow at 11:59pm ET: ${SALE.percentOff}% off your first year of any annual plan.`

const COPY = {
  eyebrow: `${SALE.name} · Ends Tomorrow`,
  title: `Last Chance: ${SALE.percentOff}% Off Ends Tomorrow`,
  intro:
    "This is our last reminder. Our Black Friday sale ends tomorrow, Thursday, December 3 at 11:59pm ET. After that, annual plans go back to their regular price.",
  featuresTitle: "Our Best Deal for US Importers & Customs Brokers:",
  offer: `Every annual plan is ${SALE.percentOff}% off for the first year.`,
  button: `Get ${SALE.percentOff}% Off Before It Ends →`,
  fine: `Billed yearly: ${SALE.percentOff}% off your first year, then the regular annual price. 30-day money-back guarantee. Cancel anytime.`,
}

const CAMPAIGN = "black-friday-2026-last-chance"

export default function BlackFridayLastChanceEmail({ footer, preview: previewLine = preview }: MarketingEmailProps) {
  return (
    <EmailLayout preview={previewLine} footer={footer}>
      <Eyebrow tone="heads-up">{COPY.eyebrow}</Eyebrow>
      <Title>{COPY.title}</Title>
      <P>{COPY.intro}</P>
      <Subtitle>{COPY.featuresTitle}</Subtitle>
      <FeatureList items={TRACKER_FEATURES} />
      <P>
        <strong>{COPY.offer}</strong>
      </P>
      <Cta href={siteLink("/black-friday", CAMPAIGN)} variant="money">
        {COPY.button}
      </Cta>
      <P muted small>
        {COPY.fine}
      </P>
      <ReplyNote />
      <Signature />
    </EmailLayout>
  )
}

BlackFridayLastChanceEmail.PreviewProps = { footer: MARKETING_PREVIEW_FOOTER, preview } satisfies MarketingEmailProps
