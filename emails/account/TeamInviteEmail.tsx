import { EmailFooter, EmailLayout } from "../kit/Layout"
import { Checklist, Cta, Facts, P, Title } from "../kit/parts"
import { formatDay, siteLink } from "../kit/brand"

// Sent the moment a team admin invites someone to their Duty Guard team (libs/tariff-tracker/
// teamActions.ts). Transactional: it can't wait for review. What they're joining and why it helps,
// then one button. The link works for 7 days, for this email address only.

export interface TeamInviteEmailProps {
  teamName: string
  inviterName: string
  // The link's path, with its token: /team/join?token=…
  joinPath: string
  admin: boolean
  viewOnly: boolean
  expiresAt: string
  footer: EmailFooter
}

export const teamInviteSubject = ({ inviterName, teamName }: Pick<TeamInviteEmailProps, "inviterName" | "teamName">) =>
  `${inviterName} invited you to ${teamName} on Duty Guard`

const CAMPAIGN = "team-invite"

export default function TeamInviteEmail({ teamName, inviterName, joinPath, admin, viewOnly, expiresAt, footer }: TeamInviteEmailProps) {
  return (
    <EmailLayout preview={`Join ${teamName} to see your team's imports, tariff changes, audits and savings in one place.`} footer={footer}>
      <Title>Join {teamName} on Duty Guard</Title>
      <P>
        {inviterName} invited you to {teamName}&apos;s Duty Guard workspace on HTS Hero. Once you join, you&apos;ll see the same imports as the rest of your team:
      </P>
      <Checklist
        items={[
          "The duty rate on every import, and the tariffs behind it",
          "Alerts when a tariff change hits your imports, set up the way you like",
          "Entry audits and savings your team could qualify for",
        ]}
      />
      <Facts
        rows={[
          { label: "Team", value: teamName },
          { label: "Your role", value: admin ? "Admin (manages people)" : viewOnly ? "View only" : "Member (can edit)" },
          { label: "Invite expires", value: formatDay(expiresAt) },
        ]}
      />
      <Cta href={siteLink(joinPath, CAMPAIGN)}>Join {teamName}</Cta>
      <P muted small>
        No account yet? You&apos;ll create a free one with this email address first. The invite only works for this address.
      </P>
    </EmailLayout>
  )
}

TeamInviteEmail.PreviewProps = {
  teamName: "Acme Imports",
  inviterName: "Sam Lee",
  joinPath: "/team/join?token=preview",
  admin: false,
  viewOnly: false,
  expiresAt: "2026-12-05T12:00:00Z",
  footer: { reason: "You're getting this because a teammate invited this email address to their Duty Guard team." },
} satisfies TeamInviteEmailProps
