import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react'
import { getCapabilities, getGoal, isApiError, listGoals } from './api'
import type { Goal } from './api'
import { AgentScreen, CaseScreen, MemoryScreen, TodayScreen } from './AgentScreens'
import { useA } from './agentText'
import { EvidenceScreen } from './EvidenceScreen'
import type { DemoViewId } from './fixtures/demo'
import { FollowUpScreen } from './FollowUpScreen'
import { GoalScreen } from './GoalScreen'
import { LangContext, useT, type Lang } from './i18n'
import { OutboundScreen } from './OutboundScreen'
import { ACTIVE_GOAL_KEY, RuntimeContext, deriveRuntime, type Bench, type CapsState, type Clip, type Runtime } from './runtime'

/* The dock holds the four places people use; goal setup and the manual workbench open from inside them. */
const DOCK = [
  { id: 'today', hash: '#today' },
  { id: 'case', hash: '#case' },
  { id: 'memory', hash: '#memory' },
  { id: 'agent', hash: '#agent' },
] as const
const OTHER = [
  { id: 'goal', hash: '#goal' },
  { id: 'evidence', hash: '#evidence' },
  { id: 'follow-up', hash: '#follow-up' },
  { id: 'outbound', hash: '#outbound' },
] as const
const SCREENS = [...DOCK, ...OTHER]
type ScreenId = (typeof SCREENS)[number]['id']

function parseScreen(hash: string): ScreenId | null {
  if (hash === '#home' || hash === '') return 'today'
  return SCREENS.find(item => item.hash === hash)?.id ?? null
}

export type Theme = 'latte' | 'hackerman'
type Settings = { theme: Theme; setTheme: (theme: Theme) => void; lang: Lang; setLang: (lang: Lang) => void }
export const SettingsContext = createContext<Settings | null>(null)
export function useSettings(): Settings {
  const value = useContext(SettingsContext)
  if (!value) throw new Error('SettingsContext missing')
  return value
}

export function App() {
  const [lang, setLang] = useState<Lang>('en')
  return <LangContext.Provider value={lang}><Shell lang={lang} onLang={setLang} /></LangContext.Provider>
}

function readStoredGoal(): string | null {
  try { return window.localStorage.getItem(ACTIVE_GOAL_KEY) } catch { return null }
}
function storeGoal(id: string | null) {
  try { id ? window.localStorage.setItem(ACTIVE_GOAL_KEY, id) : window.localStorage.removeItem(ACTIVE_GOAL_KEY) } catch { /* session only */ }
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
  const [capsRun, setCapsRun] = useState(0)
  const [theme, setTheme] = useState<Theme>(() => {
    try { const saved = localStorage.getItem('traceback-theme'); if (saved === 'latte' || saved === 'hackerman') return saved } catch { /* default */ }
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'hackerman' : 'latte'
  })
  useEffect(() => {
    document.documentElement.dataset.theme = theme
    try { localStorage.setItem('traceback-theme', theme) } catch { /* session only */ }
  }, [theme])
  useEffect(() => { document.documentElement.lang = lang === 'zh' ? 'zh-CN' : 'en' }, [lang])

  useEffect(() => {
    const controller = new AbortController()
    setCaps({ status: 'loading' })
    getCapabilities(controller.signal)
      .then(data => setCaps({ status: 'ready', caps: data }))
      .catch((problem: unknown) => { if (!controller.signal.aborted) setCaps({ status: 'failed', problem }) })
    return () => controller.abort()
  }, [capsRun])
  const derived = deriveRuntime(caps)

  const setActive = useCallback((goal: Goal | null) => {
    setActiveState(previous => {
      if (previous?.id !== goal?.id) setClipsState([])
      return goal
    })
    storeGoal(goal?.id ?? null)
  }, [])
  const setClips = useCallback((update: (clips: Clip[]) => Clip[]) => setClipsState(update), [])
  useEffect(() => { if (derived.preview) setBench('demo') }, [derived.preview])

  /* Restore the last goal; a missing first-page row is not proof that it no longer exists. */
  useEffect(() => {
    const controller = new AbortController()
    listGoals(controller.signal).then(async goals => {
      const stored = readStoredGoal()
      if (!stored) return
      try {
        const found = goals.find(goal => goal.id === stored) ?? await getGoal(stored, controller.signal)
        if (readStoredGoal() === stored) setActiveState(previous => previous ?? found)
      } catch (problem) {
        if (isApiError(problem) && [404, 422].includes(problem.status) && readStoredGoal() === stored) storeGoal(null)
      }
    }).catch(() => { /* surfaced by the capability banner */ })
    return () => controller.abort()
  }, [capsRun])

  useEffect(() => {
    const onHash = () => { const next = parseScreen(window.location.hash); if (next) setScreen(next) }
    window.addEventListener('hashchange', onHash)
    return () => window.removeEventListener('hashchange', onHash)
  }, [])
  useEffect(() => { window.scrollTo({ top: 0 }) }, [screen])

  const runtime = useMemo<Runtime>(() => ({
    state: caps, reload: () => setCapsRun(n => n + 1), ...derived, active, setActive, clips, setClips,
  }), [caps, derived.preview, derived.hosted, derived.goalWrites, derived.evidenceImport, derived.nebiusPreview, derived.tavilyPreview,
    active, setActive, clips, setClips])
  const settings = useMemo(() => ({ theme, setTheme, lang, setLang: onLang }), [theme, lang, onLang])

  const failed = caps.status === 'failed'
  const locked = failed && isApiError(caps.problem) && caps.problem.status === 401
  const tool = !DOCK.some(item => item.id === screen)
  const toolTitle = screen === 'goal' ? a('goals_title') : screen === 'evidence' ? t('nav_evidence')
    : screen === 'follow-up' ? t('nav_follow') : screen === 'outbound' ? t('outbound_title') : ''

  return <SettingsContext.Provider value={settings}><RuntimeContext.Provider value={runtime}>
    <div className={`app screen-${screen}`}>
      <a className="skip" href="#content">{t('skip')}</a>
      <header className="bar">
        <a className="wordmark" href="#today" aria-label="Traceback home">traceback</a>
        <a className={`goal-pill${active ? ' on' : ''}`} href="#goal" aria-label={a('switch_goal')}>
          <span className="goal-dot" aria-hidden="true" />
          <span>{active?.company ?? a('pick_goal')}</span>
        </a>
      </header>
      {derived.preview && <div className="banner banner-info" role="status"><span>{t('caps_preview')}</span></div>}
      {derived.hosted && caps.status === 'ready' && <p className="demo-tag" role="note">{a(caps.caps.cloud_enabled ? 'caps_hosted' : 'caps_hosted_offline')}</p>}
      {failed && <div className="banner" role="alert">
        <span>{locked ? a('err_locked') : a('offline')}</span>
        {locked ? <a href="/local/unlock">{t('unlock_link')}</a>
          : <button type="button" className="secondary" onClick={() => setCapsRun(n => n + 1)}>{t('retry')}</button>}
      </div>}
      <main id="content" className={tool ? 'content tool' : 'content'}>
        {tool && <div className="tool-head">
          <a className="back" href={screen === 'goal' ? '#today' : '#agent'} aria-label={a('back')}>‹</a>
          <h1>{toolTitle}</h1>
        </div>}
        {screen === 'today' && <TodayScreen />}
        {screen === 'case' && <CaseScreen />}
        {screen === 'memory' && <MemoryScreen />}
        {screen === 'agent' && <AgentScreen />}
        {screen === 'goal' && <GoalScreen selected={selected} onSelected={setSelected} />}
        {screen === 'evidence' && <EvidenceScreen bench={bench} onBench={setBench} view={demoView} onView={setDemoView} />}
        {screen === 'follow-up' && <FollowUpScreen bench={bench} onBench={setBench} />}
        {screen === 'outbound' && <OutboundScreen />}
      </main>
      <nav className="dock" aria-label={t('aria_workspace')}>
        {DOCK.map(item => <a key={item.id} href={item.hash} aria-current={screen === item.id ? 'page' : undefined}>
          <DockIcon name={item.id} /><span>{a(`dock_${item.id}`)}</span>
        </a>)}
      </nav>
    </div>
  </RuntimeContext.Provider></SettingsContext.Provider>
}

function DockIcon({ name }: { name: (typeof DOCK)[number]['id'] }) {
  const common = { width: 24, height: 24, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 2,
    strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const, 'aria-hidden': true }
  if (name === 'today') return <svg {...common}><circle cx="12" cy="12" r="8.5" /><circle cx="12" cy="12" r="3" fill="currentColor" stroke="none" /></svg>
  if (name === 'case') return <svg {...common}><path d="M6 3.5h12v17l-2-1.4-2 1.4-2-1.4-2 1.4-2-1.4-2 1.4z" /><path d="M9 8.5h6M9 12h6" /></svg>
  if (name === 'memory') return <svg {...common}><path d="M12 20.5s-7.5-4.4-7.5-10A4.5 4.5 0 0 1 12 7.6a4.5 4.5 0 0 1 7.5 2.9c0 5.6-7.5 10-7.5 10z" /></svg>
  return <svg {...common}><path d="M12 3.5 19 6v5.5c0 4.2-2.9 7.6-7 9-4.1-1.4-7-4.8-7-9V6l7-2.5Z" /></svg>
}
