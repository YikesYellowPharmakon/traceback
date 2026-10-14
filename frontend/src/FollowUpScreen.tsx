import { useState } from 'react'
import type { Goal } from './api'
import { BenchSwitch, DemoStrip, PaddleSelect, Segmented, StepperSelect } from './controls'
import { Modal } from './Modal'
import { DRAFT, EVIDENCE, OUTBOUND, PAYLOAD_CANONICAL } from './fixtures/demo'
import { OUTBOUND_STATUS, shortHash } from './labels'
import { useT } from './i18n'
import { LiveReview } from './LiveReview'
import { useRuntime, type Bench } from './runtime'

type Props = { bench: Bench; onBench: (bench: Bench) => void }

export function FollowUpScreen({ bench, onBench }: Props) {
  const { t } = useT()
  const runtime = useRuntime()
  const liveGoal = runtime.active
  return <div className="stack">
    {runtime.preview ? <>
      <BenchSwitch value={bench} onChange={onBench} caption={t('bench')} labels={{ live: t('bench_live'), demo: t('bench_demo') }} />
      {bench === 'live' ? <LiveFollowUp /> : <FollowUpDemo liveGoal={liveGoal} />}
    </> : <LiveFollowUp />}
  </div>
}

function LiveFollowUp() {
  return <LiveReview />
}

const CITES = [
  { id: '0', label: 'Confirmation', item: EVIDENCE.confirm, meta: `${EVIDENCE.confirm.title} · ${EVIDENCE.confirm.locator}` },
  { id: '1', label: 'Marketing', item: EVIDENCE.promo, meta: `${EVIDENCE.promo.title} · ${EVIDENCE.promo.locator}` },
] as const

const DRAFT_VIEWS = [{ id: 'body', label: 'Body' }, { id: 'facts', label: 'Facts' }] as const
type DraftView = (typeof DRAFT_VIEWS)[number]['id']

const PLAN_ITEMS = OUTBOUND.map(plan => ({
  id: plan.id,
  label: plan.provider,
  meta: `${plan.purpose.replaceAll('_', ' ')} · ${OUTBOUND_STATUS[plan.status]}`,
}))

function FollowUpDemo({ liveGoal }: { liveGoal: Goal | null }) {
  const { t } = useT()
  const [notice, setNotice] = useState('')
  const [cite, setCite] = useState('0')
  const [planId, setPlanId] = useState(OUTBOUND[0]?.id ?? '')
  const [draftView, setDraftView] = useState<DraftView>('body')

  function refuse(action: string) {
    setNotice(`${action} did not run. This control is a synthetic demo and is not connected. Nothing was sent, approved, revoked, or exported.`)
  }

  return <div className="stack">
    <DemoStrip
      headline={t('demo_headline')}
      live={liveGoal ? `${t('live_goal')}: ${liveGoal.company}` : t('no_goal_selected')}
      labels={{ details: t('details'), hide: t('hide') }}
      details={[t('fu_detail'), liveGoal ? t('fu_live', { goal: liveGoal.company }) : t('fu_nolive')]}
    />

    <div className="rack">
      <StepperSelect items={CITES} value={cite} onChange={setCite} caption={t('citation')} readoutLabel={t('draft_highlight')} />
      <PaddleSelect items={PLAN_ITEMS} value={planId} onChange={setPlanId} caption={t('outbound')} readoutLabel={t('plan_highlight')} />
    </div>

    <div className="compare">
      <section className="panel">
        <div className="section-head">
          <h2>{t('follow_draft')}</h2>
          <Segmented items={DRAFT_VIEWS.map(item => ({ id: item.id, label: item.id === 'body' ? t('view_body') : t('view_facts') }))} value={draftView} onChange={setDraftView} label={t('aria_draft_view')} />
        </div>
        <p className="meta">Status {DRAFT.status} · v{DRAFT.version} · Not sent · No approved hash</p>
        <p>Official contact URL is not verified. Public company search is not connected, so this draft has no recipient URL.</p>
        {draftView === 'body'
          ? <label>{t('draft_body')}<textarea readOnly value={DRAFT.body} rows={16} /></label>
          : <div className="facts">
            <p><strong>Status</strong> {DRAFT.status}</p>
            <p><strong>Version</strong> {DRAFT.version}</p>
            <p><strong>Recipient</strong> None. Official contact URL is not verified.</p>
            <p><strong>Citations</strong> {CITES.length} synthetic excerpts, listed below</p>
            <p><strong>Sent</strong> Never. There is no send path in this prototype.</p>
            <p className="hint">Facts are read from the same fixture as the body. Nothing here is a live record.</p>
          </div>}
        <h3>{t('citations')}</h3>
        <ol className="citations">
          {CITES.map(entry => <li key={entry.id} className={cite === entry.id ? 'hot' : undefined}>
            <p className="meta">{entry.item.title} · {entry.item.locator}</p>
            <pre className="excerpt">{entry.item.excerpt}</pre>
          </li>)}
        </ol>
        <div className="actions">
          <span className="chip chip-demo">{t('demo_only')}</span>
          <button type="button" onClick={() => refuse('Send draft')}>{t('send_draft')}</button>
          <button type="button" className="secondary" onClick={() => refuse('Export draft')}>{t('export_draft')}</button>
        </div>
      </section>
      <section className="panel">
        <h2>{t('outbound_preview')}</h2>
        <p>These fixture plans illustrate the permission boundary. Real plans, comparisons and drafts for a saved goal live on the Local API workbench.</p>
        {OUTBOUND.map(plan => <article key={plan.id} className={plan.id === planId ? 'plan hot' : 'plan'}>
          <h3>{plan.provider} · {plan.purpose.replaceAll('_', ' ')}</h3>
          <p className="meta">{OUTBOUND_STATUS[plan.status]} · Authorization v{plan.authorization_version} · Payload {shortHash(plan.payload_sha256)}</p>
          {plan.status === 'revoked' && <p className="callout">Revoked plans must not start new calls. Already sent payloads cannot be recalled. This control is not connected.</p>}
          {plan.status === 'pending' && <p className="callout">Pending means nothing has been authorized. A draft is not an approval.</p>}
        </article>)}
        <h3>{t('would_leave')}</h3>
        <pre className="excerpt machine">{JSON.stringify(JSON.parse(PAYLOAD_CANONICAL), null, 2)}</pre>
        <p className="hint">Hash is of the canonical JSON, not authenticity. Raw mail, account reference, and full headers stay local in this preview.</p>
        <h3>{t('stays_local')}</h3>
        <ul>
          <li>Full message bodies and headers</li>
          <li>Account reference <code>synthetic-account</code></li>
          <li>File locators on this device</li>
        </ul>
        <div className="actions">
          <span className="chip chip-demo">{t('demo_only')}</span>
          <button type="button" onClick={() => refuse('Approve outbound plan')}>{t('approve_outbound')}</button>
          <button type="button" className="secondary" onClick={() => refuse('Revoke cloud access')}>{t('revoke_access')}</button>
        </div>
      </section>
    </div>
    <Modal open={!!notice} title={t('not_connected')} onClose={() => setNotice('')}>
      <p role="status" className="notice">{notice}</p>
    </Modal>
  </div>
}
