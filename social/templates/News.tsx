import type { ReactNode } from "react";
import { Palette } from "../brand";
import { display } from "../fonts";
import { alpha, Enter, Frame, longDate, useLayout, usd } from "../kit";
import { CountUp, Cta, Kicker, useLook } from "../looks";
import type { NewsProps } from "../types";

// A tariff action from the /tariff-updates feed, made to stop a scroll on LinkedIn and X and send
// people on to check their own imports. Three layouts:
// - wire: read like a wire alert: where it stands and the law behind it, a huge headline, one
//   plain summary, then a row of facts (rate, countries, HTS codes, date, imports at stake)
// - rate: the rate change huge ("25% → 50%"), then the headline and countries
// - alert: a question to the importers it touches, the news, and a big call to action
// Each part can be switched off, and the post can sit on its plain ground, a glow, a grid, or a
// solid ground in its accent (social/looks.tsx). The link to the update's page is in the caption.

interface Stat {
  label: string;
  value: string;
  sub?: string;
  color?: string;
}

const StatTile = ({ s, p, u, wide, at }: { s: Stat; p: Palette; u: number; wide: boolean; at: number }) => (
  <Enter at={at} style={{ minWidth: 0 }}>
    <div
      style={{
        borderTop: `${4 * u}px solid ${s.color ?? p.text}`,
        paddingTop: (wide ? 14 : 22) * u,
        display: "flex",
        flexDirection: "column",
        gap: (wide ? 4 : 8) * u,
      }}
    >
      <span style={{ fontSize: (wide ? 20 : 26) * u, fontWeight: 700, letterSpacing: 1.5 * u, textTransform: "uppercase", color: p.muted }}>{s.label}</span>
      <span
        style={{
          fontFamily: display,
          fontWeight: 700,
          fontSize: (wide ? 56 : s.value.length > 11 ? 64 : 84) * u,
          lineHeight: 1.02,
          letterSpacing: -2.5 * u,
          color: s.color ?? p.text,
          overflowWrap: "anywhere",
        }}
      >
        {s.value}
      </span>
      {s.sub && <span style={{ fontSize: (wide ? 22 : 30) * u, fontWeight: 500, color: p.muted, lineHeight: 1.25 }}>{s.sub}</span>}
    </div>
  </Enter>
);

// Sized for a headline set as the poster's main line
const headlineSize = (text: string, wide: boolean, max = wide ? 76 : 124) =>
  text.length > 70 ? max * 0.72 : text.length > 50 ? max * 0.8 : text.length > 32 ? max * 0.9 : max;

export const News = (props: NewsProps) => {
  const {
    theme,
    headline,
    dek,
    authority,
    kindLabel,
    tone,
    rateBefore,
    rateAfter,
    rateNote,
    countries,
    products,
    effectiveOn,
    stage,
    imports,
    htsCount,
    asOf,
    layout = "wire",
    backdrop,
    accent,
    headlineScale = 1,
    kicker,
    hook,
    cta = "Is your HTS code affected? Check free",
    ctaUrl = "htshero.com",
    showStatus = true,
    showDek = true,
    showRate = true,
    showCountries = true,
    showHts = true,
    showDate = true,
    showImports = true,
    showProducts = true,
    showCta = true,
  } = props;
  const { u, wide } = useLayout(theme);
  const { p, color, solid, ctaBg, ctaFg, backdropLayer } = useLook({ theme, tone, accent, backdrop, u });
  const inEffect = stage >= 4 || (!!effectiveOn && effectiveOn <= asOf);
  const status = inEffect ? "Now in effect" : "Announced";

  // The rate layout's huge figure: the new rate, or the imports at stake when there's no rate
  const big =
    layout === "rate"
      ? rateAfter
        ? { label: rateBefore ? `${rateBefore} →` : "New rate", value: rateAfter, sub: rateNote || undefined, isImports: false }
        : imports && imports.value > 0
          ? { label: "US imports at stake", value: usd(imports.value), sub: `US imports, ${imports.year}`, isImports: true }
          : null
      : null;

  const flags = countries
    .slice(0, 8)
    .map((c) => c.flag)
    .join(" ");
  const stats: Stat[] = [];
  if (showRate && rateAfter && layout !== "rate")
    stats.push({ label: "Tariff rate", value: `${rateBefore ? `${rateBefore} → ` : ""}${rateAfter}`, sub: rateNote || undefined, color });
  if (showCountries && layout !== "rate")
    stats.push(
      countries.length === 0
        ? { label: "Countries", value: "All", sub: "Imports from every country" }
        : countries.length === 1
          ? { label: "Country", value: countries[0].name, sub: countries[0].flag }
          : { label: "Countries", value: String(countries.length), sub: `${flags}${countries.length > 8 ? ` +${countries.length - 8}` : ""}` },
    );
  if (showHts && htsCount) stats.push({ label: "HTS codes", value: String(htsCount), sub: "named in the action" });
  if (showDate && effectiveOn)
    stats.push({ label: inEffect ? "In effect since" : "Takes effect", value: longDate(effectiveOn).replace(/, \d{4}$/, ""), sub: effectiveOn.slice(0, 4) });
  if (showImports && imports && imports.value > 0 && !big?.isImports)
    stats.push({ label: "Imports at stake", value: usd(imports.value), sub: `US imports, ${imports.year}`, color: solid ? p.text : p.cobalt });
  // Products go in the tiles only when short enough to set big
  if (showProducts && stats.length < 4 && products && products.length <= 22) stats.push({ label: "Products", value: products });
  const shown = stats.slice(0, layout === "wire" ? 4 : 3);
  const columns = wide ? Math.min(shown.length, 4) : layout === "wire" ? 2 : Math.min(shown.length, 3);

  const statusRow = (showStatus || kicker) && (
    <Enter>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 16 * u,
          flexWrap: "wrap",
          fontSize: (wide ? 22 : 30) * u,
          fontWeight: 700,
          letterSpacing: 2 * u,
          textTransform: "uppercase",
        }}
      >
        {kicker && <Kicker text={kicker} bg={ctaBg} fg={ctaFg} u={u} />}
        {showStatus && (
          <>
            <span style={{ display: "inline-flex", alignItems: "center", gap: 10 * u, color }}>
              {!kicker && (
                <span style={{ width: 18 * u, height: 18 * u, borderRadius: 999, background: color, boxShadow: `0 0 0 ${6 * u}px ${alpha(color, 0.2)}` }} />
              )}
              {status}
            </span>
            <span style={{ color: p.border }}>|</span>
            <span style={{ color: p.muted }}>
              {authority} · {kindLabel}
            </span>
          </>
        )}
      </div>
    </Enter>
  );

  const headlineEl = (scale: number, colorOverride?: string) => (
    <div
      style={{
        fontFamily: display,
        fontWeight: 700,
        fontSize: headlineSize(headline, wide) * scale * headlineScale * u,
        lineHeight: 1.02,
        letterSpacing: -3.5 * u * scale,
        color: colorOverride ?? p.text,
      }}
    >
      {headline}
    </div>
  );

  const dekEl = showDek && dek && (
    <div
      style={{
        marginTop: (wide ? 16 : 30) * u,
        fontSize: (wide ? 28 : 40) * u,
        lineHeight: 1.3,
        color: alpha(p.text, 0.78),
        fontWeight: 500,
        maxWidth: wide ? "92%" : undefined,
      }}
    >
      {dek}
    </div>
  );

  const statsEl = shown.length > 0 && (
    <div
      style={{
        display: "grid",
        gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`,
        columnGap: (wide ? 28 : 40) * u,
        rowGap: (wide ? 18 : 36) * u,
      }}
    >
      {shown.map((s, i) => (
        <StatTile key={s.label} s={s} p={p} u={u} wide={wide} at={0.5 + i * 0.12} />
      ))}
    </div>
  );

  const ctaEl = (bigCta?: boolean) => showCta && cta && <Cta text={cta} url={ctaUrl} bg={ctaBg} fg={ctaFg} u={u} wide={wide} big={bigCta} at={1.2} />;

  let body: ReactNode;
  if (layout === "rate") {
    const bigSize = (wide ? 170 : 250) * Math.min(1, 6 / Math.max(6, big?.value.length ?? 6)) * headlineScale * u;
    body = (
      <>
        {statusRow}
        {big && (
          <Enter at={0.1}>
            <div style={{ fontSize: (wide ? 26 : 36) * u, fontWeight: 700, letterSpacing: 2 * u, textTransform: "uppercase", color: p.muted }}>{big.label}</div>
            <div style={{ fontFamily: display, fontWeight: 800, fontSize: bigSize, lineHeight: 0.95, letterSpacing: -8 * u, color, marginTop: 6 * u }}>
              <CountUp text={big.value} at={0.25} />
            </div>
            {big.sub && <div style={{ marginTop: 10 * u, fontSize: (wide ? 22 : 30) * u, fontWeight: 600, color: p.muted }}>{big.sub}</div>}
          </Enter>
        )}
        <Enter at={0.45}>
          {headlineEl(big ? 0.55 : 1)}
          {dekEl}
        </Enter>
        {showCountries && (
          <Enter at={0.6}>
            <div style={{ display: "flex", flexWrap: "wrap", gap: `${10 * u}px ${24 * u}px`, fontSize: (wide ? 26 : 34) * u, fontWeight: 600 }}>
              {countries.length === 0 ? (
                <span>🌐 Imports from every country</span>
              ) : (
                countries.slice(0, 6).map((c) => (
                  <span key={c.code} style={{ display: "inline-flex", alignItems: "center", gap: 10 * u }}>
                    <span style={{ fontSize: (wide ? 34 : 46) * u }}>{c.flag}</span>
                    {c.name}
                  </span>
                ))
              )}
              {countries.length > 6 && <span style={{ color: p.muted }}>+{countries.length - 6} more</span>}
            </div>
          </Enter>
        )}
        {statsEl}
        {ctaEl()}
      </>
    );
  } else if (layout === "alert") {
    body = (
      <>
        {statusRow}
        <Enter at={0.1}>
          <div style={{ fontFamily: display, fontWeight: 800, fontSize: headlineSize(hook || headline, wide, wide ? 84 : 132) * headlineScale * u, lineHeight: 1, letterSpacing: -4 * u, color: p.text }}>
            {hook || headline}
          </div>
        </Enter>
        {hook ? (
          <Enter at={0.35}>
            {headlineEl(0.5, color)}
            {dekEl}
          </Enter>
        ) : (
          dekEl
        )}
        {statsEl}
        {ctaEl(true)}
      </>
    );
  } else {
    body = (
      <>
        {statusRow}
        <Enter at={0.15}>
          {headlineEl(1)}
          {dekEl}
        </Enter>
        {statsEl}
        {ctaEl()}
      </>
    );
  }

  return (
    <Frame theme={theme} kind="Tariff news" kindTone={tone} source={props.source} asOf={props.asOf} palette={solid ? p : undefined} backdrop={backdropLayer}>
      <div style={{ flex: 1, display: "flex", flexDirection: "column", justifyContent: "center", gap: (wide ? 20 : 34) * u, minHeight: 0 }}>{body}</div>
    </Frame>
  );
};
