import type { Goal } from './api'
import type { CheckResult, Observation } from './api'
import {
  CHECKS,
  COMMITMENTS,
  DEMO_VIEWS,
  EVIDENCE,
  FAILED_JOB,
  OBSERVATIONS,
  type DemoViewId,
  type EvidenceCard,
} from './fixtures/demo'
import { useState, type CSSProperties } from 'react'
import { BenchSwitch, DemoStrip, LedRail, Slider } from './controls'
import { useT } from './i18n'
import { LiveEvidence } from './LiveEvidence'
import { useRuntime, type Bench } from './runtime'
import {
  CATEGORY_LABEL,
  CHECK_LABEL,
  CHECK_LIMIT,
  COMMITMENT_LABEL,
  MATCH_LABEL,
  TIME_LABEL,
  shortHash,
  utcStamp,
} from './labels'

const STATE_GROUPS = [
  { id: 'checks', key: 'group_checks', tint: 'var(--teal)', ids: ['story', 'vague', 'partial', 'cannot_check'] },
  { id: 'states', key: 'group_states', tint: 'var(--mute)', ids: ['empty', 'loading', 'failed'] },
] as const satisfies readonly { id: string; key: 'group_checks' | 'group_states'; tint: string; ids: readonly DemoViewId[] }[]

type Props = {
  bench: Bench
  onBench: (bench: Bench) => void
  view: DemoViewId
  onView: (view: DemoViewId) => void
}

function observationFor(evidenceId: string): Observation | undefined {
  return OBSERVATIONS.find(item => item.evidence_id === evidenceId)
}

function Chip({ kind, children }: { kind: string; children: string }) {
  return <span className={`chip chip-${kind}`}>{children}</span>
}

function EvidenceBlock({ item, check }: { item: EvidenceCard; check?: CheckResult }) {
  const observation = observationFor(item.id)
  return <article className="evidence-card">
    <div className="card-head">
      <h3>{item.title}</h3>
      <Chip kind="demo">Synthetic demo</Chip>
    </div>
    <p className="meta">
      {item.source.toUpperCase()} · {item.locator} · {TIME_LABEL[item.time_basis]} · {utcStamp(item.observed_at)}
    </p>
    <p className="meta">Subject: {item.subject_ref ?? 'not identified'} · Hash {shortHash(item.content_sha256)} identifies this excerpt, not authenticity.</p>
    {observation && <p className="meta">{CATEGORY_LABEL[observation.category]} · {MATCH_LABEL[observation.subject_match]}</p>}
    <pre className="excerpt">{item.excerpt}</pre>
    {check && <CheckNote result={check} />}
  </article>
}

function CheckNote({ result }: { result: CheckResult }) {
  return <div className={`check check-${result.status}`}>
    <p><Chip kind={result.status}>{CHECK_LABEL[result.status]}</Chip></p>
    <p>{result.reason}</p>
    <p className="hint">{CHECK_LIMIT[result.status]} Rule {result.rule_version}. No live model ID.</p>
  </div>
}

export function EvidenceScreen({ bench, onBench, view, onView }: Props) {
  const { t } = useT()
  const runtime = useRuntime()
  const liveGoal: Goal | null = runtime.active
  return <div className="stack">
    {/* The static storyboard is only for the read-only public preview; the local app uses the live agent. */}
    {runtime.preview && <BenchSwitch value={bench} onChange={onBench} caption={t('bench')} labels={{ live: t('bench_live'), demo: t('bench_demo') }} />}
    {bench === 'live' || !runtime.preview ? <LiveEvidence /> : <EvidenceDemo liveGoal={liveGoal} view={view} onView={onView} />}
  </div>
}

function EvidenceDemo({ liveGoal, view, onView }: { liveGoal: Goal | null; view: DemoViewId; onView: (view: DemoViewId) => void }) {
  const { t } = useT()
  return <div className="stack">
    <DemoStrip
      headline={t('demo_headline')}
      live={liveGoal ? `${t('live_goal')}: ${liveGoal.company}` : t('no_goal_selected')}
      labels={{ details: t('details'), hide: t('hide') }}
      details={[t('ev_detail'), liveGoal ? t('ev_live', { goal: `${liveGoal.company} / ${liveGoal.account_ref}` }) : t('ev_nolive')]}
    />
    <div className="toolbar">
      <div className="lcd lcd-scene">
        <p className="lcd-kicker">{t('scene')}</p>
        <p className="lcd-title">{DEMO_VIEWS.find(item => item.id === view)?.label}</p>
        <LedRail items={DEMO_VIEWS} value={view} />
      </div>
      <div className="state-groups">
        {STATE_GROUPS.map(group => <div key={group.id} className="state-group">
          <div className="module-head">
            <span className="engraved">{t(group.key)}</span>
            <span className="module-index">{group.ids.length}</span>
          </div>
          <div className="state-switch" role="toolbar" aria-label={t(group.key)}>
            {group.ids.map(id => DEMO_VIEWS.find(item => item.id === id)!).map(item => <button type="button" key={item.id} className="secondary" aria-pressed={view === item.id} onClick={() => onView(item.id)}>{item.label}</button>)}
          </div>
        </div>)}
      </div>
    </div>
    {view === 'loading' && <section className="panel" aria-busy="true"><h2>Loading</h2><p>Loading synthetic demo… This is a labeled loading state, not a live request. Real imports live on the Local API workbench.</p></section>}
    {view === 'failed' && <section className="panel"><h2>Failed</h2><p role="alert" className="error">Demo fixture could not be displayed. This is a synthetic failure state, not an error from the local evidence API.</p><p className="hint">Synthetic job {FAILED_JOB.id}: {FAILED_JOB.status}, attempt {FAILED_JOB.attempts}. No worker is running.</p></section>}
    {view === 'empty' && <section className="panel"><h2>Empty</h2><p>No evidence is attached to this view. This empty state is a synthetic demo; real files are imported on the Local API workbench.</p></section>}
    {view === 'story' && <Story />}
    {view === 'vague' && <SingleCommitment kind="vague" />}
    {view === 'partial' && <SingleCommitment kind="partial" />}
    {view === 'cannot_check' && <section className="panel"><h2>Cannot check</h2><EvidenceBlock item={EVIDENCE.unknown} check={CHECKS.unknown} /></section>}
  </div>
}

const TIMELINE = [
  { id: 'commitment', label: 'Commitment', meta: `${utcStamp(COMMITMENTS.explicit.effective_at)} · Day 0` },
  { id: 'receipt', label: 'Service mail', meta: `${utcStamp(EVIDENCE.receipt.observed_at)} · Day 8` },
  { id: 'promo', label: 'Marketing mail', meta: `${utcStamp(EVIDENCE.promo.observed_at)} · Day 10` },
] as const
type TimelineId = (typeof TIMELINE)[number]['id']

function Story() {
  const { t } = useT()
  const commitment = COMMITMENTS.explicit
  const [at, setAt] = useState<TimelineId>('commitment')
  const lit = (id: TimelineId) => at === id ? 'panel lit' : 'panel'
  return <div className="stack">
    <Slider items={TIMELINE} value={at} onChange={setAt} caption={t('timeline')} readoutLabel={t('highlighted_card')} />
    <div className="compare story-row">
    <section className={lit('commitment')}>
      <h2>{t('original_commitment')}</h2>
      <p className="meta"><Chip kind={commitment.status}>{COMMITMENT_LABEL[commitment.status]}</Chip> Effective {utcStamp(commitment.effective_at)}</p>
      <p>Stop marketing emails. Keep account access, order receipts, and security notices.</p>
      <pre className="excerpt">{commitment.excerpt}</pre>
      <CheckNote result={CHECKS.confirmed} />
    </section>
    <section className={lit('receipt')}>
      <h2>{t('later_service')}</h2>
      <EvidenceBlock item={EVIDENCE.receipt} check={CHECKS.receipt} />
    </section>
    <section className={lit('promo')}>
      <h2>{t('later_marketing')}</h2>
      <EvidenceBlock item={EVIDENCE.promo} check={CHECKS.promo} />
    </section>
    </div>
  </div>
}

function SingleCommitment({ kind }: { kind: 'vague' | 'partial' }) {
  const commitment = COMMITMENTS[kind]
  return <section className="panel">
    <h2>{commitment.title}</h2>
    <p className="meta"><Chip kind={commitment.status}>{COMMITMENT_LABEL[commitment.status]}</Chip></p>
    {commitment.missing_fields.length > 0 && <p>Missing: {commitment.missing_fields.join('; ')}.</p>}
    <pre className="excerpt">{commitment.excerpt}</pre>
    <CheckNote result={CHECKS[kind]} />
  </section>
}
