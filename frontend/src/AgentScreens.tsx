import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  approveDraft, createCheck, createGoal, createGrant, createMemory, deleteMemory, exportDraft, getCheck, getDraft, isApiError,
  listActivity, listEvidence, listGoalActivity, listGoals, listGrants, listMemory, listSkills, resolveEvent,
  retryStep, revokeGrant, runAgent, startSimulation, updateMemory, verifyContact,
  type AgentEvent, type AnalysisCheck, type DraftDetail, type EvidenceDetail, type Goal, type MemoryItem, type SkillInfo,
  type StandingGrant,
} from './api'
import { useA } from './agentText'
import { useSettings } from './App'
import { Modal } from './Modal'
import { useRuntime } from './runtime'

const PURPOSES = ['analyze', 'public_company_search', 'select_contact', 'draft_followup'] as const
type A = ReturnType<typeof useA>['a']

/* ---------- shared ---------- */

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

function useNow(every = 30_000) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => { const timer = window.setInterval(() => setNow(Date.now()), every); return () => window.clearInterval(timer) }, [every])
  return now
}

function ago(iso: string, now: number, a: A): string {
  const seconds = Math.max(0, Math.round((now - Date.parse(iso)) / 1000))
  if (seconds < 45) return a('just_now')
  if (seconds < 3600) return a('min_ago', { n: String(Math.round(seconds / 60)) })
  if (seconds < 86400) return a('hours_ago', { n: String(Math.round(seconds / 3600)) })
  return new Date(iso).toLocaleDateString()
}

function errorText(problem: unknown, a: A): string {
  if (isApiError(problem)) {
    if (problem.uncertain) return a('err_uncertain')
    if (problem.status === 401) return a('err_locked')
    return a('err_code', { code: problem.detail ?? String(problem.status) })
  }
  return a('err_generic')
}

const TONE: Record<AgentEvent['kind'], 'quiet' | 'act' | 'caught' | 'kept' | 'warn'> = {
  message: 'quiet', commitment: 'act', classified: 'quiet', finding: 'caught', no_conflict: 'kept',
  needs_review: 'warn', contact_candidate: 'warn', draft_ready: 'act', deadline: 'act', paused: 'warn',
  error: 'caught', grant: 'quiet',
}

const PROMISE = /stop|no longer|unsubscrib|remov|opted? out/i
function promiseQuote(quotes: string[]): string {
  return quotes.find(q => PROMISE.test(q)) ?? quotes[0] ?? ''
}

/** A thermal-paper slip. The only place mono type and white paper appear. */
function Receipt({ label, quote, meta, tone }: { label: string; quote: string; meta?: string; tone?: 'caught' | 'kept' }) {
  return <figure className={`receipt${tone ? ` receipt-${tone}` : ''}`}>
    <figcaption>{label}</figcaption>
    <blockquote>{quote}</blockquote>
    {meta && <span className="receipt-meta">{meta}</span>}
  </figure>
}

function Sticker({ children, tone }: { children: ReactNode; tone: 'caught' | 'kept' | 'act' | 'warn' | 'quiet' }) {
  return <span className={`sticker sticker-${tone}`}>{children}</span>
}

function useAction(onDone?: () => void) {
  const { a } = useA()
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const act = async (work: () => Promise<unknown>, done = '') => {
    setBusy(true)
    setMessage('')
    try { await work(); setMessage(done); onDone?.() } catch (problem) { setMessage(errorText(problem, a)) } finally { setBusy(false) }
  }
  return { busy, message, act }
}

/* ---------- needs you ---------- */

function DraftReview({ event, onDone }: { event: AgentEvent; onDone: () => void }) {
  const { a } = useA()
  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState<DraftDetail | null>(null)
  const { busy, message, act } = useAction()
  useEffect(() => {
    if (!open || !event.draft_id) return
    const controller = new AbortController()
    getDraft(event.goal_id, event.draft_id, controller.signal).then(setDraft).catch(() => undefined)
    return () => controller.abort()
  }, [open, event.goal_id, event.draft_id])
  const approveAndExport = () => act(async () => {
    if (!draft) return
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
    onDone()
  }, a('draft_exported'))
  return <>
    <button type="button" onClick={() => setOpen(true)}>{a('review_draft')}</button>
    <Modal open={open} title={a('draft_title')} onClose={() => setOpen(false)}>
      {!draft ? <p className="quiet">{a('loading')}</p> : <div className="letter">
        <p className="letter-to"><span>{a('draft_to')}</span> {draft.recipient_url}</p>
        <pre className="letter-body">{draft.body}</pre>
        <p className="quiet">{draft.generated_by === 'nemotron' ? a('draft_by_nemotron') : a('draft_by_template')}</p>
        <button type="button" className="wide" disabled={busy || draft.status === 'exported'} onClick={() => void approveAndExport()}>
          {draft.status === 'draft' ? a('approve_export') : a('export_again')}
        </button>
        <p className="quiet" role="status">{message || a('draft_note')}</p>
      </div>}
    </Modal>
  </>
}

function NeedsYou({ event, company, onChanged }: { event: AgentEvent; company?: string; onChanged: () => void }) {
  const { a } = useA()
  const { busy, message, act } = useAction(onChanged)
  const data = event.data as Record<string, unknown>
  const dismiss = () => act(() => resolveEvent(event.goal_id, event.id))
  const results = Array.isArray(data.results) ? (data.results as { url: string; title: string }[]) : []
  let question = event.title
  let body: ReactNode = null
  if (event.kind === 'contact_candidate' && data.found) {
    question = a('q_contact')
    body = <>
      <a className="link-chip" href={String(data.url)} target="_blank" rel="noreferrer noopener">{String(data.url).replace(/^https:\/\//, '')}</a>
      <div className="row">
        <button type="button" disabled={busy} onClick={() => void act(() => verifyContact(event.goal_id, {
          search_plan_id: String(data.search_plan_id), url: String(data.url), official_domain: String(data.official_domain),
          user_confirmed_official: true,
        }))}>{a('contact_confirm')}</button>
        <button type="button" className="secondary" disabled={busy} onClick={() => void dismiss()}>{a('not_this')}</button>
      </div>
    </>
  } else if (event.kind === 'contact_candidate') {
    question = a('q_pick_contact')
    body = <ul className="picks">{results.map(result => {
      let host = ''
      try { host = new URL(result.url).hostname.replace(/^www\./, '') } catch { /* skip malformed */ }
      return <li key={result.url}><button type="button" className="secondary" disabled={busy || !host}
        onClick={() => void act(() => verifyContact(event.goal_id, {
          search_plan_id: String(data.search_plan_id), url: result.url, official_domain: host, user_confirmed_official: true,
        }))}>{host || result.url}</button></li>
    })}</ul>
  } else if (event.kind === 'draft_ready') {
    question = a('q_draft')
    body = <div className="row"><DraftReview event={event} onDone={onChanged} /></div>
  } else if (event.kind === 'needs_review') {
    question = a('q_confirm')
    body = <div className="row">
      <button type="button" disabled={busy} onClick={() => void act(() => createCheck(event.goal_id, {
        plan_id: String(data.plan_id), commitment_ref: 'clip-1', observation_ref: 'clip-2',
        same_account_confirmed: true, chronology_confirmed: true,
      }))}>{a('confirm_both')}</button>
      <button type="button" className="secondary" disabled={busy} onClick={() => void dismiss()}>{a('leave_unknown')}</button>
    </div>
  } else if (event.kind === 'error' && typeof data.claim === 'string') {
    question = a('q_error')
    body = <div className="row">
      <button type="button" disabled={busy} onClick={() => void act(async () => {
        await retryStep(event.goal_id, String(data.claim)); await resolveEvent(event.goal_id, event.id)
      })}>{a('try_again')}</button>
      <button type="button" className="secondary" disabled={busy} onClick={() => void dismiss()}>{a('dismiss')}</button>
    </div>
  } else {
    body = <div className="row"><button type="button" className="secondary" disabled={busy} onClick={() => void dismiss()}>{a('dismiss')}</button></div>
  }
  return <article className={`ask ask-${TONE[event.kind]}`} aria-label={question}>
    {company && <span className="ask-company">{company}</span>}
    <h3>{question}</h3>
    {body}
    {message && <p className="error" role="alert">{message}</p>}
  </article>
}

/* ---------- the caught moment ---------- */

function Caught({ event }: { event: AgentEvent }) {
  const { a } = useA()
  const check = usePolling<AnalysisCheck | null>(signal => event.check_id ? getCheck(event.goal_id, event.check_id, signal)
    : Promise.resolve(null), [event.id], 0)
  const c = check.data
  if (!c) return null
  const by = new Map(c.citations.map(x => [x.ref, x]))
  const said = promiseQuote(by.get(c.commitment_ref)?.quotes ?? [])
  const sent = by.get(c.observation_ref)?.quotes[0] ?? ''
  return <section className="caught" aria-label={a('caught_label')}>
    <div className="slips">
      <Receipt label={a('they_said')} quote={said} tone="kept" />
      <Receipt label={a('then_sent')} quote={sent} tone="caught" />
    </div>
    <Sticker tone="caught">{a('caught')}</Sticker>
  </section>
}

/* ---------- Home ---------- */

function Starter({ onStarted }: { onStarted: () => void }) {
  const { a } = useA()
  const { setActive, goalWrites, state } = useRuntime()
  const cloudOff = state.status === 'ready' && !state.caps.cloud_enabled
  const [company, setCompany] = useState('')
  const { busy, message, act } = useAction(onStarted)
  const start = () => act(async () => {
    const goal = await createGoal({ company: company.trim(), account_ref: 'you@account.example', stop_scope: ['Marketing emails'],
      preserve_scope: ['Order receipts', 'Security notices'], allowed_sources: ['manual_import'] })
    await createGrant(goal.id, { purposes: [...PURPOSES], daily_limit: 12 })
    await startSimulation(goal.id, 15)
    setActive(goal)
  })
  return <form className="starter" onSubmit={event => { event.preventDefault(); void start() }}>
    <label className="sr-only" htmlFor="starter-company">{a('demo_company')}</label>
    <div className="starter-field">
      <input id="starter-company" value={company} onChange={event => setCompany(event.target.value)}
        placeholder={a('demo_placeholder')} maxLength={80} required autoComplete="off" />
      <button type="submit" disabled={busy || !goalWrites || !company.trim()}>{a('demo_start')}</button>
    </div>
    <p className="quiet">{a('demo_note')} <a href="#goal">{a('setup_own')}</a></p>
    {cloudOff && <p className="callout" role="status">{a('demo_cloud_off')}</p>}
    {message && <p className="error" role="alert">{message}</p>}
  </form>
}

function shortTitle(event: AgentEvent, a: A): string {
  if (event.kind === 'deadline' || event.kind === 'grant') return event.title
  return a(`t_${event.kind}`)
}

function Feed({ events, companies, now }: { events: AgentEvent[]; companies?: Map<string, string>; now: number }) {
  const { a } = useA()
  return <ol className="feed">{events.filter(event => event.kind !== 'message').map(event => <li key={event.id} className={`feed-row tone-${TONE[event.kind]}`}>
    <details>
      <summary>
        <span className="dot" aria-hidden="true" />
        <span className="feed-title">{shortTitle(event, a)}</span>
        <time dateTime={event.created_at}>{ago(event.created_at, now, a)}</time>
      </summary>
      <div className="feed-detail">
        {companies?.get(event.goal_id) && <span className="quiet">{companies.get(event.goal_id)}</span>}
        <p>{event.detail}</p>
        {Array.isArray(event.data?.quotes) && (event.data.quotes as string[]).length > 0
          && <Receipt label={a('quote')} quote={promiseQuote(event.data.quotes as string[])} />}
        {event.skill && <span className="skill-tag">{event.skill}</span>}
      </div>
    </details>
  </li>)}</ol>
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
  const refresh = () => { open.refresh(); feed.refresh(); goals.refresh() }
  const needs = open.data ?? []
  const events = feed.data ?? []
  const finding = events.find(event => event.kind === 'finding')
  const fresh = goals.data?.length === 0
  const headline = goals.data === undefined && !goals.failed ? '\u00a0' : fresh ? a('h_fresh') : needs.length === 1 ? a('h_need_one') : needs.length > 1
    ? a('h_need_many', { n: String(needs.length) }) : finding ? a('h_caught') : events.length ? a('h_quiet') : a('h_waiting')
  return <section className="screen home" aria-label={a('today')}>
    <h1 className="hero">{headline}</h1>
    {fresh && <Starter onStarted={refresh} />}
    {needs.length > 0 && <div className="asks" aria-label={a('needs_you')}>
      {needs.map(event => <NeedsYou key={event.id} event={event} company={companies.get(event.goal_id)} onChanged={refresh} />)}
    </div>}
    {finding && <Caught event={finding} />}
    {feed.failed && <p className="error" role="alert">{a('err_feed')}</p>}
    {events.length > 0 && <section aria-label={a('activity')}>
      <h2 className="section-title">{a('activity')}</h2>
      <Feed events={events.slice(0, 12)} companies={companies} now={now} />
    </section>}
  </section>
}

/* ---------- Receipts (case) ---------- */

export function CaseScreen() {
  const { a } = useA()
  const { active } = useRuntime()
  const now = useNow(15_000)
  const goalId = active?.id ?? ''
  const events = usePolling(signal => goalId ? listGoalActivity(goalId, signal) : Promise.resolve([] as AgentEvent[]), [goalId])
  const evidence = usePolling(signal => goalId ? listEvidence(goalId, signal) : Promise.resolve([] as EvidenceDetail[]), [goalId], 6000)
  const memory = usePolling(signal => listMemory(signal), [goalId], 6000)
  const grants = usePolling(signal => goalId ? listGrants(goalId, signal) : Promise.resolve([] as StandingGrant[]), [goalId], 6000)
  const { busy, message, act } = useAction(() => { events.refresh(); evidence.refresh() })
  if (!active) return <section className="screen empty-state">
    <h1 className="hero">{a('case_none')}</h1>
    <a className="linkkey" href="#goal">{a('choose_goal')}</a>
  </section>
  const promise = (memory.data ?? []).find(item => item.goal_id === active.id && item.kind === 'company_fact' && item.data?.type === 'commitment')
  const grant = (grants.data ?? []).find(item => item.status === 'active')
  const timeline = [...(events.data ?? [])].reverse()
  const mails = [...(evidence.data ?? [])].sort((x, y) => (x.observed_at ?? x.imported_at).localeCompare(y.observed_at ?? y.imported_at))
  const quoted = promise?.text.match(/"(.+)"$/)?.[1] ?? promise?.text ?? ''
  return <section className="screen case" aria-label={a('case')}>
    <header className="case-head">
      <h1 className="hero">{active.company}</h1>
      <div className="scope-chips">
        {active.stop_scope.map(item => <span key={item} className="chip-stop">{item}</span>)}
        {active.preserve_scope.map(item => <span key={item} className="chip-keep">{item}</span>)}
      </div>
      <div className="row">
        <span className={`live ${grant ? 'on' : 'off'}`}>{grant ? a('agent_on') : a('agent_off')}</span>
        {grant ? <button type="button" className="secondary small" disabled={busy}
          onClick={() => void act(() => runAgent(active.id), a('checked_now'))}>{a('check_now')}</button>
          : <a className="linkkey small" href="#agent">{a('allow_agent')}</a>}
        {evidence.data?.length === 0 && <button type="button" className="secondary small" disabled={busy}
          onClick={() => void act(() => startSimulation(active.id, 15), a('sim_started'))}>{a('sim_start')}</button>}
      </div>
      {message && <p className="quiet" role="status">{message}</p>}
    </header>
    <section aria-label={a('promise')}>
      <h2 className="section-title">{a('promise')}</h2>
      {promise ? <Receipt label={active.company} quote={quoted} meta={new Date(promise.created_at).toLocaleDateString()} tone="kept" />
        : <p className="quiet">{a('promise_none')}</p>}
    </section>
    <section aria-label={a('messages')}>
      <h2 className="section-title">{a('messages')}</h2>
      {mails.length === 0 ? <p className="quiet">{a('messages_none')}</p> : <ul className="mails">{mails.map(item => {
        const verdict = timeline.filter(e => (e.evidence_ids ?? []).at(-1) === item.id && e.kind !== 'message').at(-1)
        return <li key={item.id}>
          <span className="mail-subject">{item.subject ?? item.filename}</span>
          {verdict && <Sticker tone={TONE[verdict.kind]}>{a(`kind_${verdict.kind}`)}</Sticker>}
        </li>
      })}</ul>}
    </section>
    {timeline.length > 0 && <details className="history">
      <summary>{a('timeline')} <span className="count">{timeline.length}</span></summary>
      <Feed events={timeline} now={now} />
    </details>}
  </section>
}

/* ---------- Memory ---------- */

function MemoryChip({ item, onChanged }: { item: MemoryItem; onChanged: () => void }) {
  const { a } = useA()
  const [editing, setEditing] = useState(false)
  const [text, setText] = useState(item.text)
  const { busy, message, act } = useAction(onChanged)
  const forget = () => { if (window.confirm(a('memory_delete_confirm'))) void act(() => deleteMemory(item.id)) }
  return <li className={`mem mem-${item.kind}`}>
    {editing ? <form className="mem-edit" onSubmit={event => { event.preventDefault(); void act(async () => { await updateMemory(item.id, text.trim()); setEditing(false) }) }}>
      <input value={text} onChange={event => setText(event.target.value)} maxLength={500} aria-label={a('memory_edit')} autoFocus />
      <button type="submit" className="small" disabled={busy || !text.trim()}>{a('save')}</button>
    </form> : <button type="button" className="mem-text" onClick={() => setEditing(true)} aria-label={`${a('edit')}: ${item.text}`}>{item.text}</button>}
    <button type="button" className="mem-x" onClick={forget} aria-label={`${a('forget')}: ${item.text}`}>×</button>
    {message && <p className="error" role="alert">{message}</p>}
  </li>
}

export function MemoryScreen() {
  const { a } = useA()
  const memory = usePolling(signal => listMemory(signal), [], 8000)
  const [text, setText] = useState('')
  const { busy, message, act } = useAction(() => { setText(''); memory.refresh() })
  const groups: { kind: MemoryItem['kind']; title: string }[] = [
    { kind: 'preference', title: a('mem_prefs') },
    { kind: 'company_fact', title: a('mem_facts') },
    { kind: 'open_question', title: a('mem_questions') },
  ]
  const all = memory.data ?? []
  return <section className="screen memory" aria-label={a('memory')}>
    <h1 className="hero">{a('memory_title')}</h1>
    <form className="starter-field" onSubmit={event => { event.preventDefault(); void act(() => createMemory({ kind: 'preference', text: text.trim() })) }}>
      <label className="sr-only" htmlFor="mem-add">{a('mem_add')}</label>
      <input id="mem-add" value={text} onChange={event => setText(event.target.value)} maxLength={500} placeholder={a('mem_add_placeholder')} />
      <button type="submit" disabled={busy || !text.trim()}>{a('remember')}</button>
    </form>
    {message && <p className="error" role="alert">{message}</p>}
    {all.length === 0 && <p className="quiet">{a('mem_empty')}</p>}
    {groups.map(group => {
      const items = all.filter(item => item.kind === group.kind)
      return items.length > 0 && <section key={group.kind} aria-label={group.title}>
        <h2 className="section-title">{group.title} <span className="count">{items.length}</span></h2>
        <ul className={`mems mems-${group.kind}`}>{items.map(item => <MemoryChip key={item.id} item={item} onChanged={memory.refresh} />)}</ul>
      </section>
    })}
  </section>
}

/* ---------- Agent ---------- */

function Switch({ on, label, disabled, onChange }: { on: boolean; label: string; disabled?: boolean; onChange: () => void }) {
  return <button type="button" role="switch" aria-checked={on} aria-label={label} className="switch-btn" disabled={disabled} onClick={onChange}>
    <span className="switch-knob" aria-hidden="true" />
  </button>
}

function Permission({ goal }: { goal: Goal }) {
  const { a } = useA()
  const grants = usePolling(signal => listGrants(goal.id, signal), [goal.id], 6000)
  const [purposes, setPurposes] = useState<string[]>([...PURPOSES])
  const [limit, setLimit] = useState(12)
  const { busy, message, act } = useAction(grants.refresh)
  const grant = (grants.data ?? []).find(item => item.status === 'active')
  const toggle = () => act(() => grant ? revokeGrant(goal.id, grant.id)
    : createGrant(goal.id, { purposes: PURPOSES.filter(p => purposes.includes(p)), daily_limit: limit }))
  const used = grant?.used_today ?? 0
  return <section className={`power ${grant ? 'on' : 'off'}`} aria-label={a('permission')}>
    <div className="power-row">
      <div>
        <h2>{grant ? a('agent_on') : a('agent_off')}</h2>
        <p className="quiet">{goal.company}</p>
      </div>
      <Switch on={!!grant} label={grant ? a('revoke') : a('allow_agent')} disabled={busy || (!grant && purposes.length === 0)} onChange={() => void toggle()} />
    </div>
    {grant ? <>
      <div className="meter" role="img" aria-label={a('grant_active', { n: String(used), limit: String(grant.daily_limit) })}>
        <span style={{ width: `${Math.min(100, (used / grant.daily_limit) * 100)}%` }} />
      </div>
      <p className="quiet">{a('grant_active', { n: String(used), limit: String(grant.daily_limit) })}</p>
    </> : <>
      <div className="toggles" role="group" aria-label={a('grant_what')}>
        {PURPOSES.map(purpose => <button key={purpose} type="button" className="toggle" aria-pressed={purposes.includes(purpose)}
          title={a(`purpose_${purpose}_sends`)}
          onClick={() => setPurposes(list => list.includes(purpose) ? list.filter(p => p !== purpose) : [...list, purpose])}>
          {a(`purpose_${purpose}`)}
        </button>)}
      </div>
      <div className="stepper-line">
        <span>{a('daily_limit')}</span>
        <button type="button" className="secondary round" aria-label={a('fewer')} onClick={() => setLimit(n => Math.max(1, n - 1))}>−</button>
        <output aria-live="polite">{limit}</output>
        <button type="button" className="secondary round" aria-label={a('more')} onClick={() => setLimit(n => Math.min(50, n + 1))}>+</button>
      </div>
    </>}
    <p className="quiet">{a('grant_never')}</p>
    {message && <p className="error" role="alert">{message}</p>}
  </section>
}

export function AgentScreen() {
  const { a } = useA()
  const { active } = useRuntime()
  const { theme, setTheme, lang, setLang } = useSettings()
  const skills = usePolling<SkillInfo[]>(signal => listSkills(signal), [], 0)
  return <section className="screen agent" aria-label={a('agent')}>
    <h1 className="hero">{a('agent_title')}</h1>
    {active ? <Permission goal={active} /> : <div className="empty-state"><a className="linkkey" href="#goal">{a('choose_goal')}</a></div>}
    <section aria-label={a('skills')}>
      <h2 className="section-title">{a('skills')}</h2>
      <ul className="skills">{(skills.data ?? []).map(skill => <li key={skill.name} title={skill.description}>
        <span className={`skill-src src-${skill.provider}`}>{skill.provider === 'nebius' ? 'Nemotron' : skill.provider === 'tavily' ? 'Tavily' : a('skill_local')}</span>
        <span className="skill-name">{a(`skill_${skill.name}`)}</span>
      </li>)}</ul>
    </section>
    <a className="row-link" href="#outbound">{a('ledger')}<svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"><path d="m9 5 7 7-7 7" /></svg></a>
    <section aria-label={a('settings')}>
      <h2 className="section-title">{a('settings')}</h2>
      <div className="settings">
        <div className="seg" role="group" aria-label={a('appearance')}>
          <button type="button" className="secondary" aria-pressed={theme === 'latte'} onClick={() => setTheme('latte')}>{a('day')}</button>
          <button type="button" className="secondary" aria-pressed={theme === 'hackerman'} onClick={() => setTheme('hackerman')}>{a('night')}</button>
        </div>
        <div className="seg" role="group" aria-label={a('language')}>
          <button type="button" className="secondary" aria-pressed={lang === 'en'} onClick={() => setLang('en')}>EN</button>
          <button type="button" className="secondary" aria-pressed={lang === 'zh'} onClick={() => setLang('zh')}>中文</button>
        </div>
      </div>
      <nav className="tools" aria-label={a('manual_tools')}>
        <a href="#goal">{a('goals_title')}</a>
        <a href="#evidence">{a('manual_evidence')}</a>
        <a href="#follow-up">{a('manual_follow')}</a>
        <a href="#outbound">{a('manual_ledger')}</a>
      </nav>
    </section>
  </section>
}
