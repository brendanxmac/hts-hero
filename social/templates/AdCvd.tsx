import type { ReactNode } from "react";
import { accentColor, Palette, toneColor } from "../brand";
import { display } from "../fonts";
import { alpha, Enter, Frame, useLayout, useProgress, usd } from "../kit";
import type { AdCvdProps, AdCvdRate, LaunchColor } from "../types";

// An AD/CVD action from the /tariff-updates feed, made to stop a scroll on LinkedIn and X and send
// people on to check their own imports. Three layouts:
// - case: where the case stands on its track (petition to order), a headline, the rates Commerce
//   set for each case, who it touches
// - rate: the highest rate set, huge, then the product and countries
// - alert: a question to importers of the product, the news, and a big call to action
// Each part can be switched off, and the post can sit on its plain ground, a glow, a grid, or a
// solid ground in its accent. Rates are dumping margins or subsidy rates, never a duty amount.

const TRACK = ["Petition", "Investigation", "Prelim", "Final", "Order"];

// "#C2412D" + "#FFFFFF" at 0.3 → a hex between them
const mix = (a: string, b: string, t: number) => {
  const pa = parseInt(a.slice(1), 16);
  const pb = parseInt(b.slice(1), 16);
  const ch = (shift: number) => Math.round(((pa >> shift) & 255) * (1 - t) + ((pb >> shift) & 255) * t);
  return `#${((1 << 24) + (ch(16) << 16) + (ch(8) << 8) + ch(0)).toString(16).slice(1)}`;
};

// Black or white, whichever reads on this color
const onColor = (hex: string) => {
  const n = parseInt(hex.slice(1), 16);
  const lum = (0.299 * ((n >> 16) & 255) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255;
  return lum > 0.6 ? "#08090D" : "#FFFFFF";
};

// Deep enough for white text on a solid ground
const SOLID: Record<LaunchColor, string> = {
  cobalt: "#2F49D1",
  red: "#C2412D",
  green: "#127A51",
  amber: "#9A5F06",
  sky: "#0B6FA8",
  violet: "#6A45D6",
};

// The colors of a post on a solid ground: white type on the accent
const solidPalette = (ground: string): Palette => {
  const white = "#FFFFFF";
  return {
    ground,
    surface: ground,
    soft: mix(ground, white, 0.1),
    border: mix(ground, white, 0.3),
    text: white,
    muted: mix(ground, white, 0.78),
    cobalt: white,
    green: white,
    red: white,
    amber: white,
    sky: white,
    slate: mix(ground, white, 0.45),
  };
};

// The last number in a rate counts up as the video plays ("up to 142.11%")
const CountUp = ({ text, at }: { text: string; at: number }) => {
  const t = useProgress(at, 1.3);
  const m = text.match(/(\d+(?:\.\d+)?)(?!.*\d)/);
  if (!m || m.index === undefined) return <>{text}</>;
  const decimals = m[1].split(".")[1]?.length ?? 0;
  const value = (parseFloat(m[1]) * t).toFixed(decimals);
  return (
    <>
      {text.slice(0, m.index)}
      {value}
      {text.slice(m.index + m[1].length)}
    </>
  );
};

// The case track: every step up to this one filled, this one ringed; an ended case stops here
const Track = ({ step, ended, color, p, u, wide }: { step: number; ended?: boolean; color: string; p: Palette; u: number; wide: boolean }) => {
  const t = useProgress(0.35, 1.1, "even");
  const reached = Math.max(0, Math.min(step, TRACK.length - 1));
  const fill = (reached / (TRACK.length - 1)) * t;
  const dot = (wide ? 22 : 30) * u;
  return (
    <div style={{ position: "relative", paddingTop: dot / 2 }}>
      <div style={{ position: "absolute", top: dot / 2, left: "10%", right: "10%", height: 4 * u, marginTop: -2 * u, background: p.border }} />
      <div style={{ position: "absolute", top: dot / 2, left: "10%", width: `${80 * fill}%`, height: 4 * u, marginTop: -2 * u, background: color }} />
      <div style={{ display: "grid", gridTemplateColumns: `repeat(${TRACK.length}, minmax(0, 1fr))` }}>
        {TRACK.map((label, i) => {
          const on = i <= reached && fill * (TRACK.length - 1) >= i - 0.01;
          const current = i === reached;
          return (
            <div key={label} style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: (wide ? 10 : 14) * u }}>
              <span
                style={{
                  width: dot,
                  height: dot,
                  marginTop: -dot / 2,
                  borderRadius: 999,
                  background: on ? color : p.ground,
                  border: `${3 * u}px solid ${on ? color : p.slate}`,
                  boxShadow: current && on ? `0 0 0 ${8 * u}px ${alpha(color, 0.22)}` : undefined,
                  position: "relative",
                }}
              />
              <span
                style={{
                  fontSize: (wide ? 17 : 21) * u,
                  fontWeight: current ? 700 : 600,
                  letterSpacing: 0.5 * u,
                  textTransform: "uppercase",
                  color: current ? color : on ? p.text : p.muted,
                  textAlign: "center",
                }}
              >
                {current && ended ? "Ended" : label}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
};

const RateRow = ({ r, color, p, u, wide, at }: { r: AdCvdRate; color: string; p: Palette; u: number; wide: boolean; at: number }) => (
  <Enter at={at}>
    <div
      style={{
        display: "flex",
        alignItems: "center",
        gap: (wide ? 16 : 22) * u,
        padding: `${(wide ? 10 : 16) * u}px 0`,
        borderTop: `${Math.max(1, 2 * u)}px solid ${p.border}`,
      }}
    >
      <span style={{ fontSize: (wide ? 30 : 40) * u, lineHeight: 1 }}>{r.country.flag}</span>
      <span style={{ flex: 1, minWidth: 0, fontSize: (wide ? 24 : 32) * u, fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
        {r.country.name}
      </span>
      <span
        style={{
          fontSize: (wide ? 16 : 20) * u,
          fontWeight: 700,
          letterSpacing: 1.5 * u,
          color: p.muted,
          border: `${2 * u}px solid ${p.border}`,
          borderRadius: 8 * u,
          padding: `${3 * u}px ${10 * u}px`,
        }}
      >
        {r.law}
      </span>
      <span style={{ display: "flex", flexDirection: "column", alignItems: "flex-end", minWidth: (wide ? 200 : 260) * u }}>
        <span style={{ fontFamily: display, fontWeight: 700, fontSize: (wide ? 34 : 46) * u, letterSpacing: -1.5 * u, color, lineHeight: 1.05 }}>{r.rate}</span>
        {r.allOthers && <span style={{ fontSize: (wide ? 16 : 21) * u, color: p.muted, fontWeight: 500 }}>all others {r.allOthers}</span>}
      </span>
    </div>
  </Enter>
);

interface Stat {
  label: string;
  value: string;
  sub?: string;
  color?: string;
}

const StatTile = ({ s, p, u, wide, at }: { s: Stat; p: Palette; u: number; wide: boolean; at: number }) => (
  <Enter at={at} style={{ minWidth: 0 }}>
    <div style={{ borderTop: `${4 * u}px solid ${s.color ?? p.text}`, paddingTop: (wide ? 12 : 18) * u, display: "flex", flexDirection: "column", gap: (wide ? 4 : 6) * u }}>
      <span style={{ fontSize: (wide ? 17 : 22) * u, fontWeight: 700, letterSpacing: 1.5 * u, textTransform: "uppercase", color: p.muted }}>{s.label}</span>
      <span
        style={{
          fontFamily: display,
          fontWeight: 700,
          fontSize: (wide ? 40 : s.value.length > 10 ? 50 : 64) * u,
          lineHeight: 1.02,
          letterSpacing: -2 * u,
          color: s.color ?? p.text,
          overflowWrap: "anywhere",
        }}
      >
        {s.value}
      </span>
      {s.sub && <span style={{ fontSize: (wide ? 18 : 24) * u, fontWeight: 500, color: p.muted, lineHeight: 1.25 }}>{s.sub}</span>}
    </div>
  </Enter>
);

const headlineSize = (text: string, wide: boolean, max = wide ? 64 : 100) =>
  text.length > 80 ? max * 0.68 : text.length > 60 ? max * 0.76 : text.length > 40 ? max * 0.86 : max;

// The call to action: a bar in the accent, the words on the left and the link on the right
const Cta = ({ text, url, bg, fg, u, wide, big, at }: { text: string; url: string; bg: string; fg: string; u: number; wide: boolean; big?: boolean; at: number }) => {
  const t = useProgress(at, 0.5);
  const size = (wide ? (big ? 30 : 24) : big ? 40 : 32) * u;
  return (
    <div
      style={{
        opacity: t,
        transform: `scale(${0.94 + 0.06 * t})`,
        transformOrigin: "left center",
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 20 * u,
        background: bg,
        color: fg,
        borderRadius: (wide ? 16 : 22) * u,
        padding: `${(wide ? (big ? 20 : 14) : big ? 30 : 22) * u}px ${(wide ? 26 : 34) * u}px`,
        fontWeight: 700,
        fontSize: size,
        lineHeight: 1.15,
      }}
    >
      <span style={{ minWidth: 0 }}>{text}</span>
      {url && (
        <span style={{ fontFamily: display, whiteSpace: "nowrap", fontSize: size * 0.9, display: "inline-flex", alignItems: "center", gap: 10 * u }}>
          {url} <span style={{ fontSize: size * 1.1 }}>→</span>
        </span>
      )}
    </div>
  );
};

export const AdCvd = (props: AdCvdProps) => {
  const {
    theme,
    headline,
    dek,
    eventLabel,
    laws,
    tone,
    step,
    ended,
    countries,
    rates,
    imports,
    htsCount,
    caseNumbers,
    layout = "case",
    backdrop = "plain",
    accent,
    headlineScale = 1,
    maxRates,
    kicker,
    hook,
    rateLabel = "Rates Commerce set",
    cta = "Are your imports covered? Check your HTS codes free",
    ctaUrl = "htshero.com",
    showStatus = true,
    showDek = true,
    showTrack = true,
    showRates = true,
    showCountries = true,
    showImports = true,
    showHts = true,
    showCta = true,
  } = props;
  const base = useLayout(theme);
  const { u, wide } = base;
  const solid = backdrop === "solid";
  const accentHex = accent ? accentColor(theme, accent) : toneColor(base.p, tone);
  const solidGround = accent ? SOLID[accent] : { up: SOLID.red, down: SOLID.green, "heads-up": SOLID.amber, brand: SOLID.cobalt, neutral: "#3A4154" }[tone];
  const p = solid ? solidPalette(solidGround) : base.p;
  const color = solid ? "#FFFFFF" : accentHex;
  const ctaBg = solid ? "#FFFFFF" : accentHex;
  const ctaFg = solid ? solidGround : onColor(accentHex);

  const backdropLayer: ReactNode =
    backdrop === "glow" ? (
      <>
        <div style={{ position: "absolute", width: "90%", height: "70%", right: "-30%", top: "-25%", background: `radial-gradient(closest-side, ${alpha(accentHex, 0.38)}, transparent)` }} />
        <div style={{ position: "absolute", width: "80%", height: "60%", left: "-35%", bottom: "-25%", background: `radial-gradient(closest-side, ${alpha(base.p.cobalt, 0.25)}, transparent)` }} />
      </>
    ) : backdrop === "grid" ? (
      <div
        style={{
          position: "absolute",
          inset: 0,
          backgroundImage: `linear-gradient(${alpha(base.p.slate, 0.35)} 1px, transparent 1px), linear-gradient(90deg, ${alpha(base.p.slate, 0.35)} 1px, transparent 1px)`,
          backgroundSize: `${54 * u}px ${54 * u}px`,
          maskImage: "radial-gradient(ellipse at 70% 20%, black, transparent 75%)",
          WebkitMaskImage: "radial-gradient(ellipse at 70% 20%, black, transparent 75%)",
        }}
      />
    ) : solid ? (
      <div style={{ position: "absolute", width: "100%", height: "80%", right: "-40%", top: "-30%", background: `radial-gradient(closest-side, ${alpha("#FFFFFF", 0.14)}, transparent)` }} />
    ) : null;

  const shownRates = showRates ? rates.slice(0, Math.max(1, Math.min(maxRates ?? (wide ? 3 : 5), 6))) : [];

  const flags = countries
    .slice(0, 8)
    .map((c) => c.flag)
    .join(" ");
  const stats: Stat[] = [];
  if (showCountries && countries.length && layout !== "rate")
    stats.push(
      countries.length === 1
        ? { label: "Country", value: countries[0].name, sub: countries[0].flag }
        : { label: "Countries", value: String(countries.length), sub: `${flags}${countries.length > 8 ? ` +${countries.length - 8}` : ""}` },
    );
  // The big-number layout shows the imports huge when there's no rate, so not again as a tile
  const importsIsBig = layout === "rate" && !props.topRate;
  if (showImports && !importsIsBig && imports && imports.value > 0) stats.push({ label: "Imports at stake", value: usd(imports.value), sub: `US imports, ${imports.year}`, color: solid ? p.text : p.cobalt });
  if (showHts) {
    if (htsCount) stats.push({ label: "HTS codes", value: String(htsCount), sub: "in the scope" });
    else if (caseNumbers.length) stats.push({ label: caseNumbers.length === 1 ? "Case" : "Cases", value: caseNumbers.length === 1 ? caseNumbers[0] : String(caseNumbers.length) });
  }
  const shownStats = stats.slice(0, 3);

  const statusRow = (showStatus || kicker) && (
    <Enter>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 16 * u,
          flexWrap: "wrap",
          fontSize: (wide ? 20 : 27) * u,
          fontWeight: 700,
          letterSpacing: 2 * u,
          textTransform: "uppercase",
        }}
      >
        {kicker && (
          <span style={{ background: color, color: solid ? solidGround : onColor(accentHex), borderRadius: 10 * u, padding: `${6 * u}px ${16 * u}px`, letterSpacing: 2.5 * u }}>{kicker}</span>
        )}
        {showStatus && (
          <>
            <span style={{ display: "inline-flex", alignItems: "center", gap: 10 * u, color }}>
              {!kicker && <span style={{ width: 16 * u, height: 16 * u, borderRadius: 999, background: color, boxShadow: `0 0 0 ${6 * u}px ${alpha(color, 0.2)}` }} />}
              {eventLabel}
            </span>
            <span style={{ color: p.border }}>|</span>
            <span style={{ color: p.muted }}>{laws}</span>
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
        lineHeight: 1.04,
        letterSpacing: -3 * u * scale,
        color: colorOverride ?? p.text,
      }}
    >
      {headline}
    </div>
  );

  const dekEl = showDek && dek && (
    <div style={{ marginTop: (wide ? 12 : 24) * u, fontSize: (wide ? 24 : 34) * u, lineHeight: 1.3, color: alpha(p.text, 0.78), fontWeight: 500 }}>{dek}</div>
  );

  const ratesEl = shownRates.length > 0 && (
    <div>
      <Enter at={0.5}>
        <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", gap: 16 * u, marginBottom: (wide ? 4 : 8) * u }}>
          <span style={{ fontSize: (wide ? 17 : 22) * u, fontWeight: 700, letterSpacing: 1.5 * u, textTransform: "uppercase", color: p.muted }}>{rateLabel}</span>
          {rates.length > shownRates.length && (
            <span style={{ fontSize: (wide ? 16 : 21) * u, color: p.muted }}>
              +{rates.length - shownRates.length} more {rates.length - shownRates.length === 1 ? "case" : "cases"}
            </span>
          )}
        </div>
      </Enter>
      {shownRates.map((r, i) => (
        <RateRow key={`${r.country.code}-${r.law}-${i}`} r={r} color={color} p={p} u={u} wide={wide} at={0.6 + i * 0.1} />
      ))}
    </div>
  );

  const statsEl = shownStats.length > 0 && (
    <div style={{ display: "grid", gridTemplateColumns: `repeat(${shownStats.length}, minmax(0, 1fr))`, columnGap: (wide ? 28 : 40) * u }}>
      {shownStats.map((s, i) => (
        <StatTile key={s.label} s={s} p={p} u={u} wide={wide} at={0.9 + i * 0.12} />
      ))}
    </div>
  );

  const trackEl = showTrack && <Track step={step} ended={ended} color={color} p={p} u={u} wide={wide} />;
  const ctaEl = (big?: boolean) => showCta && cta && <Cta text={cta} url={ctaUrl} bg={ctaBg} fg={ctaFg} u={u} wide={wide} big={big} at={1.3} />;
  const gap = (wide ? 20 : 34) * u;

  let body: ReactNode;
  if (layout === "rate") {
    // The highest rate, huge; the imports at stake when no rate was set
    const big = props.topRate ? { label: "Rates up to", value: props.topRate } : imports && imports.value > 0 ? { label: "US imports at stake", value: usd(imports.value) } : null;
    const bigSize = (wide ? 170 : 250) * Math.min(1, 7 / Math.max(7, big?.value.length ?? 7)) * headlineScale * u;
    body = (
      <>
        {statusRow}
        {big && (
          <Enter at={0.1}>
            <div style={{ fontSize: (wide ? 24 : 32) * u, fontWeight: 700, letterSpacing: 3 * u, textTransform: "uppercase", color: p.muted }}>{big.label}</div>
            <div style={{ fontFamily: display, fontWeight: 800, fontSize: bigSize, lineHeight: 0.95, letterSpacing: -8 * u, color, marginTop: 6 * u }}>
              <CountUp text={big.value} at={0.25} />
            </div>
            {props.topRate && (
              <div style={{ marginTop: 10 * u, fontSize: (wide ? 20 : 26) * u, fontWeight: 600, color: p.muted }}>
                {rateLabel} · {laws.toLowerCase()}
              </div>
            )}
          </Enter>
        )}
        <Enter at={0.45}>
          {headlineEl(0.62)}
          {dekEl}
        </Enter>
        {showCountries && countries.length > 0 && (
          <Enter at={0.65}>
            <div style={{ display: "flex", flexWrap: "wrap", gap: `${10 * u}px ${24 * u}px`, fontSize: (wide ? 26 : 34) * u, fontWeight: 600 }}>
              {countries.slice(0, 6).map((c) => (
                <span key={c.code} style={{ display: "inline-flex", alignItems: "center", gap: 10 * u }}>
                  <span style={{ fontSize: (wide ? 34 : 46) * u }}>{c.flag}</span>
                  {c.name}
                </span>
              ))}
              {countries.length > 6 && <span style={{ color: p.muted }}>+{countries.length - 6} more</span>}
            </div>
          </Enter>
        )}
        {trackEl}
        {ratesEl}
        {statsEl}
        {ctaEl()}
      </>
    );
  } else if (layout === "alert") {
    body = (
      <>
        {statusRow}
        <Enter at={0.1}>
          <div style={{ fontFamily: display, fontWeight: 800, fontSize: headlineSize(hook ?? "", wide, wide ? 84 : 128) * headlineScale * u, lineHeight: 1, letterSpacing: -4 * u, color: p.text }}>
            {hook || headline}
          </div>
        </Enter>
        {hook && <Enter at={0.35}>{headlineEl(0.5, color)}{dekEl}</Enter>}
        {!hook && dekEl}
        {ratesEl}
        {trackEl}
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
        {trackEl}
        {ratesEl}
        {statsEl}
        {ctaEl()}
      </>
    );
  }

  return (
    <Frame theme={theme} kind="AD/CVD" kindTone={tone} source={props.source} asOf={props.asOf} palette={solid ? p : undefined} backdrop={backdropLayer}>
      <div style={{ flex: 1, display: "flex", flexDirection: "column", justifyContent: "center", gap, minHeight: 0 }}>{body}</div>
    </Frame>
  );
};
