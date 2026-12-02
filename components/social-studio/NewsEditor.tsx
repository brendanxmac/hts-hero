"use client"

import { useState } from "react"
import type { Theme, Tone } from "@/social/brand"
import type { NewsLayout, NewsProps, PostCountry } from "@/social/types"
import { Countries } from "@/constants/countries"
import { inputCls, Segmented } from "../hts-revision-diff/ui"
import { BackdropPicker, ColorPicker, Group, Presets, saveLook, savedLook, Section, ShowToggles, Slider, Text } from "./LookEditor"

// Every part of a tariff news post, editable in the studio: one-click looks, the layout, backdrop
// and color, which parts show, every word, and the figures. A look can be kept in this browser as
// the default for new news posts (SocialStudio applies it).

export const NEWS_LOOK_STORE = "content-studio:news-look"

const LOOK_KEYS = [
  "layout",
  "backdrop",
  "accent",
  "headlineScale",
  "cta",
  "ctaUrl",
  "showStatus",
  "showDek",
  "showRate",
  "showCountries",
  "showHts",
  "showDate",
  "showImports",
  "showProducts",
  "showCta",
] as const

type Look = Partial<Pick<NewsProps, (typeof LOOK_KEYS)[number]>>

export const savedNewsLook = (): Look => savedLook<Look>(NEWS_LOOK_STORE)

const ALL_ON: Look = {
  showStatus: true,
  showDek: true,
  showRate: true,
  showCountries: true,
  showHts: true,
  showDate: true,
  showImports: true,
  showProducts: true,
  showCta: true,
}

const QUIET: Look = { showDek: false, showHts: false, showProducts: false }

const PRESETS: { label: string; about: string; look: Look }[] = [
  { label: "Wire", about: "Headline, summary and the facts: the full story", look: { ...ALL_ON, layout: "wire", backdrop: "plain", accent: undefined, headlineScale: 1 } },
  { label: "Big Rate", about: "The rate change, huge, on a glow", look: { ...ALL_ON, ...QUIET, layout: "rate", backdrop: "glow", accent: undefined, headlineScale: 1 } },
  {
    label: "Ask Importers",
    about: "A question to the importers it touches, then a big call to action",
    look: { ...ALL_ON, ...QUIET, layout: "alert", backdrop: "grid", accent: undefined, headlineScale: 1 },
  },
  {
    label: "Solid Alert",
    about: "White on a solid color: loudest in a feed",
    look: { ...ALL_ON, ...QUIET, layout: "alert", backdrop: "solid", accent: "red", showImports: false, headlineScale: 1 },
  },
  { label: "Solid Rate", about: "The rate change on a solid color", look: { ...ALL_ON, ...QUIET, layout: "rate", backdrop: "solid", accent: "cobalt", headlineScale: 1 } },
  {
    label: "Headline Only",
    about: "Just the news and the call to action",
    look: { ...ALL_ON, layout: "wire", backdrop: "glow", accent: undefined, showRate: false, showCountries: false, showHts: false, showDate: false, showImports: false, showProducts: false, headlineScale: 1.1 },
  },
]

const SHOWS: { key: keyof NewsProps & string; label: string }[] = [
  { key: "showStatus", label: "Where it stands" },
  { key: "showDek", label: "Summary" },
  { key: "showRate", label: "Rate" },
  { key: "showCountries", label: "Countries" },
  { key: "showHts", label: "HTS codes" },
  { key: "showDate", label: "Date" },
  { key: "showImports", label: "Imports at stake" },
  { key: "showProducts", label: "Products" },
  { key: "showCta", label: "Call to action" },
]

const TONES: { value: Tone; label: string; title: string }[] = [
  { value: "up", label: "Tariffs up", title: "Red" },
  { value: "down", label: "Tariffs down", title: "Green" },
  { value: "heads-up", label: "Heads up", title: "Amber" },
  { value: "brand", label: "Neutral news", title: "Cobalt" },
]

const countryOf = (code: string): PostCountry => {
  const iso = code.trim().toUpperCase()
  const c = Countries.find((x) => x.code === iso)
  return { code: iso, name: c?.name ?? iso, flag: c?.flag ?? "" }
}

export default function NewsEditor({ props, onProps }: { props: NewsProps; onProps: (props: NewsProps) => void }) {
  const set = (patch: Partial<NewsProps>) => onProps({ ...props, ...patch })
  const [countriesText, setCountriesText] = useState(props.countries.map((c) => c.code).join(", "))
  const theme = props.theme as Theme
  const inEffect = props.stage >= 4 || (!!props.effectiveOn && props.effectiveOn <= props.asOf)

  return (
    <div className="flex flex-col gap-3">
      <Presets presets={PRESETS} onPick={(look) => set(look)} onSave={() => saveLook(NEWS_LOOK_STORE, Object.fromEntries(LOOK_KEYS.map((k) => [k, props[k]])), "news")} />

      <Section title="Layout & Color" open>
        <div className="flex flex-wrap items-end gap-x-6 gap-y-3">
          <Group label="Layout">
            <Segmented<NewsLayout>
              value={props.layout ?? "wire"}
              onChange={(layout) => set({ layout })}
              options={[
                { value: "wire", label: "Wire", title: "Headline, summary and facts" },
                { value: "rate", label: "Big rate", title: "The rate change, huge" },
                { value: "alert", label: "Ask importers", title: "A question to importers, then a big call to action" },
              ]}
            />
          </Group>
          <BackdropPicker value={props.backdrop} onChange={(backdrop) => set({ backdrop })} />
          <ColorPicker theme={theme} tone={props.tone} value={props.accent} onChange={(accent) => set({ accent })} autoHint="Auto: follows the mood below" />
        </div>
        <div className="flex flex-wrap items-end gap-x-6 gap-y-3">
          <Group label="Mood (sets the Auto color)">
            <Segmented<Tone> value={props.tone} onChange={(tone) => set({ tone })} options={TONES} />
          </Group>
          <Slider
            label="Headline size"
            value={props.headlineScale ?? 1}
            min={0.7}
            max={1.4}
            step={0.05}
            onChange={(headlineScale) => set({ headlineScale })}
            shown={`${Math.round((props.headlineScale ?? 1) * 100)}%`}
          />
        </div>
      </Section>

      <Section title="Show" open>
        <ShowToggles props={props} shows={SHOWS} set={set} />
      </Section>

      <Section title="Words" open>
        <div className="grid grid-cols-2 gap-3">
          <Text label="Pill over the headline (empty hides it)" value={props.kicker ?? ""} onChange={(kicker) => set({ kicker })} placeholder="Rate hike" />
          <Text label="Question (Ask importers layout)" value={props.hook ?? ""} onChange={(hook) => set({ hook })} placeholder="Importing steel from Canada?" />
        </div>
        <Text label="Headline" value={props.headline} onChange={(headline) => set({ headline })} area />
        <Text label="Summary" value={props.dek ?? ""} onChange={(dek) => set({ dek })} area />
        <div className="grid grid-cols-2 gap-3">
          <Text label="Call to action" value={props.cta ?? "Is your HTS code affected? Check free"} onChange={(cta) => set({ cta })} />
          <Text label="Link shown" value={props.ctaUrl ?? "htshero.com"} onChange={(ctaUrl) => set({ ctaUrl })} />
          <Text label="Law" value={props.authority} onChange={(authority) => set({ authority })} />
          <Text label="Kind of action" value={props.kindLabel} onChange={(kindLabel) => set({ kindLabel })} />
          <Text label="Products" value={props.products ?? ""} onChange={(products) => set({ products })} />
          <Text label="Source line" value={props.source} onChange={(source) => set({ source })} />
        </div>
      </Section>

      <Section title="Figures">
        <div className="grid grid-cols-3 gap-3">
          <Text label="Rate before" value={props.rateBefore ?? ""} onChange={(rateBefore) => set({ rateBefore })} placeholder="25%" />
          <Text label="Rate after" value={props.rateAfter ?? ""} onChange={(rateAfter) => set({ rateAfter })} placeholder="50%" />
          <Text label="Rate applies to" value={props.rateNote ?? ""} onChange={(rateNote) => set({ rateNote })} placeholder="on steel from Canada" />
          <label className="flex flex-col gap-1.5">
            <span className="text-xs font-medium text-base-content/70 tracker:text-sm tracker:font-semibold tracker:text-base-content">Takes effect</span>
            <input type="date" className={`${inputCls} w-full`} value={props.effectiveOn ?? ""} onChange={(e) => set({ effectiveOn: e.target.value || undefined })} />
          </label>
          <label className="flex flex-col gap-1.5">
            <span className="text-xs font-medium text-base-content/70 tracker:text-sm tracker:font-semibold tracker:text-base-content">HTS codes named</span>
            <input
              type="number"
              min={0}
              className={`${inputCls} w-full`}
              value={props.htsCount ?? ""}
              onChange={(e) => set({ htsCount: e.target.value ? Number(e.target.value) : undefined })}
            />
          </label>
          <label className="flex flex-col gap-1.5">
            <span className="text-xs font-medium text-base-content/70 tracker:text-sm tracker:font-semibold tracker:text-base-content">Countries (ISO codes; empty = all)</span>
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
              placeholder="CA, MX"
            />
          </label>
        </div>
        <div className="flex flex-wrap items-end gap-x-6 gap-y-3">
          <Group label="Status">
            <Segmented<string>
              value={inEffect ? "in" : "announced"}
              onChange={(v) => set({ stage: v === "in" ? 4 : 0, ...(v === "announced" && props.effectiveOn && props.effectiveOn <= props.asOf ? { effectiveOn: undefined } : {}) })}
              options={[
                { value: "announced", label: "Announced" },
                { value: "in", label: "Now in effect" },
              ]}
            />
          </Group>
          <label className="flex flex-col gap-1.5">
            <span className="text-xs font-medium text-base-content/70 tracker:text-sm tracker:font-semibold tracker:text-base-content">As of</span>
            <input type="date" className={`${inputCls} w-44`} value={props.asOf} onChange={(e) => e.target.value && set({ asOf: e.target.value })} />
          </label>
        </div>
      </Section>
    </div>
  )
}
