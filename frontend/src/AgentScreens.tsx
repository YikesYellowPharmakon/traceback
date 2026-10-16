import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  approveDraft, createCheck, createGoal, createGrant, createMemory, deleteMemory, exportDraft, getDraft, isApiError,
  listActivity, listEvidence, listGoalActivity, listGoals, listGrants, listMemory, listSkills, resolveEvent,
  retryStep, revokeGrant, runAgent, startSimulation, updateMemory, verifyContact,
  type AgentEvent, type DraftDetail, type EvidenceDetail, type Goal, type MemoryItem, type SkillInfo, type StandingGrant,
} from './api'
import { useA } from './agentText'
import { Modal } from './Modal'
import { toneOf } from './labels'
import { useRuntime } from './runtime'

const PURPOSES = ['analyze', 'public_company_search', 'select_contact', 'draft_followup'] as const
const LAST_SEEN_KEY = 'traceback.last-seen'

/* ---------- shared helpers ---------- */

function usePolling<T>(load: (signal: AbortSignal) => Promise<T>, deps: unknown[], every = 3000) {
  const [data, setData] = useState<T | null>(null)
  const [failed, setFailed] = useState(false)
  const [tick, setTick] = useState(0)
  const loadRef = useRef(load)
  loadRef.current = load
  useEffect(() => {
    const controller = new AbortController()
    let timer = 0
    const run = () => {
      loadRef.current(controller.signal)
        .then(value => { if (!controller.signal.aborted) { setData(value); setFailed(false) } })
        .catch(() => { if (!controller.signal.aborted) setFailed(true) })
        .finally(() => { if (!controller.signal.aborted && every > 0) timer = window.setTimeout(run, every) })
    }
    run()
    return () => { controller.abort(); window.clearTimeout(timer) }
  }, [...deps, tick])
  return { data, failed, refresh: useCallback(() => setTick(n => n + 1), []) }
}

function ago(iso: string, now: number, a: ReturnType<typeof useA>['a']): string {
  const seconds = Math.max(0, Math.round((now - Date.parse(iso)) / 1000))
  if (seconds < 45) return a('just_now')
  if (seconds < 3600) return a('min_ago', { n: String(Math.round(seconds / 60)) })
  if (seconds < 86400) return a('hours_ago', { n: String(Math.round(seconds / 3600)) })
  return new Date(iso).toLocaleDateString()
}

function useNow(every = 30_000) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => { const timer = window.setInterval(() => setNow(Date.now()), every); return () => window.clearInterval(timer) }, [every])
  return now
}

function errorText(problem: unknown, a: ReturnType<typeof useA>['a']): string {
  if (isApiError(problem)) {
    if (problem.uncertain) return a('err_uncertain')
    if (problem.status === 401) return a('err_locked')
    return a('err_code', { code: problem.detail ?? String(problem.status) })
  }
  return a('err_generic')
}

const KIND_TONE: Record<AgentEvent['kind'], string> = {
  message: 'neutral', commitment: 'info', classified: 'neutral', finding: 'stop', no_conflict: 'keep',
  needs_review: 'warn', contact_candidate: 'warn', draft_ready: 'info', deadline: 'info', paused: 'warn',
  error: 'stop', grant: 'neutral',
}

function SkillChip({ skill }: { skill?: string | null }) {
  const { a } = useA()
  if (!skill) return null
  const local = skill === 'compare_commitment' || skill === 'response_deadline'
  return <span className="ag-skill">{local ? a('skill_local') : skill === 'find_official_contact' ? 'Tavily + Nemotron' : 'Nemotron'} · {skill}</span>
}

function EventRow({ event, company, now }: { event: AgentEvent; company?: string; now: number }) {
  const { a } = useA()
  const quotes = Array.isArray(event.data?.quotes) ? (event.data.quotes as string[]) : []
  return <li className={`ag-event ag-tone-${KIND_TONE[event.kind]}`}>
    <span className="ag-dot" aria-hidden="true" />
    <div className="ag-event-body">
      <div className="ag-event-head">
        <span className="ag-kind">{a(`kind_${event.kind}`)}</span>
        {company && <span className="ag-company">{company}</span>}
        <time dateTime={event.created_at}>{ago(event.created_at, now, a)}</time>
      </div>
      <strong>{event.title}</strong>
      <p>{event.detail}</p>
      {quotes.length > 0 && <blockquote className="ag-quote">“{quotes[0]}”</blockquote>}
      <SkillChip skill={event.skill} />
    </div>
  </li>
}

/* ---------- needs-you actions ---------- */

function DraftReview({ event, onDone }: { event: AgentEvent; onDone: () => void }) {
  const { a } = useA()
  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState<DraftDetail | null>(null)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  useEffect(() => {
    if (!open || !event.draft_id) return
    const controller = new AbortController()
    getDraft(event.goal_id, event.draft_id, controller.signal).then(setDraft).catch(problem => setMessage(errorText(problem, a)))
    return () => controller.abort()
  }, [open, event.goal_id, event.draft_id])
  async function approveAndExport() {
    if (!draft) return
    setBusy(true)
    setMessage('')
    try {
      const approved = draft.status === 'draft'
        ? await approveDraft(event.goal_id, draft.id, { version: draft.version, content_sha256: draft.content_sha256 }) : draft
      setDraft(approved)
      const file = await exportDraft(event.goal_id, approved.id)
      const url = URL.createObjectURL(new Blob([file.body], { type: 'text/plain' }))
      const link = document.createElement('a')
      link.href = url
      link.download = file.filename
      link.click()
      URL.revokeObjectURL(url)
      setMessage(a('draft_exported'))
      onDone()
    } catch (problem) { setMessage(errorText(problem, a)) } finally { setBusy(false) }
  }
  return <>
    <button type="button" onClick={() => setOpen(true)}>{a('review_draft')}</button>
    <Modal open={open} title={a('draft_title')} onClose={() => setOpen(false)}>
      {!draft ? <p className="hint">{message || a('loading')}</p> : <div className="ag-draft">
        <dl className="ag-facts">
          <div><dt>{a('draft_to')}</dt><dd className="mono">{draft.recipient_url}</dd></div>
          <div><dt>{a('draft_written_by')}</dt><dd>{draft.generated_by === 'nemotron' ? a('draft_by_nemotron') : a('draft_by_template')}</dd></div>
        </dl>
        <pre className="ag-draft-body">{draft.body}</pre>
        <p className="hint">{a('draft_note')}</p>
        <div className="actions">
          <button type="button" disabled={busy || draft.status === 'exported'} onClick={() => void approveAndExport()}>
            {draft.status === 'draft' ? a('approve_export') : a('export_again')}
          </button>
        </div>
        {message && <p className="hint" role="status">{message}</p>}
      </div>}
    </Modal>
  </>
}

function NeedsYouCard({ event, company, onChanged }: { event: AgentEvent; company?: string; onChanged: () => void }) {
  const { a } = useA()
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const data = event.data as Record<string, unknown>
  async function act(work: () => Promise<unknown>) {
    setBusy(true)
    setMessage('')
    try { await work(); onChanged() } catch (problem) { setMessage(errorText(problem, a)) } finally { setBusy(false) }
  }
  const dismiss = () => act(() => resolveEvent(event.goal_id, event.id))
  const results = Array.isArray(data.results) ? (data.results as { url: string; title: string }[]) : []
  let body: ReactNode = null
  if (event.kind === 'contact_candidate' && data.found) {
    body = <>
      <p className="ag-url mono">{String(data.url)}</p>
      <p className="hint">{a('contact_confirm_note')}</p>
      <div className="actions">
        <button type="button" disabled={busy} onClick={() => void act(() => verifyContact(event.goal_id, {
          search_plan_id: String(data.search_plan_id), url: String(data.url), official_domain: String(data.official_domain),
          user_confirmed_official: true,
        }))}>{a('contact_confirm')}</button>
        <button type="button" className="secondary" disabled={busy} onClick={() => void dismiss()}>{a('not_this')}</button>
      </div>
    </>
  } else if (event.kind === 'contact_candidate') {
    body = <ul className="ag-results">{results.map(result => {
      let host = ''
      try { host = new URL(result.url).hostname.replace(/^www\./, '') } catch { /* skip malformed */ }
      return <li key={result.url}><span><strong>{result.title}</strong><span className="mono">{result.url}</span></span>
        <button type="button" className="secondary" disabled={busy || !host} onClick={() => void act(() => verifyContact(event.goal_id, {
          search_plan_id: String(data.search_plan_id), url: result.url, official_domain: host, user_confirmed_official: true,
        }))}>{a('use_this')}</button></li>
    })}</ul>
  } else if (event.kind === 'draft_ready') {
    body = <div className="actions"><DraftReview event={event} onDone={onChanged} /></div>
  } else if (event.kind === 'needs_review') {
    body = <div className="actions">
      <button type="button" disabled={busy} onClick={() => void act(() => createCheck(event.goal_id, {
        plan_id: String(data.plan_id), commitment_ref: 'clip-1', observation_ref: 'clip-2',
        same_account_confirmed: true, chronology_confirmed: true,
      }))}>{a('confirm_both')}</button>
      <button type="button" className="secondary" disabled={busy} onClick={() => void dismiss()}>{a('leave_unknown')}</button>
    </div>
  } else if (event.kind === 'error' && typeof data.claim === 'string' && !data.claim.startsWith('deadline')) {
    body = <div className="actions">
      <button type="button" disabled={busy} onClick={() => void act(async () => { await retryStep(event.goal_id, String(data.claim)); await resolveEvent(event.goal_id, event.id) })}>{a('try_again')}</button>
      <button type="button" className="secondary" disabled={busy} onClick={() => void dismiss()}>{a('dismiss')}</button>
    </div>
  } else {
    body = <div className="actions"><button type="button" className="secondary" disabled={busy} onClick={() => void dismiss()}>{a('dismiss')}</button></div>
  }
  return <article className={`ag-card ag-need ag-tone-${KIND_TONE[event.kind]}`}>
    <div className="ag-event-head"><span className="ag-kind">{a(`kind_${event.kind}`)}</span>{company && <span className="ag-company">{company}</span>}</div>
    <h3>{event.title}</h3>
    <p>{event.detail}</p>
    {body}
    {message && <p className="error" role="alert">{message}</p>}
  </article>
}

/* ---------- Today ---------- */

function DemoStarter({ onStarted }: { onStarted: () => void }) {
  const { a } = useA()
  const { setActive, goalWrites, state } = useRuntime()
  const cloudOff = state.status === 'ready' && !state.caps.cloud_enabled
  const [company, setCompany] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  async function start() {
    setBusy(true)
    setMessage('')
    try {
      const goal = await createGoal({ company: company.trim(), account_ref: 'you@account.example', stop_scope: ['Marketing emails'],
        preserve_scope: ['Order receipts', 'Security notices'], allowed_sources: ['manual_import'] })
      await createGrant(goal.id, { purposes: [...PURPOSES], daily_limit: 12 })
      await startSimulation(goal.id, 15)
      setActive(goal)
      onStarted()
    } catch (problem) { setMessage(errorText(problem, a)) } finally { setBusy(false) }
  }
  return <form className="ag-card ag-demo" onSubmit={event => { event.preventDefault(); void start() }}>
    <h2>{a('demo_title')}</h2>
    <p>{a('demo_body')}</p>
    <label className="ag-field">{a('demo_company')}
      <input value={company} onChange={event => setCompany(event.target.value)} placeholder={a('demo_placeholder')} maxLength={80} required />
    </label>
    <p className="hint">{a('demo_note')}</p>
    {cloudOff && <p className="callout" role="status">{a('demo_cloud_off')}</p>}
    <div className="actions">
      <button type="submit" disabled={busy || !goalWrites || !company.trim()}>{a('demo_start')}</button>
      <a className="linkkey secondary" href="#goal">{a('setup_own')}</a>
    </div>
    {message && <p className="error" role="alert">{message}</p>}
  </form>
}

export function TodayScreen() {
  const { a } = useA()
  const { state } = useRuntime()
  const now = useNow(15_000)
  const ready = state.status === 'ready'
  const goals = usePolling(signal => listGoals(signal), [ready], 15_000)
  const open = usePolling(signal => listActivity(true, signal), [ready])
  const feed = usePolling(signal => listActivity(false, signal), [ready])
  const companies = useMemo(() => new Map((goals.data ?? []).map(goal => [goal.id, goal.company])), [goals.data])
  const [lastSeen] = useState(() => { try { return localStorage.getItem(LAST_SEEN_KEY) ?? '' } catch { return '' } })
  useEffect(() => () => { try { localStorage.setItem(LAST_SEEN_KEY, new Date().toISOString()) } catch { /* session only */ } }, [])
  const refresh = () => { open.refresh(); feed.refresh() }
  const since = (feed.data ?? []).filter(event => !lastSeen || event.created_at > lastSeen)
  const read = since.filter(event => event.kind === 'message').length
  const findings = since.filter(event => event.kind === 'finding').length
  const needs = open.data ?? []
  return <section className="ag-screen" aria-label={a('today')}>
    <header className="ag-hero">
      <h1>{a('today_title')}</h1>
      <p>{a('today_intro')}</p>
      {feed.data && feed.data.length > 0 && <><p className="hint ag-since">{lastSeen ? a('since_visit') : a('so_far')}</p><dl className="ag-stats">
        <div><dt>{a('stat_read')}</dt><dd>{read}</dd></div>
        <div><dt>{a('stat_findings')}</dt><dd>{findings}</dd></div>
        <div><dt>{a('stat_needs')}</dt><dd>{needs.length}</dd></div>
      </dl></>}
    </header>
    {goals.data && goals.data.length === 0 && <DemoStarter onStarted={refresh} />}
    {needs.length > 0 && <section className="ag-section" aria-label={a('needs_you')}>
      <h2>{a('needs_you')}</h2>
      <div className="ag-needs">{needs.map(event => <NeedsYouCard key={event.id} event={event} company={companies.get(event.goal_id)} onChanged={refresh} />)}</div>
    </section>}
    <section className="ag-section" aria-label={a('activity')}>
      <h2>{a('activity')}</h2>
      {feed.failed && <p className="error" role="alert">{a('err_feed')}</p>}
      {feed.data && feed.data.length === 0 && goals.data && goals.data.length > 0 && <div className="ag-card ag-empty">
        <p>{a('feed_empty')}</p><a className="linkkey secondary" href="#agent">{a('open_agent')}</a>
      </div>}
      <ol className="ag-feed">{(feed.data ?? []).map(event => <EventRow key={event.id} event={event} company={companies.get(event.goal_id)} now={now} />)}</ol>
    </section>
  </section>
}

/* ---------- Case ---------- */

export function CaseScreen() {
  const { a } = useA()
  const { active } = useRuntime()
  const now = useNow(15_000)
  const goalId = active?.id ?? ''
  const events = usePolling(signal => goalId ? listGoalActivity(goalId, signal) : Promise.resolve([] as AgentEvent[]), [goalId])
  const evidence = usePolling(signal => goalId ? listEvidence(goalId, signal) : Promise.resolve([] as EvidenceDetail[]), [goalId], 6000)
  const memory = usePolling(signal => listMemory(signal), [goalId], 6000)
  const grants = usePolling(signal => goalId ? listGrants(goalId, signal) : Promise.resolve([] as StandingGrant[]), [goalId], 6000)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  if (!active) return <section className="ag-screen"><div className="ag-card ag-empty">
    <h1>{a('case_none')}</h1><p>{a('case_none_body')}</p><a className="linkkey" href="#goal">{a('choose_goal')}</a>
  </div></section>
  const promise = (memory.data ?? []).find(item => item.goal_id === active.id && item.kind === 'company_fact' && item.data?.type === 'commitment')
  const grant = (grants.data ?? []).find(item => item.status === 'active')
  const timeline = [...(events.data ?? [])].reverse()
  async function act(work: () => Promise<unknown>, done: string) {
    setBusy(true)
    setMessage('')
    try { await work(); setMessage(done); events.refresh(); evidence.refresh() } catch (problem) { setMessage(errorText(problem, a)) } finally { setBusy(false) }
  }
  return <section className="ag-screen" aria-label={a('case')}>
    <header className="ag-case-head ag-card">
      <span className={`case-avatar ${toneOf(active.company)}`} aria-hidden="true">{active.company.slice(0, 1).toUpperCase()}</span>
      <div>
        <h1>{active.company}</h1>
        <p className="ag-scopes"><span className="ag-stop">{a('stop')}</span>{active.stop_scope.join(', ')} <span className="ag-keep">{a('keep')}</span>{active.preserve_scope.join(', ')}</p>
      </div>
      <div className="ag-case-actions">
        <span className={`ag-status ${grant ? 'on' : 'off'}`}>{grant ? a('agent_on') : a('agent_off')}</span>
        {grant ? <button type="button" className="secondary" disabled={busy} onClick={() => void act(() => runAgent(active.id), a('checked_now'))}>{a('check_now')}</button>
          : <a className="linkkey" href="#agent">{a('allow_agent')}</a>}
        {evidence.data?.length === 0 && <button type="button" className="secondary" disabled={busy}
          onClick={() => void act(() => startSimulation(active.id, 15), a('sim_started'))}>{a('sim_start')}</button>}
      </div>
      {message && <p className="hint ag-wide" role="status">{message}</p>}
    </header>
    <div className="ag-case-grid">
      <section className="ag-card" aria-label={a('promise')}>
        <h2>{a('promise')}</h2>
        {promise ? <><blockquote className="ag-quote">{promise.text}</blockquote><p className="hint">{a('promise_note')}</p></>
          : <p className="hint">{a('promise_none')}</p>}
        <h2>{a('messages')}</h2>
        {(evidence.data ?? []).length === 0 ? <p className="hint">{a('messages_none')}</p> : <ul className="ag-messages">
          {[...(evidence.data ?? [])].sort((x, y) => (x.observed_at ?? x.imported_at).localeCompare(y.observed_at ?? y.imported_at)).map(item => {
            const verdict = timeline.filter(e => (e.evidence_ids ?? []).at(-1) === item.id && e.kind !== 'message').at(-1)
            return <li key={item.id}><span><strong>{item.subject ?? item.filename}</strong>
              <span className="hint">{item.filename.startsWith('simulated-') ? a('simulated') : item.filename}</span></span>
              {verdict && <span className={`ag-pill ag-tone-${KIND_TONE[verdict.kind]}`}>{a(`kind_${verdict.kind}`)}</span>}</li>
          })}
        </ul>}
        <details className="ag-manual"><summary>{a('manual_tools')}</summary>
          <p className="hint">{a('manual_body')}</p>
          <div className="actions"><a href="#evidence">{a('manual_evidence')}</a><a href="#follow-up">{a('manual_follow')}</a><a href="#outbound">{a('manual_ledger')}</a></div>
        </details>
      </section>
      <section className="ag-card" aria-label={a('timeline')}>
        <h2>{a('timeline')}</h2>
        {timeline.length === 0 ? <p className="hint">{a('timeline_none')}</p>
          : <ol className="ag-feed ag-timeline">{timeline.map(event => <EventRow key={event.id} event={event} now={now} />)}</ol>}
      </section>
    </div>
  </section>
}

/* ---------- Memory ---------- */

function MemoryRow({ item, onChanged }: { item: MemoryItem; onChanged: () => void }) {
  const { a } = useA()
  const [editing, setEditing] = useState(false)
  const [text, setText] = useState(item.text)
  const [message, setMessage] = useState('')
  async function save() {
    try { await updateMemory(item.id, text.trim()); setEditing(false); onChanged() } catch (problem) { setMessage(errorText(problem, a)) }
  }
  async function remove() {
    if (!window.confirm(a('memory_delete_confirm'))) return
    try { await deleteMemory(item.id); onChanged() } catch (problem) { setMessage(errorText(problem, a)) }
  }
  return <li className="ag-memory">
    {editing ? <textarea value={text} onChange={event => setText(event.target.value)} maxLength={500} rows={3} aria-label={a('memory_edit')} />
      : <p>{item.text}</p>}
    <div className="ag-memory-meta">
      <span className="chip">{item.source === 'user' ? a('from_you') : a('from_agent')}</span>
      {item.company && <span className="chip">{item.company}</span>}
      <span className="hint">{new Date(item.updated_at).toLocaleDateString()}</span>
      <span className="ag-spacer" />
      {editing ? <><button type="button" className="secondary" onClick={() => void save()} disabled={!text.trim()}>{a('save')}</button>
        <button type="button" className="plain" onClick={() => { setEditing(false); setText(item.text) }}>{a('cancel')}</button></>
        : <><button type="button" className="plain" onClick={() => setEditing(true)}>{a('edit')}</button>
          <button type="button" className="plain ag-danger" onClick={() => void remove()}>{a('forget')}</button></>}
    </div>
    {message && <p className="error" role="alert">{message}</p>}
  </li>
}

export function MemoryScreen() {
  const { a } = useA()
  const memory = usePolling(signal => listMemory(signal), [], 8000)
  const [text, setText] = useState('')
  const [message, setMessage] = useState('')
  const groups: { kind: MemoryItem['kind']; title: string; note: string }[] = [
    { kind: 'preference', title: a('mem_prefs'), note: a('mem_prefs_note') },
    { kind: 'company_fact', title: a('mem_facts'), note: a('mem_facts_note') },
    { kind: 'open_question', title: a('mem_questions'), note: a('mem_questions_note') },
  ]
  async function add() {
    try { await createMemory({ kind: 'preference', text: text.trim() }); setText(''); memory.refresh() } catch (problem) { setMessage(errorText(problem, a)) }
  }
  return <section className="ag-screen" aria-label={a('memory')}>
    <header className="ag-hero"><h1>{a('memory_title')}</h1><p>{a('memory_intro')}</p></header>
    <form className="ag-card ag-add" onSubmit={event => { event.preventDefault(); void add() }}>
      <label className="ag-field">{a('mem_add')}<input value={text} onChange={event => setText(event.target.value)} maxLength={500} placeholder={a('mem_add_placeholder')} /></label>
      <button type="submit" disabled={!text.trim()}>{a('remember')}</button>
      {message && <p className="error" role="alert">{message}</p>}
    </form>
    {groups.map(group => {
      const items = (memory.data ?? []).filter(item => item.kind === group.kind)
      return <section key={group.kind} className="ag-card ag-section" aria-label={group.title}>
        <h2>{group.title} <span className="chip">{items.length}</span></h2>
        <p className="hint">{group.note}</p>
        {items.length === 0 ? <p className="hint">{a('mem_empty')}</p> : <ul className="ag-memory-list">
          {items.map(item => <MemoryRow key={item.id} item={item} onChanged={memory.refresh} />)}</ul>}
      </section>
    })}
  </section>
}

/* ---------- Agent: permission, skills, ledger ---------- */

function GrantCard({ goal }: { goal: Goal }) {
  const { a } = useA()
  const grants = usePolling(signal => listGrants(goal.id, signal), [goal.id], 6000)
  const [purposes, setPurposes] = useState<string[]>([...PURPOSES])
  const [limit, setLimit] = useState(12)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const grant = (grants.data ?? []).find(item => item.status === 'active')
  async function act(work: () => Promise<unknown>) {
    setBusy(true)
    setMessage('')
    try { await work(); grants.refresh() } catch (problem) { setMessage(errorText(problem, a)) } finally { setBusy(false) }
  }
  return <section className="ag-card" aria-label={a('permission')}>
    <h2>{a('permission')} · {goal.company}</h2>
    {grant ? <>
      <p><span className="ag-status on">{a('agent_on')}</span> {a('grant_active', { n: String(grant.used_today ?? 0), limit: String(grant.daily_limit) })}</p>
      <meter min={0} max={grant.daily_limit} value={grant.used_today ?? 0} aria-label={a('used_today')} />
      <ul className="ag-purposes">{grant.purposes.map(purpose => <li key={purpose}>{a(`purpose_${purpose}`)}</li>)}</ul>
      <p className="hint">{grant.scope_note}</p>
      <button type="button" className="secondary ag-danger" disabled={busy} onClick={() => void act(() => revokeGrant(goal.id, grant.id))}>{a('revoke')}</button>
    </> : <>
      <p>{a('grant_explain')}</p>
      <fieldset className="ag-purposes-edit"><legend>{a('grant_what')}</legend>
        {PURPOSES.map(purpose => <label key={purpose} className="ag-check">
          <input type="checkbox" checked={purposes.includes(purpose)}
            onChange={event => setPurposes(list => event.target.checked ? [...list, purpose] : list.filter(item => item !== purpose))} />
          <span><strong>{a(`purpose_${purpose}`)}</strong><span className="hint">{a(`purpose_${purpose}_sends`)}</span></span>
        </label>)}
      </fieldset>
      <label className="ag-field ag-inline">{a('daily_limit')}
        <input type="number" min={1} max={50} value={limit} onChange={event => setLimit(Math.max(1, Math.min(50, Number(event.target.value) || 1)))} />
      </label>
      <p className="hint">{a('grant_never')}</p>
      <button type="button" disabled={busy || purposes.length === 0}
        onClick={() => void act(() => createGrant(goal.id, { purposes: PURPOSES.filter(p => purposes.includes(p)), daily_limit: limit }))}>{a('allow_agent')}</button>
    </>}
    {message && <p className="error" role="alert">{message}</p>}
  </section>
}

export function AgentScreen() {
  const { a } = useA()
  const { active } = useRuntime()
  const skills = usePolling<SkillInfo[]>(signal => listSkills(signal), [], 0)
  return <section className="ag-screen" aria-label={a('agent')}>
    <header className="ag-hero"><h1>{a('agent_title')}</h1><p>{a('agent_intro')}</p></header>
    {active ? <GrantCard goal={active} /> : <div className="ag-card ag-empty"><p>{a('grant_no_goal')}</p><a className="linkkey" href="#goal">{a('choose_goal')}</a></div>}
    <section className="ag-card" aria-label={a('skills')}>
      <h2>{a('skills')}</h2>
      <p className="hint">{a('skills_note')}</p>
      <ul className="ag-skills">{(skills.data ?? []).map(skill => <li key={skill.name}>
        <div className="ag-event-head"><strong className="mono">{skill.name}</strong><span className={`ag-pill ag-provider-${skill.provider}`}>{skill.provider === 'nebius' ? 'NVIDIA Nemotron · Nebius' : skill.provider === 'tavily' ? 'Tavily + Nemotron' : a('skill_local')}</span></div>
        <p>{skill.description}</p>
        <p className="hint">{a('model_role')}: {skill.model_role}</p>
      </li>)}</ul>
    </section>
    <section className="ag-card" aria-label={a('ledger')}>
      <h2>{a('ledger')}</h2>
      <p>{a('ledger_body')}</p>
      <a className="linkkey secondary" href="#outbound">{a('ledger_open')}</a>
    </section>
  </section>
}
