import { useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import { createGoal, isApiError, listGoals, listMemory } from './api'
import { useA } from './agentText'
import type { Goal } from './api'
import { Segmented, ToggleKeys } from './controls'
import { Modal } from './Modal'
import { toneOf, utcStamp } from './labels'
import { useT } from './i18n'
import { useRuntime } from './runtime'
import { describeError } from './errors'

type Props = {
  selected: Goal | null
  onSelected: (goal: Goal | null) => void
}

const STOP_PRESETS = ['Marketing emails', 'Newsletters', 'Profiling', 'Third-party sharing', 'SMS offers'] as const
const KEEP_PRESETS = ['Account access', 'Order receipts', 'Security notices', 'Invoices', 'Warranty mail'] as const
const SORTS = [{ id: 'newest', key: 'sort_newest' }, { id: 'oldest', key: 'sort_oldest' }, { id: 'company', key: 'sort_az' }] as const
type SortId = (typeof SORTS)[number]['id']

function lines(text: string) {
  return text.split('\n').map(x => x.trim()).filter(Boolean)
}
function toggleLine(text: string, item: string) {
  const current = lines(text)
  const next = current.includes(item) ? current.filter(x => x !== item) : [...current, item]
  return next.join('\n')
}

export function GoalScreen({ selected, onSelected }: Props) {
  const { t } = useT()
  const runtime = useRuntime()
  const canWrite = runtime.goalWrites
  const writeBlock = runtime.state.status === 'ready' ? (runtime.preview ? t('preview_form') : '') : t('caps_form_wait')
  const [goals, setGoals] = useState<Goal[]>([])
  const [loading, setLoading] = useState(true)
  const [nextOffset, setNextOffset] = useState(0)
  const [hasMore, setHasMore] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [needsUnlock, setNeedsUnlock] = useState(false)
  const [notice, setNotice] = useState('')
  const [stopText, setStopText] = useState('Marketing emails')
  const [keepText, setKeepText] = useState('Account access\nOrder receipts\nSecurity notices')
  const [fromMemory, setFromMemory] = useState(false)
  const { a } = useA()
  const [sort, setSort] = useState<SortId>('newest')
  const [filter, setFilter] = useState('')

  const shown = goals
    .filter(goal => goal.company.toLowerCase().includes(filter.trim().toLowerCase()))
    .sort((a, b) => sort === 'company'
      ? a.company.localeCompare(b.company)
      : sort === 'oldest' ? a.created_at.localeCompare(b.created_at) : b.created_at.localeCompare(a.created_at))

  async function refresh(append = false) {
    setLoading(true)
    setError('')
    setNeedsUnlock(false)
    try {
      const items = await listGoals(undefined, append ? nextOffset : 0)
      setGoals(previous => append ? [...new Map([...previous, ...items].map(goal => [goal.id, goal])).values()] : items)
      setNextOffset(previous => append ? previous + items.length : items.length)
      setHasMore(items.length === 50)
    }
    catch (problem) {
      setError(describeError(t, problem, 'read') || t('err_load'))
      setNeedsUnlock(isApiError(problem) && problem.status === 401)
    }
    finally { setLoading(false) }
  }
  useEffect(() => { void refresh() }, [])
  /* Defaults come from the remembered preference, if the user has not forgotten it in Memory. */
  useEffect(() => {
    const controller = new AbortController()
    listMemory(controller.signal).then(items => {
      const found = items.find(item => item.kind === 'preference' && item.data?.type === 'default_scopes')
      const stop = found?.data?.stop, keep = found?.data?.keep
      if (Array.isArray(stop) && Array.isArray(keep) && stop.length && keep.length) {
        setStopText(stop.join('\n'))
        setKeepText(keep.join('\n'))
        setFromMemory(true)
      }
    }).catch(() => { /* No memory available: keep built-in defaults. */ })
    return () => controller.abort()
  }, [])

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!canWrite || loading || saving) return
    const form = event.currentTarget
    const fields = new FormData(form)
    setSaving(true)
    setError('')
    setNeedsUnlock(false)
    setNotice('')
    try {
      const goal = await createGoal({
        company: String(fields.get('company')),
        account_ref: String(fields.get('account')),
        stop_scope: String(fields.get('stop')).split('\n').map(x => x.trim()).filter(Boolean),
        preserve_scope: String(fields.get('preserve')).split('\n').map(x => x.trim()).filter(Boolean),
        allowed_sources: fields.get('manual') ? ['manual_import'] : [],
      })
      setGoals(previous => [goal, ...previous])
      setNextOffset(previous => previous + 1)
      onSelected(null)
      setNotice(t('notice_saved'))
    } catch (problem) {
      setError(describeError(t, problem, 'goal') || t('err_save'))
      setNeedsUnlock(isApiError(problem) && problem.status === 401)
    } finally { setSaving(false) }
  }

  async function saveCopy() {
    if (!selected || !canWrite || loading || saving) return
    setSaving(true)
    setError('')
    setNeedsUnlock(false)
    setNotice('')
    try {
      const goal = await createGoal({
        company: selected.company,
        account_ref: selected.account_ref,
        stop_scope: selected.stop_scope,
        preserve_scope: selected.preserve_scope,
        allowed_sources: selected.allowed_sources,
      })
      setGoals(previous => [goal, ...previous])
      setNextOffset(previous => previous + 1)
      onSelected(null)
      setNotice(t('notice_copy'))
    } catch (problem) {
      setError(describeError(t, problem, 'goal') || t('err_save'))
      setNeedsUnlock(isApiError(problem) && problem.status === 401)
    } finally { setSaving(false) }
  }

  const active = runtime.active
  /* Import is the normal case; only its absence is worth a badge. */
  const sourceChip = (goal: Goal) => goal.allowed_sources.includes('manual_import') ? null : <span className="chip chip-unknown">{t('import_not_allowed')}</span>

  return <div className="stack">
    <div className="workspace">
    <section className="panel list-panel" aria-busy={loading}>
      <div className="section-head"><h2>{t('your_goals')}</h2><span className="chip chip-mono">{loading ? '…' : goals.length}</span><button type="button" className="secondary" onClick={() => void refresh()} disabled={loading || saving}>{t('refresh')}</button></div>
      {notice && <p role="status" className="notice">{notice}</p>}
      {runtime.preview ? <p className="hint">{t('goals_preview_note')}</p> : hasMore && <p className="hint">{t('goal_window')}</p>}
      {/* Sorting and filtering only earn their row once the list is long enough to need them. */}
      {goals.length > 5 && <div className="list-tools">
        <Segmented items={SORTS.map(item => ({ id: item.id, label: t(item.key) }))} value={sort} onChange={setSort} label={t('aria_sort')} />
        <label className="filter"><span className="sr-only">{t('filter_label')}</span><input type="search" value={filter} onChange={event => setFilter(event.target.value)} placeholder={t('filter_placeholder')} /></label>
      </div>}
      <div className="goal-list">
      {loading && <p role="status">{t('loading_goals')}</p>}
      {goals.length === 0 ? (!loading && <p>{t('no_goals')}</p>) : shown.length === 0 ? <p>{t('no_match')}</p> : shown.map(goal => <article
        key={goal.id}
        className={active?.id === goal.id || selected?.id === goal.id ? 'index-card goal-row selected' : 'index-card goal-row'}
        aria-current={active?.id === goal.id ? 'true' : undefined}
        onClick={() => onSelected(goal)}
      >
        {/* A two-line preview. The whole row opens the details; the chevron is the same action for keyboards. */}
        <span className={`case-avatar ${toneOf(goal.company)}`} aria-hidden="true">{goal.company.slice(0, 1).toUpperCase()}</span>
        <div className="goal-row-text">
          <div className="goal-row-title"><h3>{goal.company}</h3>{active?.id === goal.id ? <span className="chip chip-explicit">{t('in_use')}</span> : sourceChip(goal)}</div>
          <p className="meta goal-preview"><b className="stop-label">{t('stop')}</b>{goal.stop_scope.join(', ')}<b className="keep-label">{t('keep')}</b>{goal.preserve_scope.join(', ')}</p>
        </div>
        <button type="button" className="secondary" aria-pressed={active?.id === goal.id} onClick={event => { event.stopPropagation(); runtime.setActive(goal) }}>{t('use_goal')}</button>
        <button type="button" className="secondary plain disclosure" aria-label={t('inspect')} onClick={event => { event.stopPropagation(); onSelected(goal) }}><span aria-hidden="true">›</span></button>
      </article>)}
      </div>
      {hasMore && !runtime.preview && <button type="button" className="secondary" disabled={loading || saving} onClick={() => void refresh(true)}>{t('load_more_goals')}</button>}
    </section>
    <section className="panel">
      <div className="section-head"><h2>{t('create_goal')}</h2></div>
      {writeBlock && <p className="callout">{writeBlock}</p>}
      <form onSubmit={save} className="goal-form">
        <fieldset disabled={!canWrite}>
        <div className="form-pair">
          <label>{t('company')}<input name="company" defaultValue="Example Shop" required maxLength={500} /></label>
          <label>{t('account_ref')}<input name="account" defaultValue="synthetic-account" required maxLength={500} /></label>
        </div>
        {/* Question, then its options in one aligned grid, then the stored list those options edit. */}
        <div className="scopes">
          <div className="scope-col stop">
            <label className="scope-title" htmlFor="goal-stop">{t('what_stop')}</label>
            <ToggleKeys label={t('stop_presets')} items={STOP_PRESETS} active={lines(stopText)} onToggle={item => setStopText(toggleLine(stopText, item))} />
            <textarea id="goal-stop" name="stop" rows={3} value={stopText} onChange={event => setStopText(event.target.value)} required />
          </div>
          <div className="scope-col keep">
            <label className="scope-title" htmlFor="goal-keep">{t('what_keep')}</label>
            <ToggleKeys label={t('keep_presets')} items={KEEP_PRESETS} active={lines(keepText)} onToggle={item => setKeepText(toggleLine(keepText, item))} />
            <textarea id="goal-keep" name="preserve" rows={3} value={keepText} onChange={event => setKeepText(event.target.value)} required />
          </div>
        </div>
        <p className="hint">{t('scope_hint')}{fromMemory ? ` ${a('prefilled_memory')}` : ''}</p>
        <label className="switch">
          <input name="manual" type="checkbox" />
          <span>{t('manual_switch')}<span className="hint switch-note">{t('manual_hint')}</span></span>
        </label>
        </fieldset>
        <button disabled={saving || loading || !canWrite}>{saving ? t('saving') : t('save_goal')}</button>
      </form>
    </section>
    </div>
    <Modal open={!!selected} title={t('inspect_title')} onClose={() => onSelected(null)}>
      {selected && <>
        {error && <p role="alert" className="error">{error} {needsUnlock && <a href="/local/unlock">{t('unlock_link')}</a>}</p>}
        <div className="card-head goal-detail-head">
          <span className={`case-avatar ${toneOf(selected.company)}`} aria-hidden="true">{selected.company.slice(0, 1).toUpperCase()}</span>
          <span className="overview-name"><strong>{selected.company}</strong><small>{selected.account_ref} · v{selected.version}</small></span>
          {active?.id === selected.id && <span className="chip chip-explicit">{t('in_use')}</span>}
        </div>
        <dl className="spec">
          <div><dt className="stop-label">{t('stop')}</dt><dd>{selected.stop_scope.map(item => <span key={item} className="chip chip-stop">{item}</span>)}</dd></div>
          <div><dt className="keep-label">{t('keep')}</dt><dd>{selected.preserve_scope.map(item => <span key={item} className="chip chip-keep">{item}</span>)}</dd></div>
          <div><dt>{t('sources')}</dt><dd>{selected.allowed_sources.length === 0 ? <span className="chip chip-unknown">{t('none_allowed')}</span> : selected.allowed_sources.map(item => <span key={item} className="chip chip-mono">{item.replaceAll('_', ' ')}</span>)}</dd></div>
          <div><dt>{t('created')}</dt><dd>{utcStamp(selected.created_at)}</dd></div>
        </dl>
        <p className="hint">{t('inspect_callout')}</p>
        {writeBlock && <p className="hint">{writeBlock}</p>}
        <div className="actions">
          <button type="button" onClick={() => { runtime.setActive(selected); onSelected(null) }}>{t('use_this_goal')}</button>
          <button type="button" className="secondary" disabled={saving || loading || !canWrite} onClick={() => void saveCopy()}>{saving ? t('saving') : t('save_as_new')}</button>
          <button type="button" className="secondary" onClick={() => onSelected(null)}>{t('new_goal')}</button>
        </div>
      </>}
    </Modal>
    <Modal open={!selected && !!error} title={t('request_failed')} onClose={() => setError('')}>
      <p role="alert" className="error">{error} {needsUnlock && <a href="/local/unlock">{t('unlock_link')}</a>}</p>
    </Modal>
  </div>
}
