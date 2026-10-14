import { useEffect, useRef, useState } from 'react'
import { approvePlan, createPlan, getPlan, isApiError, listAudit, listPlans, revokePlan, type Goal, type OutboundAudit, type OutboundDetail } from './api'
import { describeError } from './errors'
import { useT } from './i18n'
import { APPROVER_LABEL, AUDIT_LABEL, OUTBOUND_STATUS, OUTCOME_LABEL, PROVIDER_LABEL, PURPOSE_LABEL, shortHash, shortId, utcStamp } from './labels'
import { useRuntime } from './runtime'

function UnlockNote({ problem }: { problem: unknown }) {
  const { t } = useT()
  if (!isApiError(problem) || problem.status !== 401) return null
  return <p className="callout"><a href="/local/unlock">{t('unlock_link')}</a></p>
}

/*
 * Real T05 plans for one goal. Creation builds an immutable preview; approve/revoke send the exact hash and
 * version currently displayed. Nothing on this screen calls /execute or a provider.
 */

type Loaded<T> = { status: 'loading' } | { status: 'ready'; items: T[] } | { status: 'failed'; problem: unknown }

export function LiveOutbound() {
  const { t } = useT()
  const runtime = useRuntime()
  const goal = runtime.active
  if (runtime.preview) return <section className="panel"><h2>{t('build_title')}</h2><p className="callout">{t('fu_preview')}</p></section>
  if (!goal) return <section className="panel">
    <h2>{t('plans_title')}</h2>
    <p className="callout">{t('fu_pick_goal')}</p>
    <div className="actions"><a className="linkkey" href="#goal">{t('ev_go_goal')}</a></div>
  </section>
  return <GoalOutbound key={goal.id} goal={goal} />
}

function prettyJson(raw: string): string {
  try { return JSON.stringify(JSON.parse(raw), null, 2) } catch { return raw }
}

function GoalOutbound({ goal }: { goal: Goal }) {
  const { t } = useT()
  const runtime = useRuntime()
  const [plans, setPlans] = useState<Loaded<OutboundDetail>>({ status: 'loading' })
  const [audit, setAudit] = useState<Loaded<OutboundAudit>>({ status: 'loading' })
  const [planRun, setPlanRun] = useState(0)
  const [auditRun, setAuditRun] = useState(0)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [busy, setBusy] = useState<'' | 'analyze' | 'search' | 'approve' | 'revoke' | 'reload' | 'plan-page' | 'audit-page'>('')
  const [planOffset, setPlanOffset] = useState(0)
  const [morePlans, setMorePlans] = useState(false)
  const [planPageError, setPlanPageError] = useState('')
  const planPageAbort = useRef<AbortController | null>(null)
  const [auditOffset, setAuditOffset] = useState(0)
  const [moreAudit, setMoreAudit] = useState(false)
  const [auditPageError, setAuditPageError] = useState('')
  const auditPageAbort = useRef<AbortController | null>(null)
  const mounted = useRef(true)
  const [writeProblem, setWriteProblem] = useState<unknown>(null)
  const [buildError, setBuildError] = useState('')
  const [buildNotice, setBuildNotice] = useState('')
  const [decisionError, setDecisionError] = useState('')
  const [decisionNotice, setDecisionNotice] = useState('')
  const canWrite = runtime.goalWrites

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      planPageAbort.current?.abort()
      auditPageAbort.current?.abort()
    }
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    setPlans({ status: 'loading' })
    setMorePlans(false)
    setPlanPageError('')
    listPlans(goal.id, controller.signal)
      .then(items => {
        if (controller.signal.aborted) return
        setPlans({ status: 'ready', items })
        setPlanOffset(items.length)
        setMorePlans(items.length === 100)
      })
      .catch((problem: unknown) => { if (!controller.signal.aborted) setPlans({ status: 'failed', problem }) })
    return () => controller.abort()
  }, [goal.id, planRun])

  useEffect(() => {
    const controller = new AbortController()
    setAudit({ status: 'loading' })
    setMoreAudit(false)
    setAuditPageError('')
    listAudit(goal.id, controller.signal)
      .then(items => {
        if (controller.signal.aborted) return
        setAudit({ status: 'ready', items })
        setAuditOffset(items.length)
        setMoreAudit(items.length === 100)
      })
      .catch((problem: unknown) => { if (!controller.signal.aborted) setAudit({ status: 'failed', problem }) })
    return () => controller.abort()
  }, [goal.id, auditRun])

  const items = plans.status === 'ready' ? plans.items : []
  const selected = items.find(plan => plan.id === selectedId) ?? null

  function replace(plan: OutboundDetail) {
    setPlans(previous => {
      const current = previous.status === 'ready' ? previous.items : []
      const rest = current.filter(item => item.id !== plan.id)
      return { status: 'ready', items: [plan, ...rest].sort((a, b) => b.created_at.localeCompare(a.created_at)) }
    })
  }

  async function build(kind: 'analyze' | 'search') {
    if (!canWrite || busy !== '' || plans.status !== 'ready') return
    setBuildError('')
    setBuildNotice('')
    setBusy(kind)
    try {
      const plan = await createPlan(goal.id, kind === 'analyze'
        ? { purpose: 'analyze', clips: runtime.clips.map(({ evidence_id, start_line, end_line }) => ({ evidence_id, start_line, end_line })) }
        : { purpose: 'public_company_search', public_company: goal.company })
      replace(plan)
      setPlanOffset(offset => offset + 1)
      setSelectedId(plan.id)
      setBuildNotice(t('plan_created'))
      setAuditRun(n => n + 1)
    } catch (problem) {
      setWriteProblem(problem)
      const text = describeError(t, problem, 'plan')
      if (text) setBuildError(text)
      if (isApiError(problem) && problem.uncertain) setPlanRun(n => n + 1)
    } finally { setBusy('') }
  }

  async function reloadSelected(planId: string) {
    const receipt = await getPlan(goal.id, planId)
    replace(receipt.plan)
  }

  async function decide(kind: 'approve' | 'revoke') {
    if (!selected || !canWrite || busy !== '' || plans.status !== 'ready') return
    setDecisionError('')
    setDecisionNotice('')
    setBusy(kind)
    const decision = { payload_sha256: selected.payload_sha256, authorization_version: selected.authorization_version }
    try {
      const plan = await (kind === 'approve' ? approvePlan : revokePlan)(goal.id, selected.id, decision)
      replace(plan)
      setDecisionNotice(kind === 'approve' ? t('plan_approved') : t('plan_revoked'))
    } catch (problem) {
      setWriteProblem(problem)
      const text = describeError(t, problem, 'decision')
      if (text) setDecisionError(text)
      /* 409 or an uncertain answer: reload the server's current version. The decision is never re-sent automatically. */
      if (isApiError(problem) && (problem.status === 409 || problem.uncertain)) {
        try { await reloadSelected(selected.id) } catch { setPlanRun(n => n + 1) }
      }
    } finally {
      setBusy('')
      setAuditRun(n => n + 1)
    }
  }

  async function reload() {
    if (!selected || busy !== '' || plans.status !== 'ready') return
    setDecisionError('')
    setDecisionNotice('')
    setBusy('reload')
    try { await reloadSelected(selected.id) }
    catch (problem) { setWriteProblem(problem); setDecisionError(describeError(t, problem, 'read')) }
    finally { setBusy('') }
  }

  async function loadMorePlans() {
    if (busy !== '' || plans.status !== 'ready' || !morePlans) return
    const controller = new AbortController()
    planPageAbort.current = controller
    setBusy('plan-page')
    setPlanPageError('')
    try {
      const rows = await listPlans(goal.id, controller.signal, planOffset)
      if (!mounted.current || controller.signal.aborted) return
      setPlans(previous => previous.status === 'ready'
        ? { status: 'ready', items: [...new Map([...previous.items, ...rows].map(item => [item.id, item])).values()] }
        : previous)
      setPlanOffset(previous => previous + rows.length)
      setMorePlans(rows.length === 100)
    } catch (problem) {
      if (!mounted.current || controller.signal.aborted) return
      setWriteProblem(problem)
      setPlanPageError(describeError(t, problem, 'read'))
    } finally { if (mounted.current && !controller.signal.aborted) setBusy('') }
  }

  async function loadMoreAudit() {
    if (busy !== '' || audit.status !== 'ready' || !moreAudit) return
    const controller = new AbortController()
    auditPageAbort.current = controller
    setBusy('audit-page')
    setAuditPageError('')
    try {
      const rows = await listAudit(goal.id, controller.signal, auditOffset)
      if (!mounted.current || controller.signal.aborted) return
      setAudit(previous => previous.status === 'ready'
        ? { status: 'ready', items: [...new Map([...previous.items, ...rows].map(item => [item.sequence, item])).values()] }
        : previous)
      setAuditOffset(previous => previous + rows.length)
      setMoreAudit(rows.length === 100)
    } catch (problem) {
      if (!mounted.current || controller.signal.aborted) return
      setWriteProblem(problem)
      setAuditPageError(describeError(t, problem, 'read'))
    } finally { if (mounted.current && !controller.signal.aborted) setBusy('') }
  }

  const modelBlock = !runtime.nebiusPreview ? t('build_no_model') : ''
  const searchBlock = !runtime.tavilyPreview ? t('build_no_search') : ''

  const auditCount = audit.status === 'ready' ? audit.items.length : 0

  /* Narrow column: start a preview and pick a plan. Wide column: the one plan being read and decided. The log folds below. */
  return <div className="stack">
    <UnlockNote problem={writeProblem} />
    <div className="outbound-layout">
      <div className="stack">
      <section className="panel">
        <div className="section-head"><h2>{t('build_title')}</h2></div>
        <h3>{t('build_clips')}</h3>
        {runtime.clips.length === 0 ? <p className="hint">{t('build_no_clips')} <a href="#evidence">{t('nav_evidence')}</a></p> : <ol className="clips">
          {runtime.clips.map((clip, index) => <li key={`${clip.evidence_id}:${clip.start_line}:${clip.end_line}`}>
            <span className="meta">clip-{index + 1} · {clip.filename} · L{clip.start_line}–L{clip.end_line}</span>
            <button type="button" className="secondary key" onClick={() => runtime.setClips(clips => clips.filter((_, at) => at !== index))}>{t('remove')}</button>
          </li>)}
        </ol>}
        {modelBlock && <p className="callout">{modelBlock}</p>}
        {searchBlock && <p className="callout">{searchBlock}</p>}
        {buildError && <p role="alert" className="error">{buildError}</p>}
        {buildNotice && <p role="status" className="notice">{buildNotice}</p>}
        <div className="actions">
          <button type="button" disabled={plans.status !== 'ready' || !canWrite || !runtime.nebiusPreview || runtime.clips.length === 0 || busy !== ''} onClick={() => void build('analyze')}>{busy === 'analyze' ? t('creating') : t('build_analyze')}</button>
          <button type="button" className="secondary" disabled={plans.status !== 'ready' || !canWrite || !runtime.tavilyPreview || busy !== ''} onClick={() => void build('search')}>{busy === 'search' ? t('creating') : t('build_search')}</button>
        </div>
        <p className="hint">{t('build_hint', { company: goal.company })}</p>
      </section>
      <section className="panel" aria-busy={plans.status === 'loading' || busy === 'plan-page'}>
        <div className="section-head"><h2>{t('plans_title')}</h2><button type="button" className="secondary" onClick={() => setPlanRun(n => n + 1)} disabled={plans.status === 'loading' || busy !== ''}>{t('refresh')}</button></div>
        {plans.status === 'loading' && <p>{t('plans_loading')}</p>}
        {plans.status === 'failed' && <>
          <p role="alert" className="error">{t('plans_failed')} {describeError(t, plans.problem, 'read')}</p>
          <UnlockNote problem={plans.problem} />
          <div className="actions"><button type="button" className="secondary" onClick={() => setPlanRun(n => n + 1)}>{t('retry')}</button></div>
        </>}
        {planPageError && <p role="alert" className="error">{planPageError}</p>}
        {plans.status === 'ready' && items.length === 0 && <p>{t('plans_empty')}</p>}
        <div className="plan-list">
        {items.map(plan => <article key={plan.id} className={plan.id === selectedId ? 'plan hot' : 'plan'} aria-current={plan.id === selectedId ? 'true' : undefined}>
          <h3>{PROVIDER_LABEL[plan.provider]} · {PURPOSE_LABEL[plan.purpose]}</h3>
          <p className="meta">
            <span className={`chip chip-${plan.status}`}>{OUTBOUND_STATUS[plan.status]}</span>
            <span className={`chip outcome-${plan.outcome}`}>{OUTCOME_LABEL[plan.outcome]}</span>
            {plan.approved_by && <span className="chip">{APPROVER_LABEL[plan.approved_by]}</span>}
          </p>
          <p className="meta">{utcStamp(plan.created_at)} · fingerprint {shortHash(plan.payload_sha256)}</p>
          <div className="actions"><button type="button" className="secondary" aria-pressed={plan.id === selectedId} disabled={busy !== ''} onClick={() => { setSelectedId(plan.id); setDecisionError(''); setDecisionNotice('') }}>{t('select')}</button></div>
        </article>)}
        </div>
        {morePlans && <button type="button" className="secondary" disabled={busy !== '' || plans.status !== 'ready'} onClick={() => void loadMorePlans()}>{busy === 'plan-page' ? t('plans_loading') : t('load_more_plans')}</button>}
      </section>
      </div>
      <section className="panel plan-detail">
        <div className="section-head"><h2>{t('plan_title')}</h2>{selected && <span className="chip chip-mono">{shortId(selected.id)}</span>}</div>
        {!selected ? <p>{t('plan_none')}</p> : <>
          <dl className="spec doc-spec">
            <div><dt>{t('plan_status')}</dt><dd><span className={`chip chip-${selected.status}`}>{OUTBOUND_STATUS[selected.status]}</span><span className={`chip outcome-${selected.outcome}`}>{OUTCOME_LABEL[selected.outcome]}</span>{selected.status === 'consumed' && <span className="hint">{t('plan_consumed_note')}</span>}</dd></div>
            <div><dt>{t('plan_destination')}</dt><dd><span className="chip">{PROVIDER_LABEL[selected.provider]}</span>{PURPOSE_LABEL[selected.purpose]}<code className="hash endpoint">{selected.endpoint}</code></dd></div>
            <div><dt>{t('plan_hash')}</dt><dd><code className="hash">{selected.payload_sha256}</code></dd></div>
            {selected.error_code && <div><dt>{t('plan_error')}</dt><dd><span className="chip chip-possible_conflict">{selected.error_code}</span></dd></div>}
          </dl>
          <p className="callout">{selected.warning}</p>
          <h3>{t('plan_payload')}</h3>
          <pre className="excerpt machine" tabIndex={0} aria-label={t('plan_payload')}>{prettyJson(selected.payload_json)}</pre>
          {decisionError && <p role="alert" className="error">{decisionError}</p>}
          {decisionNotice && <p role="status" className="notice">{decisionNotice}</p>}
          <div className="actions">
            {selected.status === 'pending' && <button type="button" disabled={!canWrite || busy !== ''} onClick={() => void decide('approve')}>{busy === 'approve' ? t('deciding') : t('plan_approve')}</button>}
            {(selected.status === 'pending' || selected.status === 'approved') && <button type="button" className="secondary" disabled={!canWrite || busy !== ''} onClick={() => void decide('revoke')}>{busy === 'revoke' ? t('deciding') : t('plan_revoke')}</button>}
            <button type="button" className="secondary" disabled={busy !== ''} onClick={() => void reload()}>{t('plan_reload')}</button>
          </div>
          <details className="quiet-details"><summary>{t('plan_more')}</summary>
            <dl className="spec doc-spec">
              <div><dt>{t('plan_version')}</dt><dd><span className="chip chip-mono">v{selected.authorization_version}</span></dd></div>
              <div><dt>{t('plan_created_at')}</dt><dd>{utcStamp(selected.created_at)}</dd></div>
              {selected.dispatch_started_at && <div><dt>{t('plan_started')}</dt><dd>{utcStamp(selected.dispatch_started_at)}</dd></div>}
              {selected.completed_at && <div><dt>{t('plan_completed')}</dt><dd>{utcStamp(selected.completed_at)}</dd></div>}
              {selected.clips.length > 0 && <div><dt>{t('plan_clips')}</dt><dd>{selected.clips.map((clip, index) => <span key={index} className="chip chip-mono">clip-{index + 1} · {shortId(clip.evidence_id)} · L{clip.start_line}–L{clip.end_line}</span>)}</dd></div>}
            </dl>
          </details>
        </>}
      </section>
    </div>
    <section className="panel audit-panel" aria-busy={audit.status === 'loading' || busy === 'audit-page'}>
      <details className="quiet-details">
        <summary><h2>{t('audit_title')}</h2>{audit.status === 'ready' && <span className="chip">{t('audit_count', { n: moreAudit ? `${auditCount}+` : String(auditCount) })}</span>}</summary>
        <div className="section-head"><p className="hint">{t('audit_note')}</p><button type="button" className="secondary" onClick={() => setAuditRun(n => n + 1)} disabled={audit.status === 'loading' || busy !== ''}>{t('refresh')}</button></div>
        {audit.status === 'loading' && <p>{t('audit_loading')}</p>}
        {audit.status === 'failed' && <>
          <p role="alert" className="error">{t('audit_failed')} {describeError(t, audit.problem, 'read')}</p>
          <UnlockNote problem={audit.problem} />
          <div className="actions"><button type="button" className="secondary" disabled={busy !== ''} onClick={() => setAuditRun(n => n + 1)}>{t('retry')}</button></div>
        </>}
        {auditPageError && <p role="alert" className="error">{auditPageError}</p>}
        {audit.status === 'ready' && audit.items.length === 0 && <p>{t('audit_empty')}</p>}
        {audit.status === 'ready' && audit.items.length > 0 && <ol className="audit" tabIndex={0} aria-label={t('audit_title')}>
          {audit.items.map(event => <li key={event.sequence} className={event.plan_id === selectedId ? 'hot' : undefined}>
            <span className={`chip audit-${event.event}`}>{AUDIT_LABEL[event.event]}</span>
            <span className="meta">#{event.sequence} · {shortId(event.plan_id)} · v{event.authorization_version} · {shortHash(event.payload_sha256)} · {utcStamp(event.created_at)}{event.error_code ? ` · ${event.error_code}` : ''}</span>
          </li>)}
        </ol>}
        {moreAudit && <button type="button" className="secondary" disabled={busy !== '' || audit.status !== 'ready'} onClick={() => void loadMoreAudit()}>{busy === 'audit-page' ? t('audit_loading') : t('load_more_audit')}</button>}
      </details>
    </section>
  </div>
}
