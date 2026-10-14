import { useEffect, useRef, useState } from 'react'
import {
  approveDraft, archiveCase, createCheck, createDraft, exportDraft, getCheck, getDraft, getExcerpt, getPlan,
  isApiError, listChecks, listDrafts, listJobs, listPlans, verifyContact,
  type AnalysisCheck, type CandidateItem, type DispatchJob, type DraftDetail, type EvidenceExcerpt,
  type Goal, type OutboundDetail, type OutboundReceipt, type VerifiedContact,
} from './api'
import { describeError } from './errors'
import { useT } from './i18n'
import {
  ANALYSIS_LABEL, ANALYSIS_LIMIT, CATEGORY_LABEL, DRAFT_STATUS, JOB_STATUS,
  PURPOSE_LABEL, shortHash, shortId, utcStamp,
} from './labels'
import { Fold, StepTabs, type StepItem } from './controls'
import { useRuntime } from './runtime'

type Loaded<T> = { status: 'loading' } | { status: 'ready'; items: T[] } | { status: 'failed'; problem: unknown }
type Busy = '' | 'check' | 'contact' | 'draft' | 'approve' | 'export' | 'archive' | 'reload' | 'draft-page' | 'plan-page' | 'check-page'
type StepId = 'case-review' | 'case-contact' | 'case-draft'
const SYNTHETIC_MODEL = 'nvidia/synthetic-test'

function clipRef(index: number) {
  return `clip-${index + 1}` as const
}

function searchUrls(result: Record<string, unknown> | null): string[] {
  const rows = result && Array.isArray(result.results) ? result.results : []
  return rows.flatMap(item => typeof item === 'object' && item !== null && 'url' in item && typeof item.url === 'string' ? [item.url] : [])
}

function candidateItems(result: Record<string, unknown> | null): Pick<CandidateItem, 'ref' | 'category' | 'commitment'>[] {
  const content = result && typeof result.content === 'object' && result.content !== null ? result.content as { items?: unknown } : null
  if (!Array.isArray(content?.items)) return []
  return content.items.filter((item): item is Pick<CandidateItem, 'ref' | 'category' | 'commitment'> =>
    typeof item === 'object' && item !== null && typeof item.ref === 'string' &&
    typeof item.category === 'string' && Object.hasOwn(CATEGORY_LABEL, item.category) &&
    ['explicit', 'partial', 'unclear', 'none'].includes(item.commitment))
}

function receiptModel(receipt: OutboundReceipt): string {
  try {
    const payload: unknown = JSON.parse(receipt.plan.payload_json)
    return typeof payload === 'object' && payload !== null && 'model' in payload && typeof payload.model === 'string' ? payload.model : 'Unknown'
  } catch { return 'Unknown' }
}

function UnlockNote({ problem }: { problem: unknown }) {
  const { t } = useT()
  if (!isApiError(problem) || problem.status !== 401) return null
  return <p className="callout"><a href="/local/unlock">{t('unlock_link')}</a></p>
}

export function LiveReview() {
  const { t } = useT()
  const runtime = useRuntime()
  if (runtime.preview) return <section className="panel"><h2>{t('review_title')}</h2><p className="callout">{t('review_preview')}</p></section>
  if (!runtime.active) return null
  return <GoalReview key={runtime.active.id} goal={runtime.active} />
}

function GoalReview({ goal }: { goal: Goal }) {
  const { t } = useT()
  const runtime = useRuntime()
  const canWrite = runtime.goalWrites
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      archiveAbort.current?.abort()
      draftPageAbort.current?.abort()
      planPageAbort.current?.abort()
      checkPageAbort.current?.abort()
    }
  }, [])
  const [writeProblem, setWriteProblem] = useState<unknown>(null)
  const [plans, setPlans] = useState<Loaded<OutboundDetail>>({ status: 'loading' })
  const [checks, setChecks] = useState<Loaded<AnalysisCheck>>({ status: 'loading' })
  const [drafts, setDrafts] = useState<Loaded<DraftDetail>>({ status: 'loading' })
  const [jobs, setJobs] = useState<Loaded<DispatchJob>>({ status: 'loading' })
  const [planRun, setPlanRun] = useState(0)
  const [planOffset, setPlanOffset] = useState(0)
  const [morePlans, setMorePlans] = useState(false)
  const [planPageError, setPlanPageError] = useState('')
  const planPageAbort = useRef<AbortController | null>(null)
  const [checkRun, setCheckRun] = useState(0)
  const [checkOffset, setCheckOffset] = useState(0)
  const [checkPageStale, setCheckPageStale] = useState(false)
  const [moreChecks, setMoreChecks] = useState(false)
  const [checkPageError, setCheckPageError] = useState('')
  const checkPageAbort = useRef<AbortController | null>(null)
  const [draftRun, setDraftRun] = useState(0)
  const [draftOffset, setDraftOffset] = useState(0)
  const [moreDrafts, setMoreDrafts] = useState(false)
  const draftPageAbort = useRef<AbortController | null>(null)
  const [jobRun, setJobRun] = useState(0)
  const [analyzeId, setAnalyzeId] = useState('')
  const [receipt, setReceipt] = useState<OutboundReceipt | null>(null)
  const [excerpts, setExcerpts] = useState<EvidenceExcerpt[]>([])
  const [commitment, setCommitment] = useState('clip-1')
  const [observation, setObservation] = useState('clip-2')
  const [sameAccount, setSameAccount] = useState(false)
  const [chronology, setChronology] = useState(false)
  const [searchId, setSearchId] = useState('')
  const [searchReceipt, setSearchReceipt] = useState<OutboundReceipt | null>(null)
  const [contactUrl, setContactUrl] = useState('')
  const [domain, setDomain] = useState('')
  const [official, setOfficial] = useState(false)
  const [contact, setContact] = useState<VerifiedContact | null>(null)
  const [checkId, setCheckId] = useState<string | null>(null)
  const [draftId, setDraftId] = useState<string | null>(null)
  const [busy, setBusy] = useState<Busy>('')
  const [checkError, setCheckError] = useState('')
  const [checkNotice, setCheckNotice] = useState('')
  const [contactError, setContactError] = useState('')
  const [contactNotice, setContactNotice] = useState('')
  const [draftError, setDraftError] = useState('')
  const [draftNotice, setDraftNotice] = useState('')
  const [jobsOpen, setJobsOpen] = useState(false)
  /* null follows the records: the form is open only while the goal has no comparison. */
  const [builderOpen, setBuilderOpen] = useState<boolean | null>(null)
  const [step, setStep] = useState<StepId>('case-review')
  const [archiveOk, setArchiveOk] = useState(false)
  const [archiveError, setArchiveError] = useState('')
  const [archiveNotice, setArchiveNotice] = useState('')
  const archiveAbort = useRef<AbortController | null>(null)
  const locked = busy !== '' || plans.status !== 'ready' || checks.status !== 'ready' || drafts.status !== 'ready'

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
    setChecks({ status: 'loading' })
    setMoreChecks(false)
    setCheckPageError('')
    listChecks(goal.id, controller.signal)
      .then(items => {
        if (controller.signal.aborted) return
        setChecks({ status: 'ready', items })
        setCheckId(previous => previous ?? items[0]?.id ?? null)
        setCheckOffset(items.length)
        setCheckPageStale(false)
        setMoreChecks(items.length === 100)
      })
      .catch((problem: unknown) => { if (!controller.signal.aborted) setChecks({ status: 'failed', problem }) })
    return () => controller.abort()
  }, [goal.id, checkRun])

  useEffect(() => {
    const controller = new AbortController()
    setDrafts({ status: 'loading' })
    setMoreDrafts(false)
    listDrafts(goal.id, controller.signal)
      .then(items => {
        if (controller.signal.aborted) return
        setDrafts({ status: 'ready', items })
        setDraftOffset(items.length)
        setMoreDrafts(items.length === 100)
      })
      .catch((problem: unknown) => { if (!controller.signal.aborted) setDrafts({ status: 'failed', problem }) })
    return () => controller.abort()
  }, [goal.id, draftRun])

  useEffect(() => {
    const controller = new AbortController()
    setJobs({ status: 'loading' })
    listJobs(goal.id, controller.signal)
      .then(items => setJobs({ status: 'ready', items }))
      .catch((problem: unknown) => { if (!controller.signal.aborted) setJobs({ status: 'failed', problem }) })
    return () => controller.abort()
  }, [goal.id, jobRun])

  const planItems = plans.status === 'ready' ? plans.items : []
  const analyses = planItems.filter(plan => plan.purpose === 'analyze' && plan.outcome === 'succeeded')
  const searches = planItems.filter(plan => plan.purpose === 'public_company_search' && plan.outcome === 'succeeded')
  const checkItems = checks.status === 'ready' ? checks.items : []
  const draftItems = drafts.status === 'ready' ? drafts.items : []
  const selectedCheck = checkItems.find(item => item.id === checkId) ?? null
  const selectedDraft = draftItems.find(item => item.id === draftId) ?? null

  const analysisReady = receipt?.plan.id === analyzeId && excerpts.length >= 2
  const searchReady = searchReceipt?.plan.id === searchId

  function resetAttestations() { setSameAccount(false); setChronology(false) }
  function resetContact() {
    setOfficial(false); setContact(null); setContactNotice(''); setContactError('')
  }

  useEffect(() => {
    if (!analyzeId) {
      setReceipt(null)
      setExcerpts(current => current.length === 0 ? current : [])
      return
    }
    const controller = new AbortController()
    getPlan(goal.id, analyzeId, controller.signal)
      .then(async next => {
        const ranges = await Promise.all(next.plan.clips.map(clip =>
          getExcerpt(goal.id, clip.evidence_id, clip.start_line, clip.end_line, controller.signal)))
        if (controller.signal.aborted) return
        setReceipt(next)
        setExcerpts(ranges)
      })
      .catch((problem: unknown) => { if (!controller.signal.aborted) { setCheckError(describeError(t, problem, 'read')); setWriteProblem(problem) } })
    return () => controller.abort()
  }, [goal.id, analyzeId])

  useEffect(() => {
    if (!searchId) { setSearchReceipt(null); return }
    const controller = new AbortController()
    getPlan(goal.id, searchId, controller.signal)
      .then(next => { if (!controller.signal.aborted) setSearchReceipt(next) })
      .catch((problem: unknown) => { if (!controller.signal.aborted) { setContactError(describeError(t, problem, 'read')); setWriteProblem(problem) } })
    return () => controller.abort()
  }, [goal.id, searchId])

  function replaceCheck(item: AnalysisCheck) {
    setChecks(previous => {
      const current = previous.status === 'ready' ? previous.items : []
      return { status: 'ready', items: [item, ...current.filter(row => row.id !== item.id)] }
    })
    setCheckId(item.id)
  }

  function replaceDraft(item: DraftDetail) {
    setDrafts(previous => {
      const current = previous.status === 'ready' ? previous.items : []
      return { status: 'ready', items: [item, ...current.filter(row => row.id !== item.id)] }
    })
    setDraftId(item.id)
  }

  async function submitCheck() {
    if (!canWrite || locked || !analysisReady) return
    setCheckError('')
    setCheckNotice('')
    setBusy('check')
    try {
      replaceCheck(await createCheck(goal.id, {
        plan_id: analyzeId, commitment_ref: commitment, observation_ref: observation,
        same_account_confirmed: sameAccount, chronology_confirmed: chronology,
      }))
      // The idempotent API may return an older row. Rebase before the next page;
      // incrementing offset here could skip history when nothing was inserted.
      setCheckPageStale(true)
      setCheckNotice(t('check_created'))
      setBuilderOpen(false)
    } catch (problem) {
      if (!mounted.current) return
      setWriteProblem(problem)
      const text = describeError(t, problem, 'check')
      if (text) setCheckError(text)
      if (isApiError(problem) && problem.uncertain) setCheckRun(n => n + 1)
    } finally { setBusy('') }
  }

  async function submitContact() {
    if (!canWrite || locked || !searchReady || !official) return
    setContactError('')
    setContactNotice('')
    setBusy('contact')
    try {
      const saved = await verifyContact(goal.id, {
        search_plan_id: searchId, url: contactUrl, official_domain: domain, user_confirmed_official: true,
      })
      setContact(saved)
      setContactNotice(t('contact_saved'))
    } catch (problem) {
      if (!mounted.current) return
      setWriteProblem(problem)
      const text = describeError(t, problem, 'contact')
      if (text) setContactError(text)
    } finally { setBusy('') }
  }

  async function submitDraft() {
    if (!canWrite || locked || !selectedCheck || selectedCheck.status !== 'possible_conflict') return
    setDraftError('')
    setDraftNotice('')
    setBusy('draft')
    try {
      replaceDraft(await createDraft(goal.id, { check_id: selectedCheck.id, contact_id: contact?.id ?? null }))
      setDraftOffset(previous => previous + 1)
      setDraftNotice(t('draft_created'))
      if (mounted.current) focusSection('case-draft')
    } catch (problem) {
      if (!mounted.current) return
      setWriteProblem(problem)
      const text = describeError(t, problem, 'draft')
      if (text) setDraftError(text)
      if (isApiError(problem) && problem.uncertain) setDraftRun(n => n + 1)
    } finally { setBusy('') }
  }

  async function decideDraft() {
    if (!canWrite || locked || !selectedDraft) return
    setDraftError('')
    setDraftNotice('')
    setBusy('approve')
    try {
      replaceDraft(await approveDraft(goal.id, selectedDraft.id, {
        version: selectedDraft.version, content_sha256: selectedDraft.content_sha256,
      }))
      setDraftNotice(t('draft_approved'))
    } catch (problem) {
      if (!mounted.current) return
      setWriteProblem(problem)
      const text = describeError(t, problem, 'draft')
      if (text) setDraftError(text)
      if (isApiError(problem) && (problem.status === 409 || problem.uncertain)) {
        try { replaceDraft(await getDraft(goal.id, selectedDraft.id)) } catch { setDraftRun(n => n + 1) }
      }
    } finally { setBusy('') }
  }

  async function downloadDraft() {
    if (!canWrite || locked || !selectedDraft || selectedDraft.status === 'draft') return
    setDraftError('')
    setDraftNotice('')
    setBusy('export')
    try {
      const file = await exportDraft(goal.id, selectedDraft.id)
      if (!mounted.current) return
      const url = URL.createObjectURL(new Blob([file.body], { type: 'text/plain;charset=utf-8' }))
      const link = document.createElement('a')
      link.href = url
      link.download = file.filename
      link.rel = 'noopener'
      document.body.appendChild(link)
      link.click()
      link.remove()
      URL.revokeObjectURL(url)
      replaceDraft(await getDraft(goal.id, selectedDraft.id))
      setDraftNotice(t('draft_exported'))
    } catch (problem) {
      if (!mounted.current) return
      setWriteProblem(problem)
      setDraftError(t('draft_export_fail') + ' ' + describeError(t, problem, 'export'))
      try { if (selectedDraft) replaceDraft(await getDraft(goal.id, selectedDraft.id)) } catch { setDraftRun(n => n + 1) }
    } finally { setBusy('') }
  }

  async function downloadArchive() {
    if (!canWrite || !archiveOk || busy !== '') return
    setArchiveError('')
    setArchiveNotice('')
    setBusy('archive')
    archiveAbort.current?.abort()
    const controller = new AbortController()
    archiveAbort.current = controller
    try {
      const file = await archiveCase(goal.id, controller.signal)
      if (!mounted.current || controller.signal.aborted) return
      const url = URL.createObjectURL(file.body)
      const link = document.createElement('a')
      link.href = url
      link.download = file.filename
      link.rel = 'noopener'
      document.body.appendChild(link)
      link.click()
      link.remove()
      URL.revokeObjectURL(url)
      setArchiveNotice(t('archive_done'))
    } catch (problem) {
      if (!mounted.current || (isApiError(problem) && problem.kind === 'aborted')) return
      setWriteProblem(problem)
      setArchiveError(t('archive_fail') + ' ' + describeError(t, problem, 'archive'))
    } finally { if (mounted.current) setBusy('') }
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

  async function loadMoreChecks() {
    if (busy !== '' || checks.status !== 'ready' || !moreChecks) return
    const controller = new AbortController()
    checkPageAbort.current = controller
    setBusy('check-page')
    setCheckPageError('')
    try {
      const first = checkPageStale ? await listChecks(goal.id, controller.signal) : []
      const offset = checkPageStale ? first.length : checkOffset
      const rows = checkPageStale && first.length < 100 ? [] : await listChecks(goal.id, controller.signal, offset)
      if (!mounted.current || controller.signal.aborted) return
      setChecks(previous => previous.status === 'ready'
        ? { status: 'ready', items: [...new Map([...previous.items, ...first, ...rows].map(item => [item.id, item])).values()] }
        : previous)
      setCheckOffset(offset + rows.length)
      setCheckPageStale(false)
      setMoreChecks(rows.length === 100)
    } catch (problem) {
      if (!mounted.current || controller.signal.aborted) return
      setWriteProblem(problem)
      setCheckPageError(describeError(t, problem, 'read'))
    } finally { if (mounted.current && !controller.signal.aborted) setBusy('') }
  }

  async function loadMoreDrafts() {
    if (busy !== '' || drafts.status !== 'ready' || !moreDrafts) return
    const controller = new AbortController()
    draftPageAbort.current = controller
    setBusy('draft-page')
    setDraftError('')
    try {
      const rows = await listDrafts(goal.id, controller.signal, draftOffset)
      if (!mounted.current || controller.signal.aborted) return
      setDrafts(previous => previous.status === 'ready'
        ? { status: 'ready', items: [...new Map([...previous.items, ...rows].map(item => [item.id, item])).values()] }
        : previous)
      setDraftOffset(previous => previous + rows.length)
      setMoreDrafts(rows.length === 100)
    } catch (problem) {
      if (!mounted.current || controller.signal.aborted) return
      setWriteProblem(problem)
      setDraftError(describeError(t, problem, 'read'))
    } finally { if (mounted.current && !controller.signal.aborted) setBusy('') }
  }

  const urls = searchUrls(searchReceipt?.result ?? null)
  const modelItems = candidateItems(receipt?.result ?? null)
  const sessionProblem = [writeProblem,
    plans.status === 'failed' ? plans.problem : null,
    checks.status === 'failed' ? checks.problem : null,
    drafts.status === 'failed' ? drafts.problem : null,
    jobs.status === 'failed' ? jobs.problem : null,
  ].find(problem => isApiError(problem) && problem.status === 401) ?? null
  const reviewLoading = [plans.status, checks.status, drafts.status].includes('loading')
  const reviewFailed = [plans.status, checks.status, drafts.status].includes('failed')
  const blockers = reviewLoading || reviewFailed ? [] : selectedDraft
    ? (!selectedDraft.recipient_url ? [t('block_contact')] : [])
    : [
      plans.status === 'ready' && analyses.length === 0 && !selectedCheck ? t('block_no_analysis') : '',
      analyzeId !== '' && receipt?.plan.id === analyzeId && excerpts.length < 2 ? t('block_two_sources') : '',
      analyzeId !== '' && !(sameAccount && chronology) ? t('block_identity_time') : '',
      selectedCheck?.status === 'possible_conflict' && !contact ? t('block_contact') : '',
    ].filter(Boolean)
  const next = reviewLoading ? t('next_loading') : reviewFailed ? t('next_failed')
    : selectedDraft ? selectedDraft.status !== 'draft' ? t('next_export_draft')
      : selectedDraft.recipient_url ? t('next_approve_draft') : t('block_contact')
    : selectedCheck?.status === 'possible_conflict' ? t('next_create_draft')
      : checkItems.length > 0 ? t('next_review_check')
        : t('next_create_check')

  /* One step is shown at a time. Each tab reports what the saved records say, not what the page assumes. */
  const steps: readonly StepItem<StepId>[] = [
    { id: 'case-review', label: t('case_review'), status: selectedCheck ? ANALYSIS_LABEL[selectedCheck.status] : checks.status === 'ready' ? t('step_none') : '', tone: selectedCheck ? (selectedCheck.status === 'possible_conflict' ? 'warn' : 'info') : 'none' },
    { id: 'case-contact', label: t('case_contact'), status: contact ? t('step_contact_ok') : draftItems.some(item => item.recipient_url) ? t('step_contact_draft') : t('step_contact_missing'), tone: contact ? 'done' : 'none' },
    { id: 'case-draft', label: t('case_draft'), status: selectedDraft ? DRAFT_STATUS[selectedDraft.status] : drafts.status !== 'ready' ? '' : draftItems.length === 0 ? t('step_none') : t('step_saved', { n: String(draftItems.length) }), tone: selectedDraft && selectedDraft.status !== 'draft' ? 'done' : 'none' },
  ]

  const showBuilder = builderOpen ?? (checks.status === 'ready' && checkItems.length === 0)
  const showHistory = checks.status === 'failed' || checkItems.length > 1 || moreChecks || checkPageError !== ''

  function focusSection(id: StepId) {
    setStep(id)
    /* The panel is unhidden by the state change above; focus it once that has rendered. */
    requestAnimationFrame(() => document.getElementById(id)?.focus({ preventScroll: true }))
  }

  return <div className="stack review-stack">
    <UnlockNote problem={sessionProblem} />
    {jobs.status === 'ready' && jobs.items.length >= 100 && <p className="callout">{t('record_window')}</p>}
    {plans.status === 'failed' && <div className="panel">
      <p role="alert" className="error">{describeError(t, plans.problem, 'read')}</p>
      <button type="button" disabled={busy !== ''} onClick={() => setPlanRun(n => n + 1)}>{t('retry')}</button>
    </div>}
    <section className="panel next-panel" aria-label={t('next_title')}>
      <p><strong>{t('next_title')}</strong>{next}</p>
      {blockers.length > 0 && <ul className="blockers">{blockers.map(item => <li key={item}>{item}</li>)}</ul>}
    </section>
    <StepTabs label={t('review_title')} value={step} onChange={setStep} items={steps} />
    <div className={checkItems.length === 0 ? 'case-comparison build-first' : 'case-comparison'} id="case-review" role="tabpanel" aria-labelledby="step-tab-case-review" tabIndex={-1} hidden={step !== 'case-review'}>
      <section className="panel case-result">
        <div className="section-head">
          <h2>{t('check_title')}</h2>
          <div className="actions"><button type="button" disabled={!canWrite || locked || selectedCheck?.status !== 'possible_conflict'} onClick={() => void submitDraft()}>{busy === 'draft' ? t('creating') : t('create_draft')}</button></div>
        </div>
        {checkNotice && <p role="status" className="notice">{checkNotice}</p>}
        {!selectedCheck ? <p>{checks.status === 'loading' ? t('checks_loading') : checks.status === 'ready' && checkItems.length === 0 ? t('checks_empty') : t('check_none')}</p> : <CheckDetail check={selectedCheck} />}
        {selectedCheck && selectedCheck.status !== 'possible_conflict' && <p className="hint">{t('draft_need_conflict')}</p>}
      </section>
      {showHistory && <section className="panel case-history" aria-busy={checks.status === 'loading' || busy === 'check-page'}>
        <div className="section-head"><h2>{t('checks_title')}</h2><button type="button" className="secondary" disabled={busy !== '' || checks.status === 'loading'} onClick={() => setCheckRun(n => n + 1)}>{t('refresh')}</button></div>
        {checks.status === 'loading' && <p>{t('checks_loading')}</p>}
        {checks.status === 'failed' && <>
          <p role="alert" className="error">{t('checks_failed')} {describeError(t, checks.problem, 'read')}</p>
          <div className="actions"><button type="button" className="secondary" onClick={() => setCheckRun(n => n + 1)}>{t('retry')}</button></div>
        </>}
        {checkPageError && <p role="alert" className="error">{checkPageError}</p>}
        <div className="history-rows">{checkItems.map(item => <article key={item.id} className={item.id === checkId ? 'plan hot' : 'plan'}>
          <h3>{ANALYSIS_LABEL[item.status]}</h3>
          <p className="meta"><span className={`chip chip-${item.status}`}>{ANALYSIS_LABEL[item.status]}</span>{item.commitment_ref} → {item.observation_ref} · {utcStamp(item.created_at)}</p>
          <div className="actions"><button type="button" className="secondary" disabled={locked} aria-pressed={item.id === checkId} onClick={() => { setCheckId(item.id); setCheckError(''); setCheckNotice('') }}>{t('select')}</button></div>
        </article>)}</div>
        {moreChecks && <button type="button" className="secondary" disabled={busy !== '' || checks.status !== 'ready'} onClick={() => void loadMoreChecks()}>{busy === 'check-page' ? t('checks_loading') : t('load_more_checks')}</button>}
      </section>}
      <Fold className="case-prepare" title={t('new_check')} open={showBuilder} onOpen={setBuilderOpen}>
        {morePlans && <p className="hint">{t('plan_window')}</p>}
        {planPageError && <p role="alert" className="error">{planPageError}</p>}
        {morePlans && <button type="button" className="secondary" disabled={busy !== '' || plans.status !== 'ready'} onClick={() => void loadMorePlans()}>{busy === 'plan-page' ? t('plans_loading') : t('load_more_plans')}</button>}
        {analyses.length === 0 ? <p className="callout">{t('build_check_none')}</p> : <>
          <label className="field-inline">{t('build_check_plan')}
            <select value={analyzeId} disabled={locked} onChange={event => { setAnalyzeId(event.target.value); setReceipt(null); setExcerpts([]); resetAttestations(); setCommitment('clip-1'); setObservation('clip-2'); setCheckError(''); setCheckNotice('') }}>
              <option value="">{t('select')}</option>
              {analyses.map(plan => <option key={plan.id} value={plan.id}>{PURPOSE_LABEL[plan.purpose]} · {shortId(plan.id)} · {utcStamp(plan.completed_at ?? plan.created_at)}</option>)}
            </select>
          </label>
          {receipt && <p className="meta">{t('check_model')} {receiptModel(receipt)} · {receiptModel(receipt) === SYNTHETIC_MODEL ? t('model_offline') : t('model_unverified')}</p>}
          {excerpts.map((excerpt, index) => {
            const ref = clipRef(index)
            const item = modelItems.find(row => row.ref === ref)
            return <article key={`${ref}:${excerpt.evidence_id}:${excerpt.locator}`} className="citation-card">
              <p className="meta">{ref} · L{excerpt.start_line}–{excerpt.end_line} · {shortId(excerpt.evidence_id)}</p>
              <pre className="excerpt">{excerpt.text}</pre>
              {item && <p className="meta">{CATEGORY_LABEL[item.category]} · {item.commitment}</p>}
            </article>
          })}
          {excerpts.length >= 2 && <div className="range-row">
            <label className="field-inline">{t('build_check_commitment')}
              <select value={commitment} disabled={locked} onChange={event => { setCommitment(event.target.value); resetAttestations() }}>
                {excerpts.map((_, index) => <option key={clipRef(index)} value={clipRef(index)}>{clipRef(index)}</option>)}
              </select>
            </label>
            <label className="field-inline">{t('build_check_observation')}
              <select value={observation} disabled={locked} onChange={event => { setObservation(event.target.value); resetAttestations() }}>
                {excerpts.map((_, index) => <option key={clipRef(index)} value={clipRef(index)}>{clipRef(index)}</option>)}
              </select>
            </label>
          </div>}
          <label className="switch">
            <input type="checkbox" checked={sameAccount} disabled={locked || !analysisReady} onChange={event => setSameAccount(event.target.checked)} />
            {t('confirm_account')}
          </label>
          <label className="switch">
            <input type="checkbox" checked={chronology} disabled={locked || !analysisReady} onChange={event => setChronology(event.target.checked)} />
            {t('confirm_time')}
          </label>
          <p className="hint">{t('confirm_hint')}</p>
        </>}
        {checkError && <p role="alert" className="error">{checkError}</p>}
        <div className="actions">
          <button type="button" disabled={!canWrite || locked || !analysisReady} onClick={() => void submitCheck()}>{busy === 'check' ? t('creating') : t('create_check')}</button>
        </div>
      </Fold>
    </div>
    <div className="case-contact" id="case-contact" role="tabpanel" aria-labelledby="step-tab-case-contact" tabIndex={-1} hidden={step !== 'case-contact'}>
      <section className="panel">
        <div className="section-head"><h2>{t('contact_title')}</h2></div>
        {searches.length === 0 ? <p className="callout">{t('contact_none')}</p> : <>
          <label className="field-inline">{t('contact_search')}
            <select value={searchId} disabled={locked} onChange={event => { setSearchId(event.target.value); setSearchReceipt(null); setContactUrl(''); setDomain(''); resetContact() }}>
              <option value="">{t('select')}</option>
              {searches.map(plan => <option key={plan.id} value={plan.id}>{shortId(plan.id)} · {utcStamp(plan.completed_at ?? plan.created_at)}</option>)}
            </select>
          </label>
          {urls.length > 0 && <div className="candidate-list">
            <p className="hint">{t('contact_candidates')}</p>
            {urls.map(url => <div key={url} className="candidate">
              <code className="hash">{url}</code>
              <button type="button" className="secondary key" disabled={locked} onClick={() => { setContactUrl(url); resetContact() }}>{t('contact_use')}</button>
            </div>)}
          </div>}
          <label className="field-inline">{t('contact_url')}<input type="text" value={contactUrl} disabled={locked} onChange={event => { setContactUrl(event.target.value); resetContact() }} autoComplete="off" /></label>
          <label className="field-inline">{t('contact_domain')}<input type="text" value={domain} disabled={locked} onChange={event => { setDomain(event.target.value); resetContact() }} autoComplete="off" /></label>
          <label className="switch">
            <input type="checkbox" checked={official} disabled={locked || !searchReady} onChange={event => setOfficial(event.target.checked)} />
            {t('contact_confirm')}
          </label>
          <p className="hint">{t('contact_hint')}</p>
        </>}
        {contact && <p className="meta">{contact.url} · {contact.official_domain} · {utcStamp(contact.verified_at)}</p>}
        {contactError && <p role="alert" className="error">{contactError}</p>}
        {contactNotice && <p role="status" className="notice">{contactNotice}</p>}
        <div className="actions">
          <button type="button" disabled={!canWrite || locked || !searchReady || !official || !contactUrl || !domain} onClick={() => void submitContact()}>{busy === 'contact' ? t('creating') : t('contact_verify')}</button>
        </div>
      </section>
    </div>
    <div className="compare case-drafts" id="case-draft" role="tabpanel" aria-labelledby="step-tab-case-draft" tabIndex={-1} hidden={step !== 'case-draft'}>
      <section className="panel" aria-busy={drafts.status === 'loading' || busy === 'draft-page'}>
        <div className="section-head"><h2>{t('drafts_title')}</h2><button type="button" className="secondary" disabled={busy !== '' || drafts.status === 'loading'} onClick={() => setDraftRun(n => n + 1)}>{t('refresh')}</button></div>
        {moreDrafts && <p className="hint">{t('draft_window')}</p>}
        {drafts.status === 'loading' && <p>{t('drafts_loading')}</p>}
        {drafts.status === 'failed' && <>
          <p role="alert" className="error">{t('drafts_failed')} {describeError(t, drafts.problem, 'read')}</p>
          <div className="actions"><button type="button" className="secondary" onClick={() => setDraftRun(n => n + 1)}>{t('retry')}</button></div>
        </>}
        {drafts.status === 'ready' && draftItems.length === 0 && <p>{t('drafts_empty')}</p>}
        {draftError && <p role="alert" className="error">{draftError}</p>}
        {draftNotice && <p role="status" className="notice">{draftNotice}</p>}
        {draftItems.map(item => <article key={item.id} className={item.id === draftId ? 'plan hot' : 'plan'}>
          <h3>{DRAFT_STATUS[item.status]}</h3>
          <p className="meta"><span className={`chip chip-${item.status}`}>{DRAFT_STATUS[item.status]}</span>{item.recipient_url ?? t('contact_unknown')} · {shortHash(item.content_sha256)}</p>
          <div className="actions"><button type="button" className="secondary" disabled={locked} aria-pressed={item.id === draftId} onClick={() => { setDraftId(item.id); setDraftError(''); setDraftNotice('') }}>{t('select')}</button></div>
        </article>)}
        {moreDrafts && <button type="button" className="secondary" disabled={busy !== '' || drafts.status !== 'ready'} onClick={() => void loadMoreDrafts()}>{busy === 'draft-page' ? t('drafts_loading') : t('load_more_drafts')}</button>}
      </section>
      <section className="panel draft-detail">
        <div className="section-head"><h2>{t('draft_title')}</h2>{selectedDraft && <span className="chip chip-mono">{shortId(selectedDraft.id)}</span>}</div>
        {!selectedDraft ? <p>{t('draft_none')}</p> : <DraftCard draft={selectedDraft} goal={goal} check={checkItems.find(item => item.id === selectedDraft.check_id) ?? null} />}
        {selectedDraft && <div className="actions">
          {selectedDraft.status === 'draft' && <button type="button" disabled={!canWrite || locked || !selectedDraft.recipient_url} onClick={() => void decideDraft()}>{busy === 'approve' ? t('deciding') : t('draft_approve')}</button>}
          {selectedDraft.status !== 'draft' && <button type="button" className="secondary" disabled={!canWrite || locked} onClick={() => void downloadDraft()}>{busy === 'export' ? t('creating') : t('draft_export')}</button>}
        </div>}
      </section>
    </div>

    <details className="quiet-details case-archive">
      <summary>{t('case_more')}</summary>
      <section className="panel">
        <h3>{t('archive_title')}</h3>
        <p className="hint">{t('archive_hint')}</p>
        <label className="switch">
          <input type="checkbox" checked={archiveOk} disabled={!canWrite || busy !== ''} onChange={event => setArchiveOk(event.target.checked)} />
          {t('archive_confirm')}
        </label>
        {archiveError && <p role="alert" className="error">{archiveError}</p>}
        {archiveNotice && <p role="status" className="notice">{archiveNotice}</p>}
        <div className="actions"><button type="button" disabled={!canWrite || !archiveOk || busy !== ''} onClick={() => void downloadArchive()}>{busy === 'archive' ? t('archive_busy') : t('archive_button')}</button></div>
      </section>
    </details>
    <Fold title={t('fold_jobs')} open={jobsOpen} onOpen={setJobsOpen}>
      <section className="panel" aria-busy={jobs.status === 'loading'}>
        <div className="section-head"><h2>{t('jobs_title')}</h2><button type="button" className="secondary" disabled={busy !== ''} onClick={() => { setJobRun(n => n + 1); setPlanRun(n => n + 1) }}>{t('refresh')}</button></div>
        <p className="hint">{t('jobs_started')}</p>
        {jobs.status === 'failed' && <>
          <p role="alert" className="error">{t('jobs_failed')} {describeError(t, jobs.problem, 'read')}</p>
          <div className="actions"><button type="button" className="secondary" onClick={() => setJobRun(n => n + 1)}>{t('retry')}</button></div>
        </>}
        {jobs.status === 'ready' && jobs.items.length === 0 && <p>{t('jobs_empty')}</p>}
        {jobs.status === 'ready' && jobs.items.map(job => <article key={job.id} className="plan">
          <h3>{JOB_STATUS[job.status]}</h3>
          <p className="meta">{shortId(job.id)} · {shortId(job.plan_id)} · {job.attempts} · {utcStamp(job.created_at)}{job.error_code ? ` · ${job.error_code}` : ''}</p>
          {job.error_code === 'dispatch_uncertain_or_failed' && <p className="callout">{t('jobs_uncertain')}</p>}
        </article>)}
      </section>
    </Fold>
  </div>
}

function CheckDetail({ check }: { check: AnalysisCheck }) {
  const { t } = useT()
  return <div className="stack">
    <div className="finding-head">
      <strong className={`finding-status chip-${check.status}`}>{ANALYSIS_LABEL[check.status]}</strong>
      <p>{check.reason}</p>
      <span className="hint">{check.model_id === SYNTHETIC_MODEL ? t('model_offline') : t('model_unverified')}</span>
    </div>
    <CitationList check={check} />
    <p className="hint finding-limit">{ANALYSIS_LIMIT[check.status]}</p>
    <details className="quiet-details method-details"><summary>{t('case_method')}</summary>
    <p className="hint citation-limit">{t('citation_semantics')}</p>
    <dl className="spec doc-spec">
      <div><dt>{t('plan_status')}</dt><dd><span className={`chip chip-${check.status}`}>{ANALYSIS_LABEL[check.status]}</span></dd></div>
      <div><dt>{t('check_rule')}</dt><dd><span className="chip chip-mono">{check.rule_version}</span></dd></div>
      <div><dt>{t('check_model')}</dt><dd>
        <span className="chip chip-mono">{check.model_id}</span>
      </dd></div>
      <div><dt>{t('check_attest')}</dt><dd>
        <span className={`chip ${check.same_account_confirmed ? 'chip-keep' : 'chip-unknown'}`}>{check.same_account_confirmed ? t('attest_account') : t('attest_no')}</span>
        <span className={`chip ${check.chronology_confirmed ? 'chip-keep' : 'chip-unknown'}`}>{check.chronology_confirmed ? t('attest_time') : t('attest_no')}</span>
      </dd></div>
    </dl>
    <p className="callout">{check.warning}</p>
    </details>
  </div>
}

function DraftCard({ draft, goal, check }: { draft: DraftDetail; goal: Goal; check: AnalysisCheck | null }) {
  const { t } = useT()
  return <div className="stack">
    <p className="draft-recipient"><span className={`chip chip-${draft.status}`}>{DRAFT_STATUS[draft.status]}</span> · {t('draft_recipient')}: {draft.recipient_url ?? t('contact_unknown')}</p>
    <label>{t('draft_body')}<textarea readOnly value={draft.body} rows={12} /></label>
    <p className="hint">{draft.warning}</p>
    <details className="quiet-details"><summary>{t('case_draft_details')}</summary>
    <dl className="spec doc-spec">
      <div><dt>{t('plan_status')}</dt><dd><span className={`chip chip-${draft.status}`}>{DRAFT_STATUS[draft.status]}</span></dd></div>
      <div><dt>{t('draft_recipient')}</dt><dd>{draft.recipient_url ? <code className="hash">{draft.recipient_url}</code> : <span className="chip chip-unknown">{t('contact_unknown')}</span>}</dd></div>
      <div><dt>{t('draft_version')}</dt><dd><span className="chip chip-mono">v{draft.version}</span></dd></div>
      <div><dt>{t('draft_hash')}</dt><dd><code className="hash">{draft.content_sha256}</code></dd></div>
      <div><dt>{t('draft_scopes')}</dt><dd>
        {goal.stop_scope.map(item => <span key={item} className="chip chip-stop">{item}</span>)}
        {goal.preserve_scope.map(item => <span key={item} className="chip chip-keep">{item}</span>)}
      </dd></div>
      <div><dt>{t('citations')}</dt><dd>{draft.evidence_ids.map(id => <span key={id} className="chip chip-mono">{shortId(id)}</span>)}</dd></div>
    </dl>
    <p className="hint">{t('draft_readonly')}</p>
    </details>
    <details className="quiet-details"><summary>{t('citations')}</summary>
      <DraftCitations key={`${goal.id}:${draft.check_id}`} goalId={goal.id} checkId={draft.check_id} known={check} />
      <p className="hint citation-limit">{t('citation_semantics')}</p>
    </details>
  </div>
}

function DraftCitations({ goalId, checkId, known }: { goalId: string; checkId: string; known: AnalysisCheck | null }) {
  const { t } = useT()
  const [loaded, setLoaded] = useState<Loaded<AnalysisCheck>>({ status: 'loading' })
  const [run, setRun] = useState(0)
  useEffect(() => {
    if (known) return
    const controller = new AbortController()
    setLoaded({ status: 'loading' })
    getCheck(goalId, checkId, controller.signal)
      .then(check => { if (!controller.signal.aborted) setLoaded({ status: 'ready', items: [check] }) })
      .catch((problem: unknown) => { if (!controller.signal.aborted) setLoaded({ status: 'failed', problem }) })
    return () => controller.abort()
  }, [goalId, checkId, known, run])
  const check = known ?? (loaded.status === 'ready' ? loaded.items[0] : null)
  if (check) return <CitationList check={check} />
  if (loaded.status === 'failed') return <div>
    <p role="alert" className="error">{t('draft_citations_failed')} {describeError(t, loaded.problem, 'read')}</p>
    <UnlockNote problem={loaded.problem} />
    <button type="button" className="secondary" onClick={() => setRun(value => value + 1)}>{t('retry')}</button>
  </div>
  return <p role="status">{t('draft_citations_loading')}</p>
}

function CitationList({ check }: { check: AnalysisCheck }) {
  const { t } = useT()
  return <ol className="citations">
      {check.citations.map(citation => {
        const candidate = check.candidates.items.find(item => item.ref === citation.ref)
        return <li key={citation.ref}>
          <h3>{citation.ref === check.commitment_ref ? t('case_promise') : citation.ref === check.observation_ref ? t('case_later') : citation.ref}</h3>
          {citation.redacted && <p className="hint">{t('citation_redacted')}</p>}
          <blockquote className="key-excerpt">{citation.quotes.length ? citation.quotes.join('\n\n') : citation.reviewed_text}</blockquote>
          {candidate && <p className="meta">{t('citation_category')}: <span className="chip">{CATEGORY_LABEL[candidate.category]}</span></p>}
          <details className="quiet-details source-details"><summary>{t('case_sources')}</summary>
          <p className="meta">{citation.ref} · {citation.locator} · {shortId(citation.evidence_id)}</p>
          <p className="meta">{t('citation_source')}</p>
          <pre className="excerpt">{citation.source_text}</pre>
          {citation.redacted && <>
          <p className="meta">{t('citation_reviewed')}</p>
          <pre className="excerpt">{citation.reviewed_text}</pre>
          </>}
          </details>
        </li>
      })}
    </ol>
}
