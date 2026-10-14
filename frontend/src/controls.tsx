import { useId, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react'

export type Item<T extends string> = { id: T; label: string }

function indexOf<T extends string>(items: readonly Item<T>[], value: T) {
  const found = items.findIndex(item => item.id === value)
  return found < 0 ? 0 : found
}

export type ReadoutItem<T extends string> = Item<T> & { meta?: string }

function Readout({ label, value, meta }: { label: string; value: string; meta?: string }) {
  return <div className="readout">
    <span className="readout-label">{label}</span>
    <span className="readout-value">{value}</span>
    {meta && <span className="readout-meta">{meta}</span>}
  </div>
}

export function StepperSelect<T extends string>({
  items, value, onChange, caption, readoutLabel,
}: {
  items: readonly ReadoutItem<T>[]
  value: T
  onChange: (id: T) => void
  caption: string
  readoutLabel: string
}) {
  const index = indexOf(items, value)
  const current = items[index]
  return <div className="stepper">
    <div className="module-head">
      <span className="engraved">{caption}</span>
      <span className="module-index">{index + 1} / {items.length}</span>
    </div>
    <Readout label={readoutLabel} value={current?.label ?? '—'} meta={current?.meta} />
    <div className="stepper-row">
      <button type="button" className="secondary" disabled={index <= 0} onClick={() => onChange(items[index - 1]!.id)} aria-label={`${caption} previous`}><Chevron dir="left" /></button>
      <span className="stepper-dots" aria-hidden="true">{items.map((item, at) => <i key={item.id} className={at === index ? 'on' : ''} />)}</span>
      <button type="button" className="secondary" disabled={index >= items.length - 1} onClick={() => onChange(items[index + 1]!.id)} aria-label={`${caption} next`}><Chevron dir="right" /></button>
    </div>
  </div>
}

function Chevron({ dir }: { dir: 'left' | 'right' }) {
  return <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d={dir === 'left' ? 'M14.5 6 8.5 12l6 6' : 'm9.5 6 6 6-6 6'} />
  </svg>
}

export function PaddleSelect<T extends string>({
  items, value, onChange, caption, readoutLabel,
}: {
  items: readonly ReadoutItem<T>[]
  value: T
  onChange: (id: T) => void
  caption: string
  readoutLabel: string
}) {
  const current = items[indexOf(items, value)]
  return <div className="paddle">
    <div className="module-head">
      <span className="engraved">{caption}</span>
      <span className="module-index">{items.length} plans</span>
    </div>
    <Readout label={readoutLabel} value={current?.label ?? '—'} meta={current?.meta} />
    <Segmented items={items} value={value} onChange={onChange} label={caption} />
  </div>
}

export function LedRail<T extends string>({ items, value }: { items: readonly Item<T>[]; value: T }) {
  return <div className="led-rail" aria-hidden="true">
    {items.map(item => <span key={item.id} className={item.id === value ? 'on' : ''} title={item.label} />)}
  </div>
}

/* Detented slider: sunken track, raised knob, one tick per item. */
export function Slider<T extends string>({
  items, value, onChange, caption, readoutLabel,
}: {
  items: readonly ReadoutItem<T>[]
  value: T
  onChange: (id: T) => void
  caption: string
  readoutLabel: string
}) {
  const index = indexOf(items, value)
  const current = items[index]
  const percent = items.length > 1 ? (index / (items.length - 1)) * 100 : 0
  return <div className="slider">
    <div className="module-head">
      <span className="engraved">{caption}</span>
      <span className="module-index">{index + 1} / {items.length}</span>
    </div>
    <Readout label={readoutLabel} value={current?.label ?? '—'} meta={current?.meta} />
    <div className="slider-track" style={{ '--pos': `${percent}%` } as CSSProperties}>
      <input
        type="range"
        min={0}
        max={Math.max(0, items.length - 1)}
        step={1}
        value={index}
        aria-label={caption}
        aria-valuetext={current?.label}
        onChange={event => onChange(items[Number(event.target.value)]!.id)}
      />
      <div className="slider-ticks" aria-hidden="true">
        {items.map((item, at) => <span key={item.id} className={at === index ? 'on' : at < index ? 'past' : ''}>{item.label}</span>)}
      </div>
    </div>
  </div>
}

/* Toggle keys: raised when off, sunken and tinted when on. */
export function ToggleKeys({ items, active, onToggle, label }: {
  items: readonly string[]
  active: readonly string[]
  onToggle: (item: string) => void
  label: string
}) {
  return <div className="keys" role="group" aria-label={label}>
    {items.map(item => <button
      type="button"
      key={item}
      className="secondary key"
      aria-pressed={active.includes(item)}
      onClick={() => onToggle(item)}
    >{item}</button>)}
  </div>
}

/* Rotary knob: a raised disc with a pointer; the range input underneath takes drag and keyboard. */
export function Knob({ value, min, max, onChange, label, tint }: {
  value: number
  min: number
  max: number
  onChange: (value: number) => void
  label: string
  tint?: string
}) {
  const deg = -135 + ((value - min) / Math.max(1, max - min)) * 270
  return <div className="knob" style={{ '--deg': `${deg}deg`, '--tint': tint ?? 'var(--accent)' } as CSSProperties}>
    <span className="knob-face" aria-hidden="true"><i /></span>
    <input type="range" min={min} max={max} step={1} value={value} aria-label={label} onChange={event => onChange(Number(event.target.value))} />
  </div>
}

/* Bench switch: one segment pair choosing the real local API workbench or the labeled synthetic fixture. */
export function BenchSwitch<T extends 'live' | 'demo'>({ value, onChange, caption, labels }: {
  value: T
  onChange: (value: T) => void
  caption: string
  labels: { live: string; demo: string }
}) {
  return <div className="bench">
    <Segmented className="state-switch" items={[{ id: 'live' as T, label: labels.live }, { id: 'demo' as T, label: labels.demo }]} value={value} onChange={onChange} label={caption} />
  </div>
}

/* Demo strip: one lamp, one headline, a live-goal tag, and a Details key that unfolds the long text. */
export function DemoStrip({ headline, details, live, labels }: { headline: string; details: readonly string[]; live: string; labels: { details: string; hide: string } }) {
  const [open, setOpen] = useState(false)
  const id = useId()
  return <div className="demo-strip">
    <div className="demo-strip-row">
      <span className="lamp amber" aria-hidden="true" />
      <span className="demo-strip-title">{headline}</span>
      <span className="chip chip-unknown">{live}</span>
      <button type="button" className="secondary key" aria-expanded={open} aria-controls={id} onClick={() => setOpen(value => !value)}>{open ? labels.hide : labels.details}</button>
    </div>
    <div id={id} className="demo-strip-body" hidden={!open}>
      {details.map(line => <p key={line} className="hint">{line}</p>)}
    </div>
  </div>
}

export function Fold({ title, open, onOpen, children, className }: {
  title: string; open: boolean; onOpen: (open: boolean) => void; children: ReactNode; className?: string
}) {
  const id = useId()
  return <section className={className ? `fold ${className}` : 'fold'}>
    <h2>
      <button type="button" className="fold-toggle" aria-expanded={open} aria-controls={id} onClick={() => onOpen(!open)}>{title}</button>
    </h2>
    <div id={id} hidden={!open}>{children}</div>
  </section>
}

export type StepItem<T extends string> = Item<T> & { status: string; tone: 'none' | 'info' | 'warn' | 'done' }

/* Numbered step tabs: one panel is shown at a time, arrow keys move between steps, each tab carries its recorded status. */
export function StepTabs<T extends string>({ items, value, onChange, label }: {
  items: readonly StepItem<T>[]
  value: T
  onChange: (id: T) => void
  label: string
}) {
  function onKey(event: KeyboardEvent<HTMLDivElement>) {
    const at = indexOf(items, value)
    const next = event.key === 'ArrowRight' ? at + 1 : event.key === 'ArrowLeft' ? at - 1 : event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : -1
    const item = items[next]
    if (!item) return
    event.preventDefault()
    onChange(item.id)
    document.getElementById(`step-tab-${item.id}`)?.focus()
  }
  return <div className="case-steps" role="tablist" aria-label={label} onKeyDown={onKey}>
    {items.map((item, at) => <button
      type="button"
      key={item.id}
      id={`step-tab-${item.id}`}
      role="tab"
      className="step-tab"
      aria-selected={item.id === value}
      aria-controls={item.id}
      tabIndex={item.id === value ? 0 : -1}
      onClick={() => onChange(item.id)}
    >
      <span className="step-number" aria-hidden="true">{at + 1}</span>
      <span className="step-text"><span className="step-label">{item.label}</span>{item.status && <span className={`step-status step-${item.tone}`}>{item.status}</span>}</span>
    </button>)}
  </div>
}

export type SegmentItem<T extends string> = Item<T> & { lang?: string }

/* Radio group drawn as a segmented track: arrow keys move the choice and Tab stops on it once. */
export function Segmented<T extends string>({ items, value, onChange, label, className = 'paddle-row' }: {
  items: readonly SegmentItem<T>[]
  value: T
  onChange: (id: T) => void
  label: string
  className?: string
}) {
  const current = items.findIndex(item => item.id === value)
  function onKey(event: KeyboardEvent<HTMLDivElement>) {
    const step = ['ArrowRight', 'ArrowDown'].includes(event.key) ? 1 : ['ArrowLeft', 'ArrowUp'].includes(event.key) ? -1 : 0
    const item = step ? items[Math.max(0, current) + step] : undefined
    if (!item) return
    event.preventDefault()
    onChange(item.id)
    event.currentTarget.querySelectorAll<HTMLElement>('[role=radio]')[Math.max(0, current) + step]?.focus()
  }
  return <div className={className} role="radiogroup" aria-label={label} onKeyDown={onKey}>
    {items.map((item, at) => <button
      type="button"
      key={item.id}
      className="secondary"
      role="radio"
      aria-checked={item.id === value}
      tabIndex={at === Math.max(0, current) ? 0 : -1}
      lang={item.lang}
      onClick={() => onChange(item.id)}
    >{item.label}</button>)}
  </div>
}
