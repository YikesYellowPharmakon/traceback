import type { components } from './api-schema'

export type Goal = components['schemas']['Goal']
export type GoalCreate = components['schemas']['GoalCreate']
export type Evidence = components['schemas']['Evidence']
export type EvidenceDetail = components['schemas']['EvidenceDetail']
export type EvidenceExcerpt = components['schemas']['EvidenceExcerpt']
export type EvidenceImportResult = components['schemas']['EvidenceImportResult']
export type Commitment = components['schemas']['Commitment']
export type Observation = components['schemas']['Observation']
export type CheckResult = components['schemas']['CheckResult']
export type Draft = components['schemas']['Draft']
export type OutboundPlan = components['schemas']['OutboundPlan']
export type OutboundDetail = components['schemas']['OutboundDetail']
export type OutboundReceipt = components['schemas']['OutboundReceipt']
export type OutboundAudit = components['schemas']['OutboundAudit']
export type PlanCreate = components['schemas']['PlanCreate']
export type PlanDecision = components['schemas']['PlanDecision']
export type ClipSelection = components['schemas']['ClipSelection']
export type RuntimeCapabilities = components['schemas']['RuntimeCapabilities']
export type Job = components['schemas']['Job']
export type AnalysisCheck = components['schemas']['AnalysisCheck']
export type CheckCreate = components['schemas']['CheckCreate']
export type CheckedCitation = components['schemas']['CheckedCitation']
export type CandidateItem = components['schemas']['CandidateItem']
export type DraftDetail = components['schemas']['DraftDetail']
export type DraftCreate = components['schemas']['DraftCreate']
export type DraftApproval = components['schemas']['DraftApproval']
export type ContactVerify = components['schemas']['ContactVerify']
export type VerifiedContact = components['schemas']['VerifiedContact']
export type DispatchJob = components['schemas']['DispatchJob']
export type AgentEvent = components['schemas']['AgentEvent']
export type StandingGrant = components['schemas']['StandingGrant']
export type StandingGrantCreate = components['schemas']['StandingGrantCreate']
export type MemoryItem = components['schemas']['MemoryItem']
export type MemoryCreate = components['schemas']['MemoryCreate']
export type SkillInfo = components['schemas']['SkillInfo']

/** Import limit enforced by the local API while streaming; checked client-side first to avoid a doomed upload. */
export const IMPORT_MAX_BYTES = 256 * 1024
export const CLIP_LIMIT = 6
export const REQUEST_TIMEOUT_MS = 10_000

const CLIENT_HEADER = { 'X-Traceback-Client': 'local-ui' }

export type ApiErrorKind = 'http' | 'timeout' | 'aborted' | 'network'

/**
 * One error type for every call. `detail` carries the server's fixed detail string or the first
 * validation message; the API never echoes submitted values, so it is safe to show.
 * A timeout or network failure on a write is NOT proof that nothing was stored.
 */
export class ApiError extends Error {
  readonly status: number
  readonly detail: string | null
  readonly kind: ApiErrorKind
  constructor(kind: ApiErrorKind, status: number, detail: string | null) {
    super(detail ?? `${kind} ${status}`)
    this.name = 'ApiError'
    this.kind = kind
    this.status = status
    this.detail = detail
  }
  get uncertain() { return this.kind === 'timeout' || this.kind === 'network' }
}

export function isApiError(value: unknown): value is ApiError {
  return value instanceof ApiError
}

function withTimeout(signal?: AbortSignal, ms = REQUEST_TIMEOUT_MS) {
  const controller = new AbortController()
  const timer = window.setTimeout(() => controller.abort(new DOMException('Timed out', 'TimeoutError')), ms)
  const abort = () => controller.abort(signal?.reason)
  if (signal?.aborted) abort()
  else signal?.addEventListener('abort', abort, { once: true })
  return {
    signal: controller.signal,
    cleanup: () => {
      window.clearTimeout(timer)
      signal?.removeEventListener('abort', abort)
    },
  }
}

async function readDetail(response: Response): Promise<string | null> {
  try {
    const body: unknown = await response.json()
    if (typeof body !== 'object' || body === null || !('detail' in body)) return null
    const detail = (body as { detail: unknown }).detail
    if (typeof detail === 'string') return detail.slice(0, 300)
    if (Array.isArray(detail)) {
      const first = detail[0] as { msg?: unknown; loc?: unknown } | undefined
      const msg = typeof first?.msg === 'string' ? first.msg : null
      const loc = Array.isArray(first?.loc) ? first.loc.filter(x => typeof x === 'string').join('.') : ''
      return msg ? `${loc ? loc + ': ' : ''}${msg}`.slice(0, 300) : null
    }
  } catch { /* non-JSON body: nothing safe to show */ }
  return null
}

async function request<T>(path: string, init: RequestInit = {}, signal?: AbortSignal, ms?: number): Promise<T> {
  const deadline = withTimeout(signal, ms)
  try {
    const response = await fetch(path, { ...init, signal: deadline.signal })
    if (!response.ok) throw new ApiError('http', response.status, await readDetail(response))
    // Headers may arrive after the write commits, while the body fails later.
    // Keep body consumption inside the same uncertainty/error boundary.
    return await response.json() as T
  } catch (problem) {
    if (isApiError(problem)) throw problem
    if (signal?.aborted) throw new ApiError('aborted', 0, null)
    if (problem instanceof DOMException && ['TimeoutError', 'AbortError'].includes(problem.name)) {
      throw new ApiError('timeout', 0, null)
    }
    throw new ApiError('network', 0, null)
  } finally { deadline.cleanup() }
}

function json(method: 'POST' | 'PATCH', body: unknown): RequestInit {
  return { method, headers: { 'Content-Type': 'application/json', ...CLIENT_HEADER }, body: JSON.stringify(body) }
}

/* Runtime facts. No network call is made by the server for this; configured is not validated. */
export const getCapabilities = (signal?: AbortSignal) => request<RuntimeCapabilities>('/api/capabilities', {}, signal)

/* Goals */
export const listGoals = (signal?: AbortSignal, offset = 0) => request<Goal[]>(offset === 0 ? '/api/goals' : `/api/goals?limit=50&offset=${offset}`, {}, signal)
export const getGoal = (goalId: string, signal?: AbortSignal) => request<Goal>(`/api/goals/${encodeURIComponent(goalId)}`, {}, signal)
export const createGoal = (goal: GoalCreate) => request<Goal>('/api/goals', json('POST', goal))

/* Evidence (T04). Raw octet-stream body; filename and provenance travel as query parameters. */
export const listEvidence = (goalId: string, signal?: AbortSignal, offset = 0) =>
  request<EvidenceDetail[]>(`/api/goals/${goalId}/evidence?limit=100${offset ? `&offset=${offset}` : ''}`, {}, signal)
export const getEvidence = (goalId: string, evidenceId: string, signal?: AbortSignal) =>
  request<EvidenceDetail>(`/api/goals/${goalId}/evidence/${evidenceId}`, {}, signal)
export const getExcerpt = (goalId: string, evidenceId: string, start: number, end: number, signal?: AbortSignal) =>
  request<EvidenceExcerpt>(`/api/goals/${goalId}/evidence/${evidenceId}/text?start_line=${start}&end_line=${end}`, {}, signal)
export const originalUrl = (goalId: string, evidenceId: string) => `/api/goals/${goalId}/evidence/${evidenceId}/original`
export const importEvidence = (goalId: string, file: File) => {
  const query = new URLSearchParams({ filename: file.name, provenance: 'synthetic' })
  return request<EvidenceImportResult>(`/api/goals/${goalId}/evidence?${query}`, {
    method: 'POST', headers: { 'Content-Type': 'application/octet-stream', ...CLIENT_HEADER }, body: file,
  })
}

/* Outbound plans (T05). Create/approve/revoke are local; nothing here dispatches. */
export const listPlans = (goalId: string, signal?: AbortSignal, offset = 0) =>
  request<OutboundDetail[]>(`/api/goals/${goalId}/outbound?limit=100${offset ? `&offset=${offset}` : ''}`, {}, signal)
export const getPlan = (goalId: string, planId: string, signal?: AbortSignal) =>
  request<OutboundReceipt>(`/api/goals/${goalId}/outbound/${planId}`, {}, signal)
export const createPlan = (goalId: string, plan: PlanCreate) =>
  request<OutboundDetail>(`/api/goals/${goalId}/outbound`, json('POST', plan))
export const approvePlan = (goalId: string, planId: string, decision: PlanDecision) =>
  request<OutboundDetail>(`/api/goals/${goalId}/outbound/${planId}/approve`, json('POST', decision))
export const revokePlan = (goalId: string, planId: string, decision: PlanDecision) =>
  request<OutboundDetail>(`/api/goals/${goalId}/outbound/${planId}/revoke`, json('POST', decision))
export const listAudit = (goalId: string, signal?: AbortSignal, offset = 0) =>
  request<OutboundAudit[]>(`/api/goals/${goalId}/outbound/audit?limit=100${offset ? `&offset=${offset}` : ''}`, {}, signal)

/* Comparisons (T06). No extra provider call; the server reads a succeeded analysis receipt. */
export const listChecks = (goalId: string, signal?: AbortSignal, offset = 0) =>
  request<AnalysisCheck[]>(`/api/goals/${goalId}/checks?limit=100${offset ? `&offset=${offset}` : ''}`, {}, signal)
export const getCheck = (goalId: string, checkId: string, signal?: AbortSignal) =>
  request<AnalysisCheck>(`/api/goals/${goalId}/checks/${checkId}`, {}, signal)
export const createCheck = (goalId: string, data: CheckCreate) =>
  request<AnalysisCheck>(`/api/goals/${goalId}/checks`, json('POST', data))

/* Contacts and drafts (T08). Export is text/plain, not JSON. */
export const listDrafts = (goalId: string, signal?: AbortSignal, offset = 0) =>
  request<DraftDetail[]>(`/api/goals/${goalId}/drafts?limit=100${offset ? `&offset=${offset}` : ''}`, {}, signal)
export const getDraft = (goalId: string, draftId: string, signal?: AbortSignal) =>
  request<DraftDetail>(`/api/goals/${goalId}/drafts/${draftId}`, {}, signal)
export const createDraft = (goalId: string, data: DraftCreate) =>
  request<DraftDetail>(`/api/goals/${goalId}/drafts`, json('POST', data))
export const approveDraft = (goalId: string, draftId: string, data: DraftApproval) =>
  request<DraftDetail>(`/api/goals/${goalId}/drafts/${draftId}/approve`, json('POST', data))
export const verifyContact = (goalId: string, data: ContactVerify) =>
  request<VerifiedContact>(`/api/goals/${goalId}/contacts/verify`, json('POST', data))
export const getContact = (goalId: string, contactId: string, signal?: AbortSignal) =>
  request<VerifiedContact>(`/api/goals/${goalId}/contacts/${contactId}`, {}, signal)
export const listJobs = (goalId: string, signal?: AbortSignal) =>
  request<DispatchJob[]>(`/api/goals/${goalId}/jobs?limit=100`, {}, signal)

function filenameFrom(header: string | null, fallback: string): string {
  const match = header?.match(/filename="([^"]+)"/)
  return match?.[1] && !match[1].includes('/') && !match[1].includes('\\') ? match[1] : fallback
}

/** Approved draft bytes. Never parsed as JSON. Export is not sending. */
export async function exportDraft(goalId: string, draftId: string, signal?: AbortSignal): Promise<{ filename: string; body: string }> {
  const deadline = withTimeout(signal)
  try {
    const response = await fetch(`/api/goals/${goalId}/drafts/${draftId}/export`, {
      method: 'POST', headers: { ...CLIENT_HEADER }, signal: deadline.signal,
    })
    if (!response.ok) throw new ApiError('http', response.status, await readDetail(response))
    const type = (response.headers.get('content-type') ?? '').split(';', 1)[0].trim().toLowerCase()
    if (type && type !== 'text/plain') throw new ApiError('http', response.status, 'unexpected_export_type')
    const body = await response.text()
    return { filename: filenameFrom(response.headers.get('content-disposition'), `follow-up-${draftId}.txt`), body }
  } catch (problem) {
    if (isApiError(problem)) throw problem
    if (signal?.aborted) throw new ApiError('aborted', 0, null)
    if (problem instanceof DOMException && ['TimeoutError', 'AbortError'].includes(problem.name)) {
      throw new ApiError('timeout', 0, null)
    }
    throw new ApiError('network', 0, null)
  } finally { deadline.cleanup() }
}

/** One goal snapshot. Original files, unencrypted. Not sending, deletion, or a restorable backup. */
export async function archiveCase(goalId: string, signal?: AbortSignal): Promise<{ filename: string; body: Blob }> {
  const deadline = withTimeout(signal)
  try {
    const response = await fetch(`/api/goals/${goalId}/archive`, {
      method: 'POST', headers: { ...CLIENT_HEADER, Accept: 'application/zip' }, signal: deadline.signal,
    })
    if (!response.ok) throw new ApiError('http', response.status, await readDetail(response))
    const type = (response.headers.get('content-type') ?? '').split(';', 1)[0].trim().toLowerCase()
    if (type && type !== 'application/zip') throw new ApiError('http', response.status, 'unexpected_archive_type')
    const body = await response.blob()
    return { filename: filenameFrom(response.headers.get('content-disposition'), `traceback-case-${goalId}.zip`), body }
  } catch (problem) {
    if (isApiError(problem)) throw problem
    if (signal?.aborted) throw new ApiError('aborted', 0, null)
    if (problem instanceof DOMException && ['TimeoutError', 'AbortError'].includes(problem.name)) {
      throw new ApiError('timeout', 0, null)
    }
    throw new ApiError('network', 0, null)
  } finally { deadline.cleanup() }
}

/* ---- Agent (background loop, standing grants, memory) ---- */
const post = (body?: unknown): RequestInit => body === undefined
  ? { method: 'POST', headers: { ...CLIENT_HEADER } } : json('POST', body)

export const listActivity = (openOnly = false, signal?: AbortSignal) =>
  request<AgentEvent[]>(`/api/activity?limit=100${openOnly ? '&open_only=true' : ''}`, {}, signal)
export const listGoalActivity = (goalId: string, signal?: AbortSignal) =>
  request<AgentEvent[]>(`/api/goals/${goalId}/activity?limit=100`, {}, signal)
export const resolveEvent = (goalId: string, eventId: string) =>
  request<AgentEvent>(`/api/goals/${goalId}/activity/${eventId}/resolve`, post())
/** Runs one agent pass for this goal now. Calls are made only under an active standing grant. */
export const runAgent = (goalId: string) => request<AgentEvent[]>(`/api/goals/${goalId}/agent/run`, post(), undefined, 120_000)
export const retryStep = (goalId: string, claim: string) =>
  request<{ released: boolean }>(`/api/goals/${goalId}/agent/retry`, post({ claim }))
export const listGrants = (goalId: string, signal?: AbortSignal) =>
  request<StandingGrant[]>(`/api/goals/${goalId}/grants`, {}, signal)
export const createGrant = (goalId: string, data: StandingGrantCreate) =>
  request<StandingGrant>(`/api/goals/${goalId}/grants`, post(data))
export const revokeGrant = (goalId: string, grantId: string) =>
  request<StandingGrant>(`/api/goals/${goalId}/grants/${grantId}/revoke`, post())
export const listContacts = (goalId: string, signal?: AbortSignal) =>
  request<VerifiedContact[]>(`/api/goals/${goalId}/contacts`, {}, signal)
export const listSkills = (signal?: AbortSignal) => request<SkillInfo[]>('/api/skills', {}, signal)
export const listMemory = (signal?: AbortSignal) => request<MemoryItem[]>('/api/memory', {}, signal)
export const createMemory = (data: MemoryCreate) => request<MemoryItem>('/api/memory', post(data))
export const updateMemory = (id: string, text: string) => request<MemoryItem>(`/api/memory/${id}`, json('PATCH', { text }))
export async function deleteMemory(id: string): Promise<void> {
  const deadline = withTimeout()
  try {
    const response = await fetch(`/api/memory/${id}`, { method: 'DELETE', headers: { ...CLIENT_HEADER }, signal: deadline.signal })
    if (!response.ok) throw new ApiError('http', response.status, await readDetail(response))
  } catch (problem) {
    if (isApiError(problem)) throw problem
    throw new ApiError('network', 0, null)
  } finally { deadline.cleanup() }
}
export const startSimulation = (goalId: string, intervalSeconds: number) =>
  request<{ simulated: boolean; messages: { index: number; deliver_at: string; filename: string; delivered: boolean }[] }>(
    `/api/goals/${goalId}/simulator`, post({ scenario: 'stop_marketing', interval_seconds: intervalSeconds }))
