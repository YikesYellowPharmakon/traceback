import { useCallback, useEffect, useMemo, useState, type CSSProperties } from 'react'
import { getCapabilities, getGoal, isApiError, listGoals } from './api'
import { Knob, Segmented } from './controls'
import { addCalendarMonths, calendarDayDiff, localDay } from './calendar'
import type { Goal } from './api'
import { EvidenceScreen } from './EvidenceScreen'
import { FollowUpScreen } from './FollowUpScreen'
import { OutboundScreen } from './OutboundScreen'
import { AgentScreen, CaseScreen, MemoryScreen, TodayScreen } from './AgentScreens'
import { useA } from './agentText'
import { GoalScreen } from './GoalScreen'
import type { DemoViewId } from './fixtures/demo'
import { LangContext, useT, type Lang } from './i18n'
import { ACTIVE_GOAL_KEY, RuntimeContext, deriveRuntime, type Bench, type CapsState, type Clip, type Runtime } from './runtime'
import { describeError } from './errors'

type PingState = 'idle' | 'checking' | 'reachable' | 'unreachable'
type Ping = { state: PingState; goals?: number; ms?: number }
const DENSITY = ['comfortable', 'compact'] as const
type Density = (typeof DENSITY)[number]
const LANGS = [{ id: 'en', label: 'EN', lang: 'en' }, { id: 'zh', label: '中文', lang: 'zh-CN' }] as const satisfies readonly { id: Lang; label: string; lang: string }[]
const LAMPS = ['api', 'evidence', 'outbound'] as const
type LampId = (typeof LAMPS)[number]

/* GDPR rights on the dial. Article numbers and one-line summaries only; the goal mapping is descriptive, not advice. */
const RIGHTS = [
  { art: 'Art. 15', en: ['Right of access', 'Ask what personal data is processed, why, and with whom it is shared.', 'Not this goal'], zh: ['访问权', '问清处理了哪些个人数据 为什么 给了谁', '不是本目标'] },
  { art: 'Art. 16', en: ['Right to rectification', 'Have inaccurate personal data corrected without undue delay.', 'Not this goal'], zh: ['更正权', '要求尽快改正不准确的个人数据', '不是本目标'] },
  { art: 'Art. 17', en: ['Right to erasure', 'Have personal data deleted when no longer needed or consent is withdrawn.', 'Not this goal, the account stays'], zh: ['删除权', '数据不再需要或撤回同意时要求删掉', '不是本目标 账户要留'] },
  { art: 'Art. 18', en: ['Right to restriction', 'Freeze processing while accuracy or a lawful basis is disputed.', 'Not this goal'], zh: ['限制处理权', '准确性或依据有争议时先冻结处理', '不是本目标'] },
  { art: 'Art. 21(2)', en: ['Objection to direct marketing', 'Object at any time; marketing processing must then stop.', 'Stop the marketing'], zh: ['反对直接营销', '随时可以反对 之后营销必须停', '停掉营销'] },
] as const

/* Primary navigation is the agent; the manual workbench screens stay reachable as tools. */
const PRIMARY = [
  { id: 'today', hash: '#today' },
  { id: 'case', hash: '#case' },
  { id: 'goal', hash: '#goal' },
  { id: 'memory', hash: '#memory' },
  { id: 'agent', hash: '#agent' },
] as const
const TOOLS = [
  { id: 'evidence', key: 'nav_evidence', hash: '#evidence' },
  { id: 'follow-up', key: 'nav_follow', hash: '#follow-up' },
  { id: 'outbound', key: 'nav_outbound', hash: '#outbound' },
] as const
const SCREENS = [...PRIMARY, ...TOOLS]

type ScreenId = (typeof SCREENS)[number]['id']
const AGENT_SCREENS: readonly ScreenId[] = ['today', 'case', 'memory', 'agent']

function parseScreen(hash: string): ScreenId | null {
  if (hash === '#home' || hash === '') return 'today'
  return SCREENS.find(item => item.hash === hash)?.id ?? null
}

export function App() {
  const [lang, setLang] = useState<Lang>('en')
  return <LangContext.Provider value={lang}>
    <Shell lang={lang} onLang={setLang} />
  </LangContext.Provider>
}

function readStoredGoal(): string | null {
  try { return window.localStorage.getItem(ACTIVE_GOAL_KEY) } catch { return null }
}
function storeGoal(id: string | null) {
  try { id ? window.localStorage.setItem(ACTIVE_GOAL_KEY, id) : window.localStorage.removeItem(ACTIVE_GOAL_KEY) } catch { /* storage blocked: selection is session-only */ }
}

function Shell({ lang, onLang }: { lang: Lang; onLang: (lang: Lang) => void }) {
  const { t } = useT()
  const { a } = useA()
  const [screen, setScreen] = useState<ScreenId>(() => parseScreen(window.location.hash) ?? 'today')
  const [selected, setSelected] = useState<Goal | null>(null)
  const [active, setActiveState] = useState<Goal | null>(null)
  const [clips, setClipsState] = useState<Clip[]>([])
  const [bench, setBench] = useState<Bench>('live')
  const [demoView, setDemoView] = useState<DemoViewId>('story')
  const [caps, setCaps] = useState<CapsState>({ status: 'loading' })
  const [ping, setPing] = useState<Ping>({ state: 'idle' })
  const [theme, setTheme] = useState<'latte' | 'hackerman'>(() => {
    try { const saved = localStorage.getItem('traceback-theme'); if (saved === 'latte' || saved === 'hackerman') return saved } catch { /* use system preference */ }
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'hackerman' : 'latte'
  })
  useEffect(() => { document.documentElement.dataset.theme = theme; try { localStorage.setItem('traceback-theme', theme) } catch { /* session only */ } }, [theme])
  const [density, setDensity] = useState<Density>('comfortable')
  const [calm, setCalm] = useState(false)
  const [lamp, setLamp] = useState<LampId>('api')
  const [right, setRight] = useState(4)
  const [sent, setSent] = useState(() => localDay(new Date()))
  const [today, setToday] = useState(() => new Date())

  /* Runtime capabilities: the only source for write permissions. Reloadable; writes stay off until ready. */
  const [capsRun, setCapsRun] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    setCaps({ status: 'loading' })
    getCapabilities(controller.signal)
      .then(data => setCaps({ status: 'ready', caps: data }))
      .catch((problem: unknown) => { if (!controller.signal.aborted) setCaps({ status: 'failed', problem }) })
    return () => controller.abort()
  }, [capsRun])
  const derived = deriveRuntime(caps)

  /* Switching goals drops evidence selections and any clips; screens are keyed by goal so in-flight reads are aborted. */
  const setActive = useCallback((goal: Goal | null) => {
    setActiveState(previous => {
      if (previous?.id !== goal?.id) setClipsState([])
      return goal
    })
    storeGoal(goal?.id ?? null)
  }, [])
  const setClips = useCallback((update: (clips: Clip[]) => Clip[]) => setClipsState(update), [])
  useEffect(() => { if (derived.preview) setBench('demo') }, [derived.preview])

  const runtime = useMemo<Runtime>(() => ({
    state: caps, reload: () => setCapsRun(n => n + 1), ...derived, active, setActive, clips, setClips,
  }), [caps, derived.preview, derived.hosted, derived.goalWrites, derived.evidenceImport, derived.nebiusPreview, derived.tavilyPreview, active, setActive, clips, setClips])

  const ready = caps.status === 'ready'
  const preview = derived.preview
  const importReady = !!active && active.allowed_sources.includes('manual_import')
  const lampTone = (id: LampId) => {
    if (!ready) return 'grey'
    if (id === 'api') return ping.state === 'reachable' ? 'green' : ping.state === 'unreachable' ? 'red' : 'grey'
    if (preview) return 'grey'
    if (id === 'evidence') return active ? (importReady ? 'green' : 'amber') : 'amber'
    return 'amber'
  }
  const lampValue = (id: LampId) => {
    if (caps.status === 'loading') return t('lamp_checking')
    if (caps.status === 'failed') return t('lamp_unknown')
    if (id === 'api') return ping.state === 'reachable' ? t(preview ? 'lamp_live_preview' : 'lamp_live') : ping.state === 'unreachable' ? t('lamp_down') : t('lamp_checking')
    if (preview) return t('lamp_off')
    if (id === 'evidence') return active ? t('lamp_local') : t('lamp_no_goal')
    return t('lamp_plans')
  }
  const lampDetail: Record<LampId, readonly string[]> = {
    api: !ready ? t('lamp_api_detail_unknown') : t(preview ? 'lamp_api_detail_preview' : 'lamp_api_detail'),
    evidence: !ready ? t('lamp_api_detail_unknown') : preview ? t('lamp_evidence_detail_preview') : active ? t('lamp_evidence_detail') : t('lamp_evidence_detail_nogoal'),
    outbound: !ready ? t('lamp_api_detail_unknown') : t(preview ? 'lamp_outbound_detail_preview' : 'lamp_outbound_detail'),
  }
  const lampLabel: Record<LampId, string> = { api: t('lamp_api'), evidence: t('lamp_evidence'), outbound: t('lamp_outbound') }
  const pingMeta = ping.state === 'checking' ? t(preview ? 'ping_meta_checking_preview' : 'ping_meta_checking')
    : ping.state === 'unreachable' ? t(preview ? 'ping_meta_fail_preview' : 'ping_meta_fail')
    : ping.state === 'reachable' ? `${ping.goals} ${t('ping_goals')} · ${ping.ms} ms` : t('ping_not_checked')
  const pingLabel: Record<PingState, string> = { idle: t('ping_idle'), checking: t('ping_checking'), reachable: t('ping_reachable'), unreachable: t('ping_unreachable') }

  const due = addCalendarMonths(sent, 1)
  const extended = addCalendarMonths(sent, 3)
  const left = due ? calendarDayDiff(localDay(today), due) : null
  const elapsed = due && left !== null ? Math.min(1, Math.max(0, 1 - left / Math.max(1, calendarDayDiff(sent, due)))) : 0
  const rightText = RIGHTS[right]![lang]

  async function pingApi() {
    setPing({ state: 'checking' })
    const started = performance.now()
    try {
      const goals = await listGoals()
      setPing({ state: 'reachable', goals: goals.length, ms: Math.round(performance.now() - started) })
      /* A missing first-page row is not proof that a saved goal no longer exists. */
      const stored = readStoredGoal()
      if (stored) {
        try {
          const found = goals.find(goal => goal.id === stored) ?? await getGoal(stored)
          if (readStoredGoal() === stored) setActiveState(previous => previous ?? found)
        } catch (problem) {
          if (isApiError(problem) && [404, 422].includes(problem.status) && readStoredGoal() === stored) storeGoal(null)
        }
      }
    } catch {
      setPing({ state: 'unreachable' })
    }
  }
  useEffect(() => { void pingApi() }, [])
  useEffect(() => {
    document.documentElement.dataset.density = density
    document.documentElement.dataset.motion = calm ? 'reduce' : 'full'
    document.documentElement.lang = lang === 'zh' ? 'zh-CN' : 'en'
  }, [density, calm, lang])
  useEffect(() => {
    const timer = window.setInterval(() => setToday(new Date()), 60_000)
    return () => window.clearInterval(timer)
  }, [])

  useEffect(() => {
    const onHash = () => {
      const next = parseScreen(window.location.hash)
      if (next) setScreen(next)
    }
    window.addEventListener('hashchange', onHash)
    return () => window.removeEventListener('hashchange', onHash)
  }, [])

  const capsLine = caps.status === 'loading' ? t('caps_loading')
    : caps.status === 'failed' ? t('caps_failed')
    : preview ? t('caps_preview') : derived.hosted ? a(caps.caps.cloud_enabled ? 'caps_hosted' : 'caps_hosted_offline')
    : caps.caps.cloud_enabled ? a('caps_local_cloud') : t('caps_local')
  const capsDetail = caps.status === 'failed' ? describeError(t, caps.problem, 'read') : ''

  const scoped = screen === 'evidence' || screen === 'follow-up' || screen === 'outbound'
  const capsStrip = <div className={`caps-strip caps-${caps.status}${preview ? ' caps-preview' : ''}`} role={caps.status === 'failed' ? 'alert' : undefined} aria-live="polite">
    <span className={`lamp ${caps.status === 'ready' ? (preview ? 'grey' : 'green') : caps.status === 'failed' ? 'red' : 'grey'}`} aria-hidden="true" />
    <span className="caps-text">{capsLine}{capsDetail ? ` ${capsDetail}` : ''}</span>
    {caps.status === 'failed' && <button type="button" className="secondary key" onClick={() => setCapsRun(n => n + 1)}>{t('retry')}</button>}
    {caps.status === 'failed' && isApiError(caps.problem) && caps.problem.status === 401 && <a href="/local/unlock">{t('unlock_link')}</a>}
  </div>
  /* Lamps and provider configuration share one popover. */
  const status = <details className="quiet-details runtime-details"><summary>{t('case_runtime')}</summary>
    <section className="lamps" aria-label={t('aria_status')}>
      <div className="lamp-row">
        {LAMPS.map(id => <button
          type="button"
          key={id}
          className="lamp-key"
          aria-pressed={lamp === id}
          aria-controls="lamp-readout"
          onClick={() => setLamp(id)}
        >
          <span className={`lamp ${lampTone(id)}`} aria-hidden="true" />
          <span className="lamp-label">{lampLabel[id]}</span>
          <span className="lamp-value">{lampValue(id)}</span>
        </button>)}
      </div>
      <div id="lamp-readout" className="lamp-readout" aria-live="polite">
        {lampDetail[lamp].map(line => <span key={line}>{line}</span>)}
      </div>
      {caps.status === 'ready' && <p className="caps-meta">{caps.caps.providers.map(item => t('caps_provider', {
        name: item.provider,
        state: `${item.configured ? t('caps_configured') : t('caps_not_configured')} · ${item.preview_available ? t('caps_preview_ok') : t('caps_preview_no')}`,
      })).join(' ')}</p>}
    </section>
  </details>

  return <RuntimeContext.Provider value={runtime}>
  <div className={`shell case-shell screen-${screen}`}>
    <a className="skip" href="#content">{t('skip')}</a>
    <div className="desktop-bar"><strong>Traceback</strong><div className="theme-switch" role="group" aria-label={t('appearance')}><button type="button" className="secondary" aria-pressed={theme === 'latte'} onClick={() => setTheme('latte')}>{t('theme_day')}</button><button type="button" className="secondary" aria-pressed={theme === 'hackerman'} onClick={() => setTheme('hackerman')}>{t('theme_night')}</button></div></div>
    <aside className="sidebar">
      <div className="masthead">
        <span className="wordmark"><span className="led" aria-hidden="true" />Traceback</span>
        <span className="brand-caption">Privacy workbench</span>
      </div>
      <nav className="tabs sidenav" aria-label={t('aria_workspace')}>
        {PRIMARY.map(item => (
          <a key={item.id} href={item.hash} aria-current={screen === item.id ? 'page' : undefined}>
            <Icon name={item.id} />
            {item.id === 'goal' ? t('nav_goal') : a(item.id)}
          </a>
        ))}
      </nav>
      <nav className="sidenav-tools" aria-label={a('manual_tools')}>
        <span className="hint">{a('manual_tools')}</span>
        {TOOLS.map(item => <a key={item.id} href={item.hash} aria-current={screen === item.id ? 'page' : undefined}>{t(item.key)}</a>)}
      </nav>
      <Segmented className="paddle-row sidebar-language" items={LANGS} value={lang} onChange={onLang} label={t('language')} />
      <details className="quiet-details"><summary>{t('case_reference')}</summary>
      <section className="dials" aria-label={t('aria_reference')}>
        <div className="dial">
          <div className="module-head">
            <span className="engraved">{t('rights')}</span>
            <span className="module-index">{RIGHTS[right]!.art}</span>
          </div>
          <Knob value={right} min={0} max={RIGHTS.length - 1} onChange={setRight} label={t('rights_label')} tint="var(--teal)" />
          <div className="readout">
            <span className="readout-label">{t('rights_label')}</span>
            <span className="readout-value">{rightText[0]}</span>
            <span className="readout-meta">{rightText[1]}</span>
          </div>
          <span className={`chip ${right === 4 ? 'chip-keep' : 'chip-unknown'}`}>{t('rights_goal') ? `${t('rights_goal')}: ` : ''}{rightText[2]}</span>
        </div>
        <div className="dial deadline">
          <div className="module-head">
            <span className="engraved">{t('deadline')}</span>
            <span className="module-index">Art. 12(3)</span>
          </div>
          <label className="field-inline">{t('deadline_sent')}<input type="date" value={sent} onChange={event => setSent(event.target.value)} /></label>
          <div className="deadline-track" aria-hidden="true"><i style={{ width: `${elapsed * 100}%` }} /></div>
          <div className="deadline-grid">
            <div className="readout"><span className="readout-label">{t('deadline_due')}</span><span className="readout-value mono">{due ?? '—'}</span></div>
            <div className="readout"><span className="readout-label">{t('deadline_ext')}</span><span className="readout-value mono">{extended ?? '—'}</span></div>
          </div>
          <span className={`chip ${left === null ? 'chip-unknown' : 'chip-demo'}`}>{left === null ? '—' : `${Math.abs(left)} ${left < 0 ? t('deadline_over') : t('deadline_left')}`}</span>
          <p className="hint">{t('deadline_rule')} {t('deadline_note')}</p>
        </div>
      </section>
      </details>
      <div className="side-foot">
        <span className="chip-round">{t('proto_tag')}</span>
        <footer>{t(preview ? 'footer_preview' : 'footer')}</footer>
      </div>
    </aside>
    <main className="content">
    {AGENT_SCREENS.includes(screen) ? <div className="status-cluster">{capsStrip}{status}</div> : <header className="topbar">
      <div className="page-title">
        <h1>{t(screen === 'goal' ? 'nav_goal' : screen === 'evidence' ? 'nav_evidence' : screen === 'outbound' ? 'outbound_title' : 'nav_follow')}</h1>
        {/* The one place a goal-scoped screen names its goal. */}
        {scoped && <a className="case-switch bench-goal" href="#goal">
          <span className="hint">{t('active_goal')}</span>
          <strong>{active ? active.company : t('none_active')}</strong>
          <span className="case-change">{t(active ? 'ov_change' : 'ov_choose')}</span>
        </a>}
      </div>
      <div className="status-cluster">{capsStrip}{status}</div>
    </header>}
    <div id="content">
      {screen === 'today' && <TodayScreen />}
      {screen === 'case' && <CaseScreen />}
      {screen === 'memory' && <MemoryScreen />}
      {screen === 'agent' && <AgentScreen />}
      {screen === 'goal' && <GoalScreen selected={selected} onSelected={setSelected} />}
      {screen === 'evidence' && <EvidenceScreen bench={bench} onBench={setBench} view={demoView} onView={setDemoView} />}
      {screen === 'follow-up' && <FollowUpScreen bench={bench} onBench={setBench} />}
      {screen === 'outbound' && <OutboundScreen />}
    </div>
    </main>
  </div>
  </RuntimeContext.Provider>
}

function Icon({ name }: { name: ScreenId }) {
  const common = { width: 20, height: 20, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const, 'aria-hidden': true }
  if (name === 'today') return <svg {...common}><path d="M4 13.5h4l2-5 4 10 2-5h4" /></svg>
  if (name === 'case') return <svg {...common}><path d="M5 4.5h14v15H5z" /><path d="M9 9h6M9 12.5h6M9 16h3" /></svg>
  if (name === 'memory') return <svg {...common}><path d="M12 4.5c-3.6 0-6.5 2.6-6.5 5.8 0 1.9 1 3.6 2.6 4.6V19h7.8v-4.1c1.6-1 2.6-2.7 2.6-4.6 0-3.2-2.9-5.8-6.5-5.8Z" /><path d="M9.5 19v1.5h5V19" /></svg>
  if (name === 'agent') return <svg {...common}><path d="M12 3.5 19 6v5.5c0 4.2-2.9 7.6-7 9-4.1-1.4-7-4.8-7-9V6l7-2.5Z" /><path d="m9 12 2.2 2.2L15.5 10" /></svg>
  if (name === 'goal') return <svg {...common}><circle cx="12" cy="12" r="8.5" /><circle cx="12" cy="12" r="4" /><circle cx="12" cy="12" r="0.8" fill="currentColor" /></svg>
  if (name === 'evidence') return <svg {...common}><path d="M7 3.5h7l4 4V20a.5.5 0 0 1-.5.5h-10A.5.5 0 0 1 7 20V3.5z" /><path d="M14 3.5v4h4" /><path d="M9.5 12h5M9.5 15.5h5" /></svg>
  if (name === 'outbound') return <svg {...common}><path d="M12 15V3.5" /><path d="m7.5 8 4.5-4.5L16.5 8" /><path d="M5 12.5V19a1.5 1.5 0 0 0 1.5 1.5h11A1.5 1.5 0 0 0 19 19v-6.5" /></svg>
  return <svg {...common}><path d="M4 12.5 20 4l-4.5 16-4-6.5L4 12.5z" /><path d="M11.5 13.5 20 4" /></svg>
}
