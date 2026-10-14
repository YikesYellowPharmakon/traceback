import { isApiError } from './api'
import type { Strings } from './i18n'

export type Operation = 'goal' | 'import' | 'plan' | 'decision' | 'read' | 'check' | 'draft' | 'contact' | 'export' | 'archive'

type Translate = <K extends keyof Strings>(key: K, vars?: Record<string, string>) => Strings[K]

/**
 * Per-operation error copy. The API never echoes submitted content; fixed detail codes such as
 * `nvidia_model_not_configured` are appended for the 4xx/5xx cases where they help.
 */
export function describeError(t: Translate, problem: unknown, op: Operation): string {
  if (!isApiError(problem)) return t('err_generic', { status: '?' }) as string
  if (problem.kind === 'aborted') return ''
  if (problem.uncertain) return t(op === 'read' ? 'err_network_read' : 'err_timeout_write') as string
  const detail = problem.detail ? ` (${problem.detail})` : ''
  switch (problem.status) {
    case 401: return t('err_session') as string
    case 403:
      if (problem.detail?.startsWith('Public preview')) return t('err_preview_readonly') as string
      if (op === 'import' && problem.detail?.includes('not allowed')) return t('err_import_forbidden') as string
      return `${t('err_forbidden')}${detail}`
    case 404: return t('err_notfound') as string
    case 409: return t(op === 'draft' ? 'err_draft_conflict' : 'err_conflict') as string
    case 413: return t(op === 'archive' ? 'err_archive_large' : 'err_toolarge') as string
    case 415: return `${t('err_unsupported')}${detail}`
    case 422:
      if (op === 'goal') return t('err_goal_invalid') as string
      if (op === 'import') return t('err_import_invalid') as string
      if (op === 'plan') return `${t('err_plan_invalid')}${detail}`
      if (op === 'check') return `${t('err_check_invalid')}${detail}`
      if (op === 'contact') return `${t('err_contact_invalid')}${detail}`
      if (op === 'draft') return `${t('err_draft_invalid')}${detail}`
      return `${t('err_generic', { status: '422' })}${detail}`
    case 503:
      if (problem.detail === 'nvidia_model_not_configured') return t('err_model_missing') as string
      return `${t('err_generic', { status: '503' })}${detail}`
    default:
      return `${t('err_generic', { status: String(problem.status) })}${detail}`
  }
}
