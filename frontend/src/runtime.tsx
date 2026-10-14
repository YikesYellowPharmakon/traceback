import { createContext, useContext } from 'react'
import type { ClipSelection, Goal, RuntimeCapabilities } from './api'

/*
 * Runtime facts come from GET /api/capabilities on every load. The build-time VITE_PREVIEW flag is not
 * consulted for behaviour: while capabilities are loading or failed, every write control stays disabled.
 */
export type CapsState =
  | { status: 'loading' }
  | { status: 'ready'; caps: RuntimeCapabilities }
  | { status: 'failed'; problem: unknown }

export type Clip = ClipSelection & { filename: string }
/** Evidence and Follow-up show either the real local API workbench or the labeled synthetic fixture. Never both mixed. */
export type Bench = 'live' | 'demo'

export type Runtime = {
  state: CapsState
  reload: () => void
  /** Server says public_synthetic_preview: fixed fixtures, all API writes return 403. */
  preview: boolean
  /** Public multi-visitor demo: private workspace per browser, simulated mail, real model calls. */
  hosted: boolean
  /** Server says local_synthetic and the capability flag is on. False while loading or failed. */
  goalWrites: boolean
  evidenceImport: boolean
  /** Analysis preview needs an explicitly configured NVIDIA model on the local API. */
  nebiusPreview: boolean
  tavilyPreview: boolean
  active: Goal | null
  setActive: (goal: Goal | null) => void
  clips: Clip[]
  setClips: (update: (clips: Clip[]) => Clip[]) => void
}

export const RuntimeContext = createContext<Runtime | null>(null)

export function useRuntime(): Runtime {
  const value = useContext(RuntimeContext)
  if (!value) throw new Error('RuntimeContext missing')
  return value
}

export function deriveRuntime(state: CapsState) {
  const caps = state.status === 'ready' ? state.caps : null
  const local = caps?.mode === 'local_synthetic' || caps?.mode === 'hosted_demo'
  const provider = (name: 'nebius' | 'tavily') => caps?.providers.find(item => item.provider === name)
  return {
    preview: caps?.mode === 'public_synthetic_preview',
    hosted: caps?.mode === 'hosted_demo',
    goalWrites: local && caps.goal_writes,
    evidenceImport: local && caps.evidence_import,
    nebiusPreview: local && (provider('nebius')?.preview_available ?? false),
    tavilyPreview: local && (provider('tavily')?.preview_available ?? false),
  }
}

export const ACTIVE_GOAL_KEY = 'traceback.active-goal'
