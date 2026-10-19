import { useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import { createGoal, isApiError, listGoals, listMemory } from './api'
import type { Goal } from './api'
import { useA } from './agentText'
import { describeError } from './errors'
import { useT } from './i18n'
import { useRuntime } from './runtime'

/* Props kept for the shell; the inspect dialog was removed in the redesign. */
type Props = { selected: Goal | null; onSelected: (goal: Goal | null) => void }

const STOP_PRESETS = ['Marketing emails', 'Newsletters', 'Profiling', 'Third-party sharing', 'SMS offers']
const KEEP_PRESETS = ['Account access', 'Order receipts', 'Security notices', 'Invoices', 'Warranty mail']

function Chips({ label, tone, presets, value, onChange }: {
  label: string; tone: 'stop' | 'keep'; presets: string[]; value: string[]; onChange: (next: string[]) => void
}) {
  const { a } = useA()
  const [extra, setExtra] = useState('')
  const options = [...new Set([...presets, ...value])]
  const add = () => { const item = extra.trim(); if (item && !value.includes(item)) onChange([...value, item]); setExtra('') }
  return <fieldset className={`pick pick-${tone}`}>
    <legend>{label}</legend>
    <div className="pick-chips">
      {options.map(item => <button key={item} type="button" className="pick-chip" aria-pressed={value.includes(item)}
        onClick={() => onChange(value.includes(item) ? value.filter(x => x !== item) : [...value, item])}>{item}</button>)}
      <span className="pick-add">
        <input value={extra} onChange={event => setExtra(event.target.value)} maxLength={120} placeholder={a('add_own')}
          aria-label={`${label}: ${a('add_own')}`} onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); add() } }} />
        {extra.trim() && <button type="button" className="small" onClick={add}>{a('add')}</button>}
      </span>
    </div>
  </fieldset>
}

export function GoalScreen(_: Props) {
  const { t } = useT()
  const { a } = useA()
  const runtime = useRuntime()
  const canWrite = runtime.goalWrites
  const [goals, setGoals] = useState<Goal[]>([])
  const [loading, setLoading] = useState(true)
  const [nextOffset, setNextOffset] = useState(0)
  const [hasMore, setHasMore] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [needsUnlock, setNeedsUnlock] = useState(false)
  const [notice, setNotice] = useState('')
  const [company, setCompany] = useState('')
  const [stop, setStop] = useState<string[]>(['Marketing emails'])
  const [keep, setKeep] = useState<string[]>(['Account access', 'Order receipts', 'Security notices'])
  const [fromMemory, setFromMemory] = useState(false)
  const active = runtime.active

  async function refresh(append = false) {
    setLoading(true)
    setError('')
    try {
      const items = await listGoals(undefined, append ? nextOffset : 0)
      setGoals(previous => append ? [...new Map([...previous, ...items].map(goal => [goal.id, goal])).values()] : items)
      setNextOffset(previous => append ? previous + items.length : items.length)
      setHasMore(items.length === 50)
    } catch (problem) {
      setError(describeError(t, problem, 'read') || t('err_load'))
      setNeedsUnlock(isApiError(problem) && problem.status === 401)
    } finally { setLoading(false) }
  }
  useEffect(() => { void refresh() }, [])
  /* Defaults come from the remembered preference, if the user has not forgotten it in Memory. */
  useEffect(() => {
    const controller = new AbortController()
    listMemory(controller.signal).then(items => {
      const found = items.find(item => item.kind === 'preference' && item.data?.type === 'default_scopes')
      const s = found?.data?.stop, k = found?.data?.keep
      if (Array.isArray(s) && Array.isArray(k) && s.length && k.length) { setStop(s as string[]); setKeep(k as string[]); setFromMemory(true) }
    }).catch(() => { /* built-in defaults */ })
    return () => controller.abort()
  }, [])

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!canWrite || saving || !company.trim() || !stop.length || !keep.length) return
    setSaving(true)
    setError('')
    setNotice('')
    try {
      const goal = await createGoal({ company: company.trim(), account_ref: 'you', stop_scope: stop, preserve_scope: keep,
        allowed_sources: ['manual_import'] })
      setGoals(previous => [goal, ...previous])
      setNextOffset(previous => previous + 1)
      setCompany('')
      setNotice(a('saved'))
    } catch (problem) {
      setError(describeError(t, problem, 'goal') || t('err_save'))
      setNeedsUnlock(isApiError(problem) && problem.status === 401)
    } finally { setSaving(false) }
  }

  return <div className="goals">
    <section aria-busy={loading} aria-label={a('goals_title')}>
      {loading && goals.length === 0 && <p className="quiet" role="status">{a('loading')}</p>}
      {!loading && goals.length === 0 && <p className="quiet">{a('no_goals')}</p>}
      <div className="goal-list">{goals.map(goal => <article key={goal.id} className={`goal-row${active?.id === goal.id ? ' on' : ''}`}
        aria-current={active?.id === goal.id ? 'true' : undefined}>
        <div className="goal-row-text">
          <h3>{goal.company}</h3>
          <p>{goal.stop_scope.join(', ')}</p>
        </div>
        <button type="button" className={active?.id === goal.id ? 'small' : 'secondary small'} aria-pressed={active?.id === goal.id}
          onClick={() => runtime.setActive(goal)}>{active?.id === goal.id ? a('in_use') : t('use_goal')}</button>
      </article>)}</div>
      {hasMore && <button type="button" className="secondary small" disabled={loading} onClick={() => void refresh(true)}>{t('load_more_goals')}</button>}
      {notice && <p role="status" className="quiet">{notice}</p>}
    </section>

    <form className="new-goal" onSubmit={save} aria-label={a('new_goal')}>
      <h2 className="section-title">{a('new_goal')}</h2>
      {runtime.preview && <p className="callout">{t('preview_form')}</p>}
      <label className="sr-only" htmlFor="goal-company">{t('company')}</label>
      <input id="goal-company" className="big-input" value={company} onChange={event => setCompany(event.target.value)}
        placeholder={a('demo_placeholder')} required maxLength={500} disabled={!canWrite} />
      <Chips label={a('stop_label')} tone="stop" presets={STOP_PRESETS} value={stop} onChange={setStop} />
      <Chips label={a('keep_label')} tone="keep" presets={KEEP_PRESETS} value={keep} onChange={setKeep} />
      {fromMemory && <p className="quiet">{a('prefilled_memory')}</p>}
      <button type="submit" className="wide" disabled={saving || !canWrite || !company.trim() || !stop.length || !keep.length}>
        {saving ? t('saving') : a('save_goal')}
      </button>
      {error && <p role="alert" className="error">{error} {needsUnlock && <a href="/local/unlock">{t('unlock_link')}</a>}</p>}
    </form>
  </div>
}
