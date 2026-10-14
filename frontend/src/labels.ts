import type { AnalysisCheck, CheckResult, Commitment, DispatchJob, DraftDetail, Observation, OutboundAudit, OutboundDetail, OutboundPlan } from './api'

export const CHECK_LABEL: Record<CheckResult['status'], string> = {
  company_confirmed: 'Company confirmed a claim',
  no_conflict_observed: 'No conflict observed',
  possible_conflict: 'Possible conflict',
  cannot_check: 'Cannot check',
}

export const CHECK_LIMIT: Record<CheckResult['status'], string> = {
  company_confirmed: 'A confirmation is a claim. It is not proof that every backend system was updated.',
  no_conflict_observed: 'No conflict in the selected evidence is not a finding of compliance.',
  possible_conflict: 'A candidate inconsistency is not a legal determination.',
  cannot_check: 'Missing time, identity, or scope is not a pass.',
}

export const COMMITMENT_LABEL: Record<Commitment['status'], string> = {
  explicit: 'Explicit',
  partial: 'Partial',
  unclear: 'Unclear',
}

export const CATEGORY_LABEL: Record<Observation['category'], string> = {
  marketing: 'Marketing',
  service: 'Service',
  mixed: 'Mixed',
  unknown: 'Unknown category',
}

export const MATCH_LABEL: Record<Observation['subject_match'], string> = {
  confirmed: 'Subject match confirmed',
  candidate: 'Subject match candidate',
  unknown: 'Subject match unknown',
}

export const TIME_LABEL = {
  unverified_header: 'Time from unverified header',
  user_confirmed: 'Time confirmed by user',
  unknown: 'Time unknown',
} as const

export const OUTBOUND_STATUS: Record<OutboundPlan['status'], string> = {
  pending: 'Pending authorization',
  approved: 'Approved',
  revoked: 'Revoked',
  consumed: 'Sent once',
}

export const OUTCOME_LABEL: Record<OutboundDetail['outcome'], string> = {
  not_started: 'Not started',
  started: 'Started, result unknown',
  succeeded: 'Completed',
  failed: 'Failed',
}

export const AUDIT_LABEL: Record<OutboundAudit['event'], string> = {
  created: 'Created',
  approved: 'Approved by you',
  approved_by_grant: 'Approved by agent permission',
  revoked: 'Revoked',
  dispatch_started: 'Dispatch started',
  dispatch_succeeded: 'Dispatch succeeded',
  dispatch_failed: 'Dispatch failed',
}

export const PROVIDER_LABEL: Record<OutboundDetail['provider'], string> = {
  nebius: 'NVIDIA Nemotron on Nebius',
  tavily: 'Tavily web search',
}

export const APPROVER_LABEL = { user: 'Approved by you', standing_grant: 'Approved by agent permission' } as const

export const PURPOSE_LABEL: Record<OutboundDetail['purpose'], string> = {
  analyze: 'Analysis',
  public_company_search: 'Public company search',
  draft_followup: 'Draft writing',
  select_contact: 'Contact selection',
}

export const ANALYSIS_LABEL: Record<AnalysisCheck['status'], string> = {
  possible_conflict: 'Possible conflict',
  no_conflict_observed: 'No conflict observed',
  cannot_check: 'Cannot check',
}

export const ANALYSIS_LIMIT: Record<AnalysisCheck['status'], string> = {
  possible_conflict: 'A candidate inconsistency that needs review. It is not a finding of unlawfulness or failed deletion.',
  no_conflict_observed: 'No conflict in the two selected records. That is not a finding of compliance.',
  cannot_check: 'Missing identity, time, scope or distinct sources is not a pass.',
}

export const DRAFT_STATUS: Record<DraftDetail['status'], string> = {
  draft: 'Draft',
  approved: 'Approved',
  exported: 'Exported, not sent',
}

export const JOB_STATUS: Record<DispatchJob['status'], string> = {
  queued: 'Queued',
  running: 'Running',
  succeeded: 'Completed',
  failed: 'Failed',
  cancelled: 'Cancelled',
}

export function shortId(value: string): string {
  return value.slice(0, 8)
}

export function shortHash(value: string): string {
  return `${value.slice(0, 12)}…`
}

export function utcStamp(value: string | null): string {
  if (!value) return 'No trusted time'
  const trimmed = value.replace('T', ' ').replace(/\.\d+/, '').replace(/Z$/, '').replace(/\+00:00$/, '')
  return `${trimmed} UTC`
}

/* A stable colour class per name, so a list of goals can be told apart at a glance. Decorative only. */
export function toneOf(text: string): string {
  /* FNV-1a: names that differ by one word still land on different tones. */
  let hash = 2166136261
  for (const char of text) hash = Math.imul(hash ^ char.codePointAt(0)!, 16777619)
  return `tone-${(hash >>> 0) % 5}`
}
