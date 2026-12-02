"use client"

import { ReactNode } from "react"
import toast from "react-hot-toast"
import { accentColor, LAUNCH_COLORS, PALETTES, Theme, Tone, toneColor } from "@/social/brand"
import type { LaunchColor, PostBackdrop } from "@/social/types"
import { inputCls, Segmented, btn } from "../hts-revision-diff/ui"

// The parts every post editor with looks shares (AdCvdEditor, NewsEditor): one-click looks and a
// default look kept in this browser, backdrop and color pickers, the headline size, which parts
// show, and text fields.

// The look kept in this browser for new posts of one kind, if any
export const savedLook = <T,>(store: string): Partial<T> => {
  try {
    return JSON.parse(localStorage.getItem(store) ?? "{}") as Partial<T>
  } catch {
    return {}
  }
}

export const saveLook = (store: string, look: Record<string, unknown>, what: string) => {
  try {
    localStorage.setItem(store, JSON.stringify(look))
    toast.success(`New ${what} posts will start with this look`)
  } catch {
    toast.error("Couldn't save in this browser")
  }
}

// A labelled group that isn't a <label> (a label passes its clicks to its first button)
export const Group = ({ label, children, className = "" }: { label: ReactNode; children: ReactNode; className?: string }) => (
  <div className={`flex flex-col gap-1.5 ${className}`}>
    <span className="text-xs font-medium text-base-content/70 tracker:text-sm tracker:font-semibold tracker:text-base-content">{label}</span>
    {children}
  </div>
)

export const Section = ({ title, children, open }: { title: string; children: ReactNode; open?: boolean }) => (
  <details open={open} className="group rounded-lg border border-base-content/10 tracker:rounded-xl tracker:border-base-300">
    <summary className="flex cursor-pointer list-none items-center justify-between px-3 py-2 text-sm font-semibold">
      {title}
      <span className="text-base-content/40 transition group-open:rotate-90">›</span>
    </summary>
    <div className="flex flex-col gap-3 border-t border-base-content/10 px-3 py-3 tracker:border-base-300">{children}</div>
  </details>
)

export const Text = ({ label, value, onChange, area, placeholder }: { label: string; value: string; onChange: (v: string) => void; area?: boolean; placeholder?: string }) => (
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

export const Presets = <L,>({ presets, onPick, onSave }: { presets: { label: string; about: string; look: L }[]; onPick: (look: L) => void; onSave: () => void }) => (
  <Group label="Looks">
    <div className="flex flex-wrap gap-1.5">
      {presets.map((pr) => (
        <button key={pr.label} className={btn.xsSecondary} title={pr.about} onClick={() => onPick(pr.look)}>
          {pr.label}
        </button>
      ))}
      <span className="mx-1 w-px self-stretch bg-base-content/10" />
      <button className={btn.xsGhost} title="Start new posts of this kind with this look (kept in this browser)" onClick={onSave}>
        Save as my default
      </button>
    </div>
  </Group>
)

export const BackdropPicker = ({ value, onChange }: { value?: PostBackdrop; onChange: (b: PostBackdrop) => void }) => (
  <Group label="Backdrop">
    <Segmented<PostBackdrop>
      value={value ?? "plain"}
      onChange={onChange}
      options={[
        { value: "plain", label: "Plain" },
        { value: "glow", label: "Glow" },
        { value: "grid", label: "Grid" },
        { value: "solid", label: "Solid", title: "White type on a solid color" },
      ]}
    />
  </Group>
)

export const ColorPicker = ({ theme, tone, value, onChange, autoHint }: { theme: Theme; tone: Tone; value?: LaunchColor; onChange: (c?: LaunchColor) => void; autoHint: string }) => (
  <Group label="Color">
    <div className="flex gap-1.5">
      <button
        title={autoHint}
        aria-pressed={!value}
        onClick={() => onChange(undefined)}
        className={`flex h-7 items-center gap-1 rounded-full border-2 px-2 text-[11px] font-semibold transition ${!value ? "border-base-content ring-2 ring-base-content/20" : "border-base-content/15"}`}
      >
        <span className="h-3.5 w-3.5 rounded-full" style={{ background: toneColor(PALETTES[theme], tone) }} /> Auto
      </button>
      {LAUNCH_COLORS.map((c) => {
        const on = value === c.value
        return (
          <button
            key={c.value}
            title={c.label}
            aria-label={c.label}
            aria-pressed={on}
            onClick={() => onChange(c.value)}
            className={`h-7 w-7 rounded-full border-2 transition ${on ? "border-base-content ring-2 ring-base-content/20" : "border-transparent hover:scale-110"}`}
            style={{ background: accentColor(theme, c.value) }}
          />
        )
      })}
    </div>
  </Group>
)

export const Slider = ({ label, value, min, max, step, onChange, shown }: { label: string; value: number; min: number; max: number; step: number; onChange: (v: number) => void; shown: string }) => (
  <label className="flex items-center gap-3 text-sm">
    <span className="text-xs font-medium text-base-content/70">{label}</span>
    <input type="range" min={min} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))} className="range range-xs w-36" />
    <span className="w-10 text-xs text-base-content/50">{shown}</span>
  </label>
)

export const ShowToggles = <P extends object>({ props, shows, set }: { props: P; shows: { key: keyof P & string; label: string }[]; set: (patch: Partial<P>) => void }) => (
  <div className="grid grid-cols-2 gap-x-4 gap-y-2 sm:grid-cols-4">
    {shows.map((s) => (
      <label key={s.key} className="flex cursor-pointer items-center gap-2 text-sm">
        <input type="checkbox" className="toggle toggle-xs" checked={props[s.key] !== false} onChange={(e) => set({ [s.key]: e.target.checked } as Partial<P>)} />
        {s.label}
      </label>
    ))}
  </div>
)
