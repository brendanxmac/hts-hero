import { Column, Row, Section, Text } from "@react-email/components"
import { EmailLayout } from "../../kit/Layout"
import { Cta, Eyebrow, FeatureList, P, ReplyNote, Signature, Subtitle, Title, TRACKER_FEATURES } from "../../kit/parts"
import { C, FONT_DISPLAY, FONT_SANS, siteLink } from "../../kit/brand"
import type { MarketingEmailProps } from "../../kit/marketing"
import { MARKETING_PREVIEW_FOOTER } from "../../kit/marketing"
import { ALERT_TIERS, AUDIT_TIERS, formatPrice } from "../../../components/pricing-calculator/lib/pricing"
import { SALE, saleAnnual } from "../../../libs/black-friday"

// Black Friday 2026, part 2: the "3 days left" reminder, sent after the first email
// (BlackFridayEmail.tsx). Sent the same way, from the Content Studio's Marketing Emails tab with
// "Account emails on". The "3 days left" wording is right when sent Mon Nov 30 or Tue Dec 1
// (the sale ends Thu Dec 3, 11:59pm ET); change COPY if it goes out later.
//
// Shorter than part 1 on purpose: they've seen the pitch, this is the deadline and the button.

export const subject = `3 days left: ${SALE.percentOff}% off Duty Guard ends Thursday`
export const preview = `Our Black Friday sale ends ${SALE.endsLabel}. ${SALE.percentOff}% off your first year of any annual plan, applied automatically.`

const COPY = {
  eyebrow: `${SALE.name} · 3 Days Left`,
  title: `${SALE.percentOff}% Off Duty Guard Ends Thursday`,
  intro:
    "Quick reminder! Our Black Friday sale ends Thursday, December 3 at 11:59pm ET. After that, annual plans go back to their regular price.",
  why:
    "Tariffs haven't slowed down for the holidays. Duty Guard watches every product you import, alerts you the moment a new tariff hits one with the rate before and after, and on Pro audits your entries and finds savings you may qualify for.",
  offer: `Every annual plan is ${SALE.percentOff}% off for the first year.`,
  button: `Get ${SALE.percentOff}% Off →`,
  featuresTitle: "Our Best Deal for US Importers & Customs Brokers:",
  fine: `Billed yearly: ${SALE.percentOff}% off your first year, then the regular annual price. 30-day money-back guarantee. Cancel anytime.`,
}

const CAMPAIGN = "black-friday-2026-reminder"

const OFFERS = [
  { name: "Duty Guard Essentials", what: "Tariff alerts and impact checks", deal: saleAnnual(ALERT_TIERS[0].price) },
  { name: "Duty Guard Pro", what: "Everything in Essentials, plus entry audits and savings detection", deal: saleAnnual(AUDIT_TIERS[0].price) },
]

export default function BlackFridayReminderEmail({ footer, preview: previewLine = preview }: MarketingEmailProps) {
  return (
    <EmailLayout preview={previewLine} footer={footer}>
      <Eyebrow tone="heads-up">{COPY.eyebrow}</Eyebrow>
      <Title>{COPY.title}</Title>
      <P>{COPY.intro}</P>
      <Subtitle>{COPY.featuresTitle}</Subtitle>
      <FeatureList items={TRACKER_FEATURES} />
      {/* <P>{COPY.why}</P> */}
      <P>
        <strong>{COPY.offer}</strong>
      </P>

      {/* The from-prices, struck through against the annual price really charged */}
      {/* <Section style={{ margin: "4px 0 20px" }}>
        {OFFERS.map((o, i) => (
          <Section key={o.name} style={{ backgroundColor: C.soft, border: `1px solid ${C.border}`, borderRadius: 16, padding: "14px 16px", marginTop: i ? 8 : 0 }}>
            <Row>
              <Column style={{ verticalAlign: "top" }}>
                <Text style={{ margin: 0, fontFamily: FONT_DISPLAY, fontSize: 16, lineHeight: "22px", fontWeight: 600, color: C.text }}>{o.name}</Text>
                <Text style={{ margin: "2px 0 0", fontSize: 13, lineHeight: "19px", color: C.muted }}>{o.what}</Text>
              </Column>
              <Column style={{ width: 150, verticalAlign: "top", textAlign: "right" }}>
                <Text style={{ margin: 0, fontSize: 12, lineHeight: "16px", color: C.muted }}>
                  from <span style={{ textDecoration: "line-through" }}>{formatPrice(o.deal.usual)}</span>
                </Text>
                <Text style={{ margin: 0, fontFamily: FONT_DISPLAY, fontSize: 22, lineHeight: "28px", fontWeight: 700, color: C.green }}>
                  {formatPrice(o.deal.sale)}
                  <span style={{ fontFamily: FONT_SANS, fontSize: 12, fontWeight: 500, color: C.muted }}>/mo</span>
                </Text>
              </Column>
            </Row>
          </Section>
        ))}
      </Section> */}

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

BlackFridayReminderEmail.PreviewProps = { footer: MARKETING_PREVIEW_FOOTER, preview } satisfies MarketingEmailProps
