import { useEffect, useRef, useState, type FormEvent } from 'react'
import { CLIP_LIMIT, IMPORT_MAX_BYTES, getExcerpt, importEvidence, isApiError, listEvidence, originalUrl, type EvidenceDetail, type EvidenceExcerpt, type Goal } from './api'
import { describeError } from './errors'
import { useT } from './i18n'
import { TIME_LABEL, shortHash, utcStamp } from './labels'
import { useRuntime } from './runtime'

/*
 * Real T04 evidence for one goal. Every string from the API is rendered as a text node; nothing here uses
 * innerHTML. A parsed Date header is shown as an unverified header, never as a receipt time.
 */

type ListState = { status: 'loading' } | { status: 'ready'; items: EvidenceDetail[] } | { status: 'failed'; problem: unknown }

export function LiveEvidence() {
  const { t } = useT()
  const runtime = useRuntime()
  const goal = runtime.active

  if (runtime.preview) return <section className="panel"><h2>{t('import_title')}</h2><p className="callout">{t('ev_preview')}</p></section>
  if (!goal) return <section className="panel">
    <h2>{t('ev_list')}</h2>
    <p className="callout">{t('ev_pick_goal')}</p>
    <div className="actions"><a className="linkkey" href="#goal">{t('ev_go_goal')}</a></div>
  </section>
  /* Keyed by goal: switching goals unmounts this tree, aborting reads and dropping the previous goal's data. */
  return <GoalEvidence key={goal.id} goal={goal} />
}

function GoalEvidence({ goal }: { goal: Goal }) {
  const { t } = useT()
  const runtime = useRuntime()
  const [list, setList] = useState<ListState>({ status: 'loading' })
  const [reload, setReload] = useState(0)
  const [nextOffset, setNextOffset] = useState(0)
  const [hasMore, setHasMore] = useState(false)
  const [moreBusy, setMoreBusy] = useState(false)
  const [moreProblem, setMoreProblem] = useState<unknown>(null)
  const moreAbort = useRef<AbortController | null>(null)
  const [openId, setOpenId] = useState<string | null>(null)
  const [file, setFile] = useState<File | null>(null)
  const [importing, setImporting] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const fileInput = useRef<HTMLInputElement>(null)
  const importAllowed = goal.allowed_sources.includes('manual_import')
  const canImport = runtime.evidenceImport && importAllowed

  useEffect(() => {
    const controller = new AbortController()
    setList({ status: 'loading' })
    setMoreProblem(null)
    setMoreBusy(false)
    setHasMore(false)
    listEvidence(goal.id, controller.signal)
      .then(items => {
        if (controller.signal.aborted) return
        setList({ status: 'ready', items })
        setNextOffset(items.length)
        setHasMore(items.length === 100)
      })
      .catch((problem: unknown) => { if (!controller.signal.aborted) setList({ status: 'failed', problem }) })
    return () => { controller.abort(); moreAbort.current?.abort() }
  }, [goal.id, reload])

  async function loadMore() {
    if (importing || moreBusy || list.status !== 'ready' || !hasMore) return
    const controller = new AbortController()
    moreAbort.current = controller
    setMoreBusy(true)
    setMoreProblem(null)
    try {
      const rows = await listEvidence(goal.id, controller.signal, nextOffset)
      if (controller.signal.aborted) return
      setList(previous => previous.status === 'ready'
        ? { status: 'ready', items: [...new Map([...previous.items, ...rows].map(item => [item.id, item])).values()] }
        : previous)
      setNextOffset(previous => previous + rows.length)
      setHasMore(rows.length === 100)
    } catch (problem) {
      if (!controller.signal.aborted) setMoreProblem(problem)
    } finally {
      if (!controller.signal.aborted) setMoreBusy(false)
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setError('')
    setNotice('')
    if (!canImport || importing || moreBusy || list.status !== 'ready') return
    if (!file) { setError(t('import_pick')); return }
    if (file.size > IMPORT_MAX_BYTES) { setError(t('import_too_large')); return }
    setImporting(true)
    try {
      const result = await importEvidence(goal.id, file)
      setList(previous => {
        const items = previous.status === 'ready' ? previous.items : []
        const rest = items.filter(item => item.id !== result.evidence.id)
        return { status: 'ready', items: [result.evidence, ...rest].sort((a, b) => b.imported_at.localeCompare(a.imported_at)) }
      })
      if (!result.duplicate) setNextOffset(previous => previous + 1)
      setOpenId(result.evidence.id)
      setNotice(result.duplicate ? t('import_dup') : t('import_new'))
      setFile(null)
      if (fileInput.current) fileInput.current.value = ''
    } catch (problem) {
      const text = describeError(t, problem, 'import')
      if (text) setError(text)
      /* An uncertain write may still have stored the file: refresh the list, never re-send automatically. */
      if (isApiError(problem) && problem.uncertain) setReload(n => n + 1)
    } finally { setImporting(false) }
  }

  const items = list.status === 'ready' ? list.items : []
  const open = items.find(item => item.id === openId) ?? null

  return <div className="workspace evidence-workspace">
    <section className="panel list-panel" aria-busy={list.status === 'loading' || moreBusy}>
      <div className="section-head"><h2>{t('import_title')}</h2></div>
      {!importAllowed && <p className="callout">{t('ev_no_import')}</p>}
      <form onSubmit={submit} className="import-form">
        <label className="file-field">{t('import_file')}
          <input ref={fileInput} type="file" name="document" accept=".eml,.txt,message/rfc822,text/plain" disabled={!canImport || importing || moreBusy}
            onChange={event => { setFile(event.target.files?.[0] ?? null); setError(''); setNotice('') }} />
        </label>
        <button disabled={!canImport || importing || moreBusy || !file || list.status !== 'ready'}>{importing ? t('importing') : t('import_button')}</button>
        <p className="hint">{t('import_hint')}</p>
        {error && <p role="alert" className="error">{error}</p>}
        {notice && <p role="status" className="notice">{notice}</p>}
      </form>
      <div className="section-head">
        <h2>{t('ev_list')}</h2>
        <button type="button" className="secondary" onClick={() => setReload(n => n + 1)} disabled={list.status === 'loading' || importing || moreBusy}>{t('refresh')}</button>
      </div>
      {hasMore && <p className="hint">{t('evidence_window')}</p>}
      <div className="goal-list evidence-list">
        {list.status === 'loading' && <p>{t('ev_loading')}</p>}
        {list.status === 'failed' && <>
          <p role="alert" className="error">{t('ev_failed')} {describeError(t, list.problem, 'read')}</p>
          <div className="actions"><button type="button" className="secondary" onClick={() => setReload(n => n + 1)}>{t('retry')}</button></div>
        </>}
        {list.status === 'ready' && items.length === 0 && <p>{t('ev_empty')}</p>}
        {items.map(item => <article key={item.id} className={item.id === openId ? 'index-card selected' : 'index-card'} aria-current={item.id === openId ? 'true' : undefined}>
          <div className="card-head">
            <h3>{item.filename}</h3>
            <span className="chip chip-mono">{item.source.toUpperCase()}</span>
          </div>
          <div className="card-foot">
            <span className="meta">{item.line_count} {item.line_count === 1 ? t('line_1') : t('lines_n')} · {item.raw_size} {t('bytes_n')} · {item.observed_at ? `${utcStamp(item.observed_at)} · ${TIME_LABEL[item.time_basis]}` : t('doc_no_time')}</span>
            <button type="button" className="secondary" aria-pressed={item.id === openId} onClick={() => setOpenId(item.id)}>{t('open')}</button>
          </div>
        </article>)}
      </div>
      {moreProblem !== null && <p role="alert" className="error">{describeError(t, moreProblem, 'read')} {isApiError(moreProblem) && moreProblem.status === 401 && <a href="/local/unlock">{t('unlock_link')}</a>}</p>}
      {hasMore && <button type="button" className="secondary" disabled={importing || moreBusy || list.status !== 'ready'} onClick={() => void loadMore()}>{moreBusy ? t('ev_loading') : t('load_more_evidence')}</button>}
    </section>
    <section className="panel document-panel">
      <div className="section-head"><h2>{t('doc_title')}</h2>{open && <span className="chip chip-unknown">{runtime.clips.length} / {CLIP_LIMIT} {t('clips_n')}</span>}{runtime.clips.length > 0 && <a className="linkkey secondary" href="#outbound">{t('range_continue')}</a>}</div>
      {!open ? <p>{t('doc_none')}</p> : <Document key={open.id} goal={goal} item={open} />}
    </section>
  </div>
}

function Document({ goal, item }: { goal: Goal; item: EvidenceDetail }) {
  const { t } = useT()
  const runtime = useRuntime()
  const [start, setStart] = useState(1)
  const [end, setEnd] = useState(item.line_count)
  const [excerpt, setExcerpt] = useState<EvidenceExcerpt | null>(null)
  const [reading, setReading] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const lines = item.text.split('\n')
  const valid = Number.isInteger(start) && Number.isInteger(end) && start >= 1 && start <= end && end <= item.line_count

  async function read() {
    setError('')
    setNotice('')
    if (!valid) { setError(t('range_invalid', { n: String(item.line_count) })); return }
    setReading(true)
    try { setExcerpt(await getExcerpt(goal.id, item.id, start, end)) }
    catch (problem) { setError(describeError(t, problem, 'read')) }
    finally { setReading(false) }
  }

  function addClip() {
    setError('')
    setNotice('')
    if (!valid) { setError(t('range_invalid', { n: String(item.line_count) })); return }
    if (runtime.clips.length >= CLIP_LIMIT) { setError(t('range_full')); return }
    if (runtime.clips.some(clip => clip.evidence_id === item.id && clip.start_line === start && clip.end_line === end)) { setError(t('range_dup')); return }
    runtime.setClips(clips => [...clips, { evidence_id: item.id, start_line: start, end_line: end, filename: item.filename }])
    setNotice(t('range_added'))
  }

  const header = (label: string, value: string | null) => value !== null && <div><dt>{label}</dt><dd><span className="header-string">{value}</span> <span className="chip chip-unknown">{t('doc_unverified')}</span></dd></div>

  /* Reading and selecting lines comes first; identifiers and headers sit behind File details. */
  return <div className="stack document">
    <p className="doc-name"><strong>{item.filename}</strong><span className="chip chip-mono">{item.source.toUpperCase()}</span><span className="chip chip-demo">{item.provenance}</span>{item.warnings.map(warning => <span key={warning} className="chip chip-partial">{warning}</span>)}</p>
    <div className="range-box">
      <div className="module-head"><span className="engraved">{t('range_title')}</span><span className="module-index">L1–L{item.line_count}</span></div>
      <div className="range-row">
        <label className="field-inline">{t('range_start')}<input type="number" min={1} max={item.line_count} value={start} onChange={event => setStart(event.target.valueAsNumber)} /></label>
        <label className="field-inline">{t('range_end')}<input type="number" min={1} max={item.line_count} value={end} onChange={event => setEnd(event.target.valueAsNumber)} /></label>
      </div>
      {error && <p role="alert" className="error">{error}</p>}
      {notice && <p role="status" className="notice">{notice}</p>}
      <div className="actions">
        <button type="button" className="secondary" onClick={() => void read()} disabled={reading}>{t('range_read')}</button>
        <button type="button" onClick={addClip} disabled={runtime.preview || runtime.clips.length >= CLIP_LIMIT}>{t('range_add')}</button>
      </div>
      {excerpt && <>
        <p className="meta">{excerpt.locator} · {shortHash(excerpt.content_sha256)}</p>
        <pre className="excerpt">{excerpt.text}</pre>
      </>}
    </div>
    <h3>{t('doc_text')}</h3>
    <ol className="lines" tabIndex={0} aria-label={t('doc_text')}>
      {lines.map((line, index) => <li key={index} value={index + 1} className={index + 1 >= start && index + 1 <= end ? 'in-range' : undefined}>{line}</li>)}
    </ol>
    <details className="quiet-details file-details"><summary>{t('doc_details')}</summary>
      <dl className="spec doc-spec">
        <div><dt>{t('doc_hash')}</dt><dd><code className="hash">{item.content_sha256}</code><span className="hint">{t('doc_hash_note')}</span></dd></div>
        <div><dt>{t('doc_imported')}</dt><dd>{utcStamp(item.imported_at)}</dd></div>
        <div><dt>{t('doc_header_date')}</dt><dd>{item.observed_at
          ? <><span>{utcStamp(item.observed_at)}</span><span className="chip chip-partial">{TIME_LABEL[item.time_basis]}</span><span className="hint">{t('doc_header_date_note')}</span></>
          : <span className="chip chip-unknown">{t('doc_no_time')} · {TIME_LABEL[item.time_basis]}</span>}</dd></div>
        <div><dt>{t('doc_subject_ref')}</dt><dd><span className="chip chip-unknown">{item.subject_ref ?? t('doc_subject_unknown')}</span></dd></div>
        {header(t('doc_from'), item.sender)}
        {header(t('doc_to'), item.recipient)}
        {header(t('doc_subject'), item.subject)}
        <div><dt>{t('doc_extractor')}</dt><dd><span className="chip chip-mono">{item.extractor_version}</span></dd></div>
      </dl>
      <div className="actions"><a className="linkkey secondary" href={originalUrl(goal.id, item.id)} download>{t('doc_download')}</a></div>
      <p className="hint">{t('doc_download_note')}</p>
    </details>
  </div>
}
