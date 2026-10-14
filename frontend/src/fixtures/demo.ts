/** Invented T03 UI fixtures. Not real people, companies, mail, or outcomes. Not connected to the Goal API. */

import type {
  CheckResult,
  Commitment,
  Draft,
  Evidence,
  Job,
  Observation,
  OutboundPlan,
} from '../api'

export const DEMO_GOAL_ID = '11111111-1111-4111-8111-111111111111'

export const EXCERPTS = {
  confirm_explicit: `From: privacy@example.invalid
Subject: Marketing preference update

Your Example Shop account synthetic-account will no longer receive marketing emails. Order receipts and security notices will continue as before.`,
  confirm_vague: `From: noreply@example.invalid
Subject: Your request

Your preferences have been updated.`,
  confirm_partial: `From: privacy@example.invalid
Subject: Promotional email settings

We will reduce promotional emails to this address. Other notices may still be sent.`,
  receipt: `From: orders@example.invalid
Subject: Your order 1001

Thanks for your purchase. This is an order receipt for synthetic-account. It is not a promotion.`,
  promo: `From: deals@example.invalid
Subject: Weekend deals just for you

Don't miss 20% off selected items this weekend. Shop now. Unsubscribe at the bottom of this message.`,
  unknown: `From: offers@example.invalid
Subject: Special offer (forwarded)

Fwd: older campaign. The original Date header is missing, and the account in the body is not the same as synthetic-account.`,
} as const

export const PAYLOAD_CANONICAL = '{"include":["commitment_scope","observation_category","redacted_excerpts"],"omit_local":["raw_eml","account_ref","full_headers"],"provider":"nebius","purpose":"analyze","question":"Is this later message marketing after a stop-marketing commitment?"}'

const IDS = {
  confirm: '22222222-2222-4222-8222-222222222221',
  receipt: '22222222-2222-4222-8222-222222222222',
  promo: '22222222-2222-4222-8222-222222222223',
  vague: '22222222-2222-4222-8222-222222222224',
  partial: '22222222-2222-4222-8222-222222222225',
  unknown: '22222222-2222-4222-8222-222222222226',
} as const

export type EvidenceCard = Evidence & { title: string; excerpt: string }

function evidence(
  id: string,
  source: Evidence['source'],
  locator: string,
  hash: string,
  observed_at: string | null,
  time_basis: Evidence['time_basis'],
  subject_ref: string | null,
  title: string,
  excerpt: string,
): EvidenceCard {
  return {
    id, goal_id: DEMO_GOAL_ID, source, provenance: 'synthetic', locator,
    content_sha256: hash, observed_at, time_basis, subject_ref, title, excerpt,
  }
}

export const EVIDENCE = {
  confirm: evidence(IDS.confirm, 'eml', 'demo/confirmation.eml', 'bd0ca710310141702701851db5ac662e29067b1e38013b66f931a49a326a169c', '2026-03-02T09:15:00Z', 'unverified_header', 'synthetic-account', 'Company confirmation', EXCERPTS.confirm_explicit),
  receipt: evidence(IDS.receipt, 'eml', 'demo/order-receipt.eml', '0b0cdb3b44cd3cd89d131af9e68a4135ccfd5b27bbe92a97f8c3a4ca2df87b3c', '2026-03-10T08:02:00Z', 'unverified_header', 'synthetic-account', 'Order receipt', EXCERPTS.receipt),
  promo: evidence(IDS.promo, 'eml', 'demo/weekend-deals.eml', '56a80215c8623772bdab6264ce2d073cecd88dc66b0d01d2239fcec271c8f5ab', '2026-03-12T18:40:00Z', 'unverified_header', 'synthetic-account', 'Marketing message', EXCERPTS.promo),
  vague: evidence(IDS.vague, 'eml', 'demo/vague-reply.eml', '959e4ad178b684db1ece9633e7efb5700e05e2b8877d97067211a1d2b17334d5', '2026-03-02T09:15:00Z', 'unverified_header', null, 'Vague reply', EXCERPTS.confirm_vague),
  partial: evidence(IDS.partial, 'txt', 'demo/partial-reply.txt', '1da386bc73d11f411f4cb57ffc0c7089fd28bdb9fa8c73e658abb1f7fc7bfc2a', '2026-03-02T11:00:00Z', 'unverified_header', 'synthetic-account', 'Partial reply', EXCERPTS.confirm_partial),
  unknown: evidence(IDS.unknown, 'eml', 'demo/forwarded-offer.eml', '07ae0610be2131f201d256b4d17e55e77c7f0d455e3dc77daf7b9dfc23022a9d', null, 'unknown', null, 'Uncheckable message', EXCERPTS.unknown),
} as const

export type CommitmentCard = Commitment & { title: string; excerpt: string }

export const COMMITMENTS: Record<'explicit' | 'vague' | 'partial', CommitmentCard> = {
  explicit: {
    id: '33333333-3333-4333-8333-333333333331',
    goal_id: DEMO_GOAL_ID, goal_version: 1, evidence_ids: [IDS.confirm],
    scope: ['Stop marketing emails', 'Keep order receipts', 'Keep security notices'],
    effective_at: '2026-03-02T09:15:00Z', missing_fields: [], status: 'explicit',
    title: 'Saved commitment', excerpt: EXCERPTS.confirm_explicit,
  },
  vague: {
    id: '33333333-3333-4333-8333-333333333332',
    goal_id: DEMO_GOAL_ID, goal_version: 1, evidence_ids: [IDS.vague],
    scope: [], effective_at: null,
    missing_fields: ['which account', 'which channels', 'effective time'],
    status: 'unclear', title: 'Unclear reply', excerpt: EXCERPTS.confirm_vague,
  },
  partial: {
    id: '33333333-3333-4333-8333-333333333333',
    goal_id: DEMO_GOAL_ID, goal_version: 1, evidence_ids: [IDS.partial],
    scope: ['Reduce promotional emails to this address'],
    effective_at: null,
    missing_fields: ['whether all marketing channels stop', 'whether security and order mail continue unchanged'],
    status: 'partial', title: 'Partial reply', excerpt: EXCERPTS.confirm_partial,
  },
}

export const OBSERVATIONS: Observation[] = [
  { id: '44444444-4444-4444-8444-444444444441', goal_id: DEMO_GOAL_ID, evidence_id: IDS.receipt, category: 'service', subject_match: 'confirmed' },
  { id: '44444444-4444-4444-8444-444444444442', goal_id: DEMO_GOAL_ID, evidence_id: IDS.promo, category: 'marketing', subject_match: 'confirmed' },
  { id: '44444444-4444-4444-8444-444444444443', goal_id: DEMO_GOAL_ID, evidence_id: IDS.unknown, category: 'unknown', subject_match: 'unknown' },
]

export const CHECKS: Record<'confirmed' | 'receipt' | 'promo' | 'vague' | 'partial' | 'unknown', CheckResult> = {
  confirmed: {
    id: '55555555-5555-4555-8555-555555555551', goal_id: DEMO_GOAL_ID, goal_version: 1,
    status: 'company_confirmed',
    reason: 'The company named a stop on marketing emails and said receipts and security notices continue. This is a claim, not proof that every backend system was updated.',
    evidence_ids: [IDS.confirm], rule_version: 'demo-check-0', model_id: null,
  },
  receipt: {
    id: '55555555-5555-4555-8555-555555555552', goal_id: DEMO_GOAL_ID, goal_version: 1,
    status: 'no_conflict_observed',
    reason: 'The later order receipt is service mail for the same synthetic account. No conflict was observed in this message. That is not a compliance finding.',
    evidence_ids: [IDS.confirm, IDS.receipt], rule_version: 'demo-check-0', model_id: null,
  },
  promo: {
    id: '55555555-5555-4555-8555-555555555553', goal_id: DEMO_GOAL_ID, goal_version: 1,
    status: 'possible_conflict',
    reason: 'A later marketing message arrived for the same synthetic account after the stated stop. This is a candidate inconsistency, not a legal determination.',
    evidence_ids: [IDS.confirm, IDS.promo], rule_version: 'demo-check-0', model_id: null,
  },
  vague: {
    id: '55555555-5555-4555-8555-555555555554', goal_id: DEMO_GOAL_ID, goal_version: 1,
    status: 'cannot_check',
    reason: 'The reply does not say which account, which channels, or when a change takes effect. Traceback does not treat a vague confirmation as done.',
    evidence_ids: [IDS.vague], rule_version: 'demo-check-0', model_id: null,
  },
  partial: {
    id: '55555555-5555-4555-8555-555555555555', goal_id: DEMO_GOAL_ID, goal_version: 1,
    status: 'cannot_check',
    reason: 'The reply covers a reduction in promotional mail but not a full stop, and it leaves other channels unspecified. A partial answer is not a completed goal.',
    evidence_ids: [IDS.partial], rule_version: 'demo-check-0', model_id: null,
  },
  unknown: {
    id: '55555555-5555-4555-8555-555555555556', goal_id: DEMO_GOAL_ID, goal_version: 1,
    status: 'cannot_check',
    reason: 'Time is unknown and the subject does not match synthetic-account. Missing identity or time is not a pass.',
    evidence_ids: [IDS.unknown], rule_version: 'demo-check-0', model_id: null,
  },
}

export const DRAFT: Draft = {
  id: '66666666-6666-4666-8666-666666666661',
  goal_id: DEMO_GOAL_ID,
  version: 1,
  recipient_url: null,
  generated_by: 'template',
  generation_plan_id: null,
  body: `Hello Example Shop privacy team,

On 2 March 2026 you wrote that this account would stop receiving marketing emails while order receipts and security notices continue.

On 12 March 2026 a message with subject "Weekend deals just for you" arrived for the same account. That looks like marketing after the commitment.

Please confirm whether marketing emails have been stopped for this account, and whether that later message was sent in error.

This is a draft. It has not been sent.`,
  evidence_ids: [IDS.confirm, IDS.promo],
  status: 'draft',
  approved_content_sha256: null,
}

export const OUTBOUND: OutboundPlan[] = [
  {
    id: '77777777-7777-4777-8777-777777777771',
    goal_id: DEMO_GOAL_ID, goal_version: 1, purpose: 'analyze', provider: 'nebius',
    payload_sha256: 'e9166e85bc46cd446936597b10a1fb90b68f35b8d20655b3551dacf7f25c23d8',
    authorization_version: 1, status: 'pending',
  },
  {
    id: '77777777-7777-4777-8777-777777777772',
    goal_id: DEMO_GOAL_ID, goal_version: 1, purpose: 'public_company_search', provider: 'tavily',
    payload_sha256: 'e9166e85bc46cd446936597b10a1fb90b68f35b8d20655b3551dacf7f25c23d8',
    authorization_version: 1, status: 'revoked',
  },
]

export const FAILED_JOB: Job = {
  id: '88888888-8888-4888-8888-888888888881',
  goal_id: DEMO_GOAL_ID, input_version: 1, idempotency_key: 'demo-analyze-1',
  status: 'failed', attempts: 1, lease_until: null,
}

export type DemoViewId = 'story' | 'empty' | 'loading' | 'failed' | 'vague' | 'partial' | 'cannot_check'

export const DEMO_VIEWS: { id: DemoViewId; label: string }[] = [
  { id: 'story', label: 'Main story' },
  { id: 'empty', label: 'Empty' },
  { id: 'loading', label: 'Loading' },
  { id: 'failed', label: 'Failed' },
  { id: 'vague', label: 'Vague reply' },
  { id: 'partial', label: 'Partial reply' },
  { id: 'cannot_check', label: 'Cannot check' },
]
