"use client"

import { ReactNode, useState } from "react"
import toast from "react-hot-toast"
import { accentColor, LAUNCH_COLORS, Theme, toneColor, PALETTES } from "@/social/brand"
import type { AdCvdBackdrop, AdCvdLayout, AdCvdProps, AdCvdRate, LaunchColor, PostCountry } from "@/social/types"
import { Countries } from "@/constants/countries"
import { btn, inputCls, Segmented } from "../hts-revision-diff/ui"

// Every part of an AD/CVD post, editable in the studio: one-click looks, the layout, backdrop and
// color, which parts show, every word, where the case stands, and each rate row. A look can be
// kept in this browser as the default for new AD/CVD posts (SocialStudio applies it).

export const ADCVD_LOOK_STORE = "content-studio:adcvd-look"

// The props that make up a look (not the post's words or figures)
const LOOK_KEYS = [
  "layout",
  "backdrop",
  "accent",
  "headlineScale",
  "maxRates",
  "rateLabel",
  "cta",
  "ctaUrl",
  "showStatus",
  "showDek",
  "showTrack",
  "showRates",
  "showCountries",
  "showImports",
  "showHts",
  "showCta",
] as const

type Look = Partial<Pick<AdCvdProps, (typeof LOOK_KEYS)[number]>>

// The look kept in this browser, if any
export const savedAdcvdLook = (): Look => {
  try {
    return JSON.parse(localStorage.getItem(ADCVD_LOOK_STORE) ?? "{}") as Look
  } catch {
    return {}
  }
}

const ALL_ON: Look = {
  showStatus: true,
  showDek: true,
  showTrack: true,
  showRates: true,
  showCountries: true,
  showImports: true,
  showHts: true,
  showCta: true,
}

// One-click looks, each made for a different way of stopping the scroll
const PRESETS: { label: string; about: string; look: Look }[] = [
  { label: "Case File", about: "Track, rates and facts: the full story", look: { ...ALL_ON, layout: "case", backdrop: "plain", accent: undefined, maxRates: undefined, headlineScale: 1 } },
  {
    label: "Big Number",
    about: "The highest rate, huge, on a glow",
    look: { ...ALL_ON, layout: "rate", backdrop: "glow", accent: undefined, showDek: false, showTrack: false, showRates: false, showHts: false, headlineScale: 1 },
  },
  {
    label: "Ask Importers",
    about: "A question to importers of the product, then a big call to action",
    look: { ...ALL_ON, layout: "alert", backdrop: "grid", accent: undefined, showDek: false, showTrack: false, showHts: false, maxRates: 3, headlineScale: 1 },
  },
  {
    label: "Solid Alert",
    about: "White on a solid color: loudest in a feed",
    look: { ...ALL_ON, layout: "alert", backdrop: "solid", accent: "red", showDek: false, showTrack: false, showHts: false, showImports: false, maxRates: 2, headlineScale: 1 },
  },
  {
    label: "Solid Number",
    about: "The big number on a solid color",
    look: { ...ALL_ON, layout: "rate", backdrop: "solid", accent: "cobalt", showDek: false, showTrack: false, showRates: false, showHts: false, headlineScale: 1 },
  },
  {
    label: "Headline Only",
    about: "Just the news and the call to action",
    look: { ...ALL_ON, layout: "case", backdrop: "glow", accent: undefined, showTrack: false, showRates: false, showCountries: false, showImports: false, showHts: false, headlineScale: 1.15 },
  },
]

const SHOWS: { key: keyof Look; label: string }[] = [
  { key: "showStatus", label: "Where it stands" },
  { key: "showDek", label: "Summary" },
  { key: "showTrack", label: "Case track" },
  { key: "showRates", label: "Rates" },
  { key: "showCountries", label: "Countries" },
  { key: "showImports", label: "Imports at stake" },
  { key: "showHts", label: "HTS codes" },
  { key: "showCta", label: "Call to action" },
]

const STEPS = ["Petition", "Investigation", "Prelim", "Final", "Order"]

const countryOf = (code: string): PostCountry => {
  const iso = code.trim().toUpperCase()
  const c = Countries.find((x) => x.code === iso)
  return { code: iso, name: c?.name ?? iso, flag: c?.flag ?? "" }
}

// A labelled group that isn't a <label> (a label passes its clicks to its first button)
const Group = ({ label, children, className = "" }: { label: ReactNode; children: ReactNode; className?: string }) => (
  <div className={`flex flex-col gap-1.5 ${className}`}>
    <span className="text-xs font-medium text-base-content/70 tracker:text-sm tracker:font-semibold tracker:text-base-content">{label}</span>
    {children}
  </div>
)

const Section = ({ title, children, open }: { title: string; children: ReactNode; open?: boolean }) => (
  <details open={open} className="group rounded-lg border border-base-content/10 tracker:rounded-xl tracker:border-base-300">
    <summary className="flex cursor-pointer list-none items-center justify-between px-3 py-2 text-sm font-semibold">
      {title}
      <span className="text-base-content/40 transition group-open:rotate-90">›</span>
    </summary>
    <div className="flex flex-col gap-3 border-t border-base-content/10 px-3 py-3 tracker:border-base-300">{children}</div>
  </details>
)

const Text = ({ label, value, onChange, area, placeholder }: { label: string; value: string; onChange: (v: string) => void; area?: boolean; placeholder?: string }) => (
  <label className="flex flex-col gap-1.5">
    <span className="flex items-center justify-between text-xs font-medium text-base-content/70 tracker:text-sm tracker:font-semibold tracker:text-base-content">
      {label}
      <span className="font-normal text-base-content/35">{value.length} chars</span>
    </span>
    {area ? (
      <textarea
        className="textarea min-h-16 w-full border-base-content/15 text-sm leading-snug tracker:rounded-xl tracker:border-base-300"
        value={value}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
      />
    ) : (
      <input className={`${inputCls} w-full`} value={value} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} />
    )}
  </label>
)

export default function AdCvdEditor({ props, onProps }: { props: AdCvdProps; onProps: (props: AdCvdProps) => void }) {
  const set = (patch: Partial<AdCvdProps>) => onProps({ ...props, ...patch })
  const [countriesText, setCountriesText] = useState(props.countries.map((c) => c.code).join(", "))
  const theme = props.theme as Theme
  const autoColor = toneColor(PALETTES[theme], props.tone)

  const setRate = (i: number, patch: Partial<AdCvdRate>) => set({ rates: props.rates.map((r, j) => (j === i ? { ...r, ...patch } : r)) })
  const moveRate = (i: number, by: number) => {
    const next = [...props.rates]
    const [row] = next.splice(i, 1)
    next.splice(Math.max(0, Math.min(next.length, i + by)), 0, row)
    set({ rates: next })
  }

  const saveLook = () => {
    const look = Object.fromEntries(LOOK_KEYS.map((k) => [k, props[k]]))
    try {
      localStorage.setItem(ADCVD_LOOK_STORE, JSON.stringify(look))
      toast.success("New AD/CVD posts will start with this look")
    } catch {
      toast.error("Couldn't save in this browser")
    }
  }

  return (
    <div className="flex flex-col gap-3">
      <Group label="Looks">
        <div className="flex flex-wrap gap-1.5">
          {PRESETS.map((pr) => (
            <button key={pr.label} className={btn.xsSecondary} title={pr.about} onClick={() => set(pr.look)}>
              {pr.label}
            </button>
          ))}
          <span className="mx-1 w-px self-stretch bg-base-content/10" />
          <button className={btn.xsGhost} title="Start new AD/CVD posts with this look (kept in this browser)" onClick={saveLook}>
            Save as my default
          </button>
        </div>
      </Group>

      <Section title="Layout & Color" open>
        <div className="flex flex-wrap items-end gap-x-6 gap-y-3">
          <Group label="Layout">
            <Segmented<AdCvdLayout>
              value={props.layout ?? "case"}
              onChange={(layout) => set({ layout })}
              options={[
                { value: "case", label: "Case file", title: "Track, rates and facts" },
                { value: "rate", label: "Big number", title: "The highest rate, huge" },
                { value: "alert", label: "Ask importers", title: "A question to importers, then a big call to action" },
              ]}
            />
          </Group>
          <Group label="Backdrop">
            <Segmented<AdCvdBackdrop>
              value={props.backdrop ?? "plain"}
              onChange={(backdrop) => set({ backdrop })}
              options={[
                { value: "plain", label: "Plain" },
                { value: "glow", label: "Glow" },
                { value: "grid", label: "Grid" },
                { value: "solid", label: "Solid", title: "White type on a solid color" },
              ]}
            />
          </Group>
          <Group label="Color">
            <div className="flex gap-1.5">
              <button
                title="Auto: red when duties rise, green when they end, amber for a petition"
                aria-pressed={!props.accent}
                onClick={() => set({ accent: undefined })}
                className={`flex h-7 items-center gap-1 rounded-full border-2 px-2 text-[11px] font-semibold transition ${!props.accent ? "border-base-content ring-2 ring-base-content/20" : "border-base-content/15"}`}
              >
                <span className="h-3.5 w-3.5 rounded-full" style={{ background: autoColor }} /> Auto
              </button>
              {LAUNCH_COLORS.map((c) => {
                const on = props.accent === c.value
                return (
                  <button
                    key={c.value}
                    title={c.label}
                    aria-label={c.label}
                    aria-pressed={on}
                    onClick={() => set({ accent: c.value as LaunchColor })}
                    className={`h-7 w-7 rounded-full border-2 transition ${on ? "border-base-content ring-2 ring-base-content/20" : "border-transparent hover:scale-110"}`}
                    style={{ background: accentColor(theme, c.value) }}
                  />
                )
              })}
            </div>
          </Group>
        </div>
        <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
          <label className="flex items-center gap-3 text-sm">
            <span className="text-xs font-medium text-base-content/70">Headline size</span>
            <input
              type="range"
              min={0.7}
              max={1.4}
              step={0.05}
              value={props.headlineScale ?? 1}
              onChange={(e) => set({ headlineScale: Number(e.target.value) })}
              className="range range-xs w-40"
            />
            <span className="w-10 text-xs text-base-content/50">{Math.round((props.headlineScale ?? 1) * 100)}%</span>
          </label>
          <label className="flex items-center gap-3 text-sm">
            <span className="text-xs font-medium text-base-content/70">Rate rows</span>
            <input
              type="range"
              min={1}
              max={6}
              step={1}
              value={props.maxRates ?? 5}
              onChange={(e) => set({ maxRates: Number(e.target.value) })}
              className="range range-xs w-28"
            />
            <span className="w-6 text-xs text-base-content/50">{props.maxRates ?? "Auto"}</span>
          </label>
        </div>
      </Section>

      <Section title="Show" open>
        <div className="grid grid-cols-2 gap-x-4 gap-y-2 sm:grid-cols-4">
          {SHOWS.map((s) => (
            <label key={s.key} className="flex cursor-pointer items-center gap-2 text-sm">
              <input type="checkbox" className="toggle toggle-xs" checked={props[s.key] !== false} onChange={(e) => set({ [s.key]: e.target.checked })} />
              {s.label}
            </label>
          ))}
        </div>
      </Section>

      <Section title="Words" open>
        <div className="grid grid-cols-2 gap-3">
          <Text label="Pill over the headline (empty hides it)" value={props.kicker ?? ""} onChange={(kicker) => set({ kicker })} placeholder="New rates" />
          <Text label="Question (Ask importers layout)" value={props.hook ?? ""} onChange={(hook) => set({ hook })} placeholder="Importing plywood from China?" />
        </div>
        <Text label="Headline" value={props.headline} onChange={(headline) => set({ headline })} area />
        <Text label="Summary" value={props.dek ?? ""} onChange={(dek) => set({ dek })} area />
        <div className="grid grid-cols-2 gap-3">
          <Text label="Call to action" value={props.cta ?? "Are your imports covered? Check your HTS codes free"} onChange={(cta) => set({ cta })} />
          <Text label="Link shown" value={props.ctaUrl ?? "htshero.com"} onChange={(ctaUrl) => set({ ctaUrl })} />
          <Text label="Where it stands" value={props.eventLabel} onChange={(eventLabel) => set({ eventLabel })} />
          <Text label="Law" value={props.laws} onChange={(laws) => set({ laws })} />
          <Text label="Over the rates" value={props.rateLabel ?? "Rates Commerce set"} onChange={(rateLabel) => set({ rateLabel })} />
          <Text label="Product" value={props.product} onChange={(product) => set({ product })} />
          <Text label="Source line" value={props.source} onChange={(source) => set({ source })} />
          <label className="flex flex-col gap-1.5">
            <span className="text-xs font-medium text-base-content/70 tracker:text-sm tracker:font-semibold tracker:text-base-content">As of</span>
            <input type="date" className={`${inputCls} w-full`} value={props.asOf} onChange={(e) => e.target.value && set({ asOf: e.target.value })} />
          </label>
        </div>
      </Section>

      <Section title="Case & Figures">
        <div className="flex flex-wrap items-end gap-x-6 gap-y-3">
          <Group label="Case track">
            <Segmented<string> value={String(props.step)} onChange={(v) => set({ step: Number(v) })} options={STEPS.map((label, i) => ({ value: String(i), label }))} />
          </Group>
          <label className="flex cursor-pointer items-center gap-2 pb-1 text-sm">
            <input type="checkbox" className="toggle toggle-xs" checked={!!props.ended} onChange={(e) => set({ ended: e.target.checked || undefined })} />
            Ended here
          </label>
        </div>
        <div className="grid grid-cols-3 gap-3">
          <Text label="Big number (highest rate)" value={props.topRate ?? ""} onChange={(topRate) => set({ topRate: topRate || undefined })} placeholder="142.11%" />
          <label className="flex flex-col gap-1.5">
            <span className="text-xs font-medium text-base-content/70 tracker:text-sm tracker:font-semibold tracker:text-base-content">HTS codes in the scope</span>
            <input
              type="number"
              min={0}
              className={`${inputCls} w-full`}
              value={props.htsCount ?? ""}
              onChange={(e) => set({ htsCount: e.target.value ? Number(e.target.value) : undefined })}
            />
          </label>
          <label className="flex flex-col gap-1.5">
            <span className="text-xs font-medium text-base-content/70 tracker:text-sm tracker:font-semibold tracker:text-base-content">Countries (ISO codes)</span>
            <input
              className={`${inputCls} w-full`}
              value={countriesText}
              onChange={(e) => setCountriesText(e.target.value)}
              onBlur={() =>
                set({
                  countries: countriesText
                    .split(/[\s,]+/)
                    .filter(Boolean)
                    .map(countryOf),
                })
              }
              placeholder="CN, VN"
            />
          </label>
        </div>
        <Group label="Rate rows (top to bottom)">
          <div className="flex flex-col gap-1.5">
            {props.rates.map((r, i) => (
              <div key={i} className="flex items-center gap-2">
                <span className="w-6 text-center text-lg">{r.country.flag}</span>
                <input
                  className={`${inputCls} w-14 uppercase`}
                  value={r.country.code}
                  onChange={(e) => setRate(i, { country: countryOf(e.target.value) })}
                  aria-label="Country code"
                />
                <Segmented<"AD" | "CVD">
                  value={r.law}
                  onChange={(law) => setRate(i, { law })}
                  options={[
                    { value: "AD", label: "AD" },
                    { value: "CVD", label: "CVD" },
                  ]}
                />
                <input className={`${inputCls} w-36`} value={r.rate} onChange={(e) => setRate(i, { rate: e.target.value })} aria-label="Rate" placeholder="11.6–142.11%" />
                <input
                  className={`${inputCls} w-28`}
                  value={r.allOthers ?? ""}
                  onChange={(e) => setRate(i, { allOthers: e.target.value || undefined })}
                  aria-label="All others rate"
                  placeholder="All others"
                />
                <button className={btn.xsGhost} disabled={i === 0} onClick={() => moveRate(i, -1)} aria-label="Move up">
                  ↑
                </button>
                <button className={btn.xsGhost} disabled={i === props.rates.length - 1} onClick={() => moveRate(i, 1)} aria-label="Move down">
                  ↓
                </button>
                <button className={btn.xsGhost} onClick={() => set({ rates: props.rates.filter((_, j) => j !== i) })} aria-label="Remove row">
                  ✕
                </button>
              </div>
            ))}
            <div>
              <button className={btn.xsSecondary} onClick={() => set({ rates: [...props.rates, { country: props.countries[0] ?? countryOf("CN"), law: "AD", rate: "" }] })}>
                Add a row
              </button>
            </div>
          </div>
        </Group>
      </Section>
    </div>
  )
}
