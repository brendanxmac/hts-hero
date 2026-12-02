import type { ReactNode } from "react";
import { accentColor, Palette, PALETTES, Theme, Tone, toneColor } from "./brand";
import { display } from "./fonts";
import { alpha, useProgress } from "./kit";
import type { LaunchColor, PostBackdrop } from "./types";

// The looks a post can take on top of its theme (used by the News and AD/CVD templates): an
// accent color, a backdrop (plain, a glow, a fine grid, or a solid ground in the accent with white
// type), and the pieces made for the feed: a number that counts up and a call-to-action bar.

// "#C2412D" + "#FFFFFF" at 0.3 → a hex between them
export const mix = (a: string, b: string, t: number) => {
  const pa = parseInt(a.slice(1), 16);
  const pb = parseInt(b.slice(1), 16);
  const ch = (shift: number) => Math.round(((pa >> shift) & 255) * (1 - t) + ((pb >> shift) & 255) * t);
  return `#${((1 << 24) + (ch(16) << 16) + (ch(8) << 8) + ch(0)).toString(16).slice(1)}`;
};

// Black or white, whichever reads on this color
export const onColor = (hex: string) => {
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
const SOLID_BY_TONE: Record<Tone, string> = { up: SOLID.red, down: SOLID.green, "heads-up": SOLID.amber, brand: SOLID.cobalt, neutral: "#3A4154" };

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

// A post's colors for its look. `color` is what figures and the track are drawn in; pass `p` to
// Frame as its palette when `solid`, and `backdropLayer` as its backdrop.
export const useLook = ({ theme, tone, accent, backdrop = "plain", u }: { theme: Theme; tone: Tone; accent?: LaunchColor; backdrop?: PostBackdrop; u: number }) => {
  const base = PALETTES[theme];
  const solid = backdrop === "solid";
  const accentHex = accent ? accentColor(theme, accent) : toneColor(base, tone);
  const solidGround = accent ? SOLID[accent] : SOLID_BY_TONE[tone];
  const p = solid ? solidPalette(solidGround) : base;
  const color = solid ? "#FFFFFF" : accentHex;
  const backdropLayer: ReactNode =
    backdrop === "glow" ? (
      <>
        <div style={{ position: "absolute", width: "90%", height: "70%", right: "-30%", top: "-25%", background: `radial-gradient(closest-side, ${alpha(accentHex, 0.38)}, transparent)` }} />
        <div style={{ position: "absolute", width: "80%", height: "60%", left: "-35%", bottom: "-25%", background: `radial-gradient(closest-side, ${alpha(base.cobalt, 0.25)}, transparent)` }} />
      </>
    ) : backdrop === "grid" ? (
      <div
        style={{
          position: "absolute",
          inset: 0,
          backgroundImage: `linear-gradient(${alpha(base.slate, 0.35)} 1px, transparent 1px), linear-gradient(90deg, ${alpha(base.slate, 0.35)} 1px, transparent 1px)`,
          backgroundSize: `${54 * u}px ${54 * u}px`,
          maskImage: "radial-gradient(ellipse at 70% 20%, black, transparent 75%)",
          WebkitMaskImage: "radial-gradient(ellipse at 70% 20%, black, transparent 75%)",
        }}
      />
    ) : solid ? (
      <div style={{ position: "absolute", width: "100%", height: "80%", right: "-40%", top: "-30%", background: `radial-gradient(closest-side, ${alpha("#FFFFFF", 0.14)}, transparent)` }} />
    ) : null;
  return {
    p,
    solid,
    color,
    accentHex,
    // The call to action and the pill: the accent with type that reads on it (white on solid)
    ctaBg: solid ? "#FFFFFF" : accentHex,
    ctaFg: solid ? solidGround : onColor(accentHex),
    backdropLayer,
  };
};

// The last number in a figure counts up as the video plays ("up to 142.11%", "$1.5B")
export const CountUp = ({ text, at }: { text: string; at: number }) => {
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

// A pill over the headline: the news in two words
export const Kicker = ({ text, bg, fg, u }: { text: string; bg: string; fg: string; u: number }) => (
  <span style={{ background: bg, color: fg, borderRadius: 10 * u, padding: `${6 * u}px ${16 * u}px`, letterSpacing: 2.5 * u }}>{text}</span>
);

// The call to action: a bar in the accent, the words on the left and the link on the right
export const Cta = ({ text, url, bg, fg, u, wide, big, at }: { text: string; url: string; bg: string; fg: string; u: number; wide: boolean; big?: boolean; at: number }) => {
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
