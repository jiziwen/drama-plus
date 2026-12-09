export type ScriptVideoPromptMode = 'reference-guide' | 'inline'

export const DEFAULT_VIDEO_PROMPT_MODE: ScriptVideoPromptMode = 'reference-guide'
export const NEW_PROJECT_VIDEO_PROMPT_MODE: ScriptVideoPromptMode = 'inline'

export function isVideoPromptMode(value: unknown): value is ScriptVideoPromptMode {
  return value === 'reference-guide' || value === 'inline'
}
