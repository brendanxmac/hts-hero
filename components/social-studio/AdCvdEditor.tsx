"use client"

import { useState } from "react"
import type { Theme } from "@/social/brand"
import type { AdCvdLayout, AdCvdProps, AdCvdRate, PostCountry } from "@/social/types"
import { Countries } from "@/constants/countries"
import { btn, inputCls, Segmented } from "../hts-revision-diff/ui"
import { BackdropPicker, ColorPicker, Group, Presets, saveLook, savedLook, Section, ShowToggles, Slider, Text } from "./LookEditor"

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
export const savedAdcvdLook = (): Look => savedLook<Look>(ADCVD_LOOK_STORE)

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

const SHOWS: { key: keyof AdCvdProps & string; label: string }[] = [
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

export default function AdCvdEditor({ props, onProps }: { props: AdCvdProps; onProps: (props: AdCvdProps) => void }) {
  const set = (patch: Partial<AdCvdProps>) => onProps({ ...props, ...patch })
  const [countriesText, setCountriesText] = useState(props.countries.map((c) => c.code).join(", "))
  const theme = props.theme as Theme

  const setRate = (i: number, patch: Partial<AdCvdRate>) => set({ rates: props.rates.map((r, j) => (j === i ? { ...r, ...patch } : r)) })
  const moveRate = (i: number, by: number) => {
    const next = [...props.rates]
    const [row] = next.splice(i, 1)
    next.splice(Math.max(0, Math.min(next.length, i + by)), 0, row)
    set({ rates: next })
  }

  return (
    <div className="flex flex-col gap-3">
      <Presets presets={PRESETS} onPick={(look) => set(look)} onSave={() => saveLook(ADCVD_LOOK_STORE, Object.fromEntries(LOOK_KEYS.map((k) => [k, props[k]])), "AD/CVD")} />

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
          <BackdropPicker value={props.backdrop} onChange={(backdrop) => set({ backdrop })} />
          <ColorPicker
            theme={theme}
            tone={props.tone}
            value={props.accent}
            onChange={(accent) => set({ accent })}
            autoHint="Auto: red when duties rise, green when they end, amber for a petition"
          />
        </div>
        <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
          <Slider label="Headline size" value={props.headlineScale ?? 1} min={0.7} max={1.4} step={0.05} onChange={(headlineScale) => set({ headlineScale })} shown={`${Math.round((props.headlineScale ?? 1) * 100)}%`} />
          <Slider label="Rate rows" value={props.maxRates ?? 5} min={1} max={6} step={1} onChange={(maxRates) => set({ maxRates })} shown={String(props.maxRates ?? "Auto")} />
        </div>
      </Section>

      <Section title="Show" open>
        <ShowToggles props={props} shows={SHOWS} set={set} />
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
