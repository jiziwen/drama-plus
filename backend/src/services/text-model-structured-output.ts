import { z } from 'zod'
import type { LanguageModelV3CallOptions } from '@ai-sdk/provider'

type ResponseSchema = Extract<NonNullable<LanguageModelV3CallOptions['responseFormat']>, { type: 'json' }>['schema']

export function normalizeTextModelJson(text: string): string {
  return text.trim().replace(/^\x60{3}(?:json)?\s*|\s*\x60{3}$/giu, '')
}

/** Use the same typed response contract across native and compatible providers. */
export function textModelJsonOptions(schema: z.ZodType, name: string): Pick<LanguageModelV3CallOptions, 'responseFormat' | 'providerOptions'> {
  return {
    responseFormat: {
      type: 'json',
      name,
      schema: z.toJSONSchema(schema, { target: 'draft-7', io: 'input' }) as ResponseSchema,
    },
    providerOptions: { openai: { strictJsonSchema: false } },
  }
}
