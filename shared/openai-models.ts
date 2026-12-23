// Which OpenAI text models the app uses, and what a request to them needs.

export const OPENAI_TEXT_MODEL = 'gpt-6-luna';
/** For the glossary review, where a second opinion should come from a stronger model than the draft. */
export const OPENAI_REVIEW_MODEL = 'gpt-6.1-terra';

/** Shut down by OpenAI on 14 January 2027 (developers.openai.com/api/docs/deprecations). */
const RETIRED = /^gpt-(4o-mini|4o|4\.1-mini|4\.1)(-\d{4}-\d{2}-\d{2})?$/;

/** A saved model name that no longer exists becomes the current default; anything else is kept. */
export function replaceRetiredModel(model: string): string {
  return RETIRED.test(model.trim()) ? OPENAI_TEXT_MODEL : model;
}

/**
 * Sampling settings for a chat request. GPT-5.x and GPT-6 models reason before answering by default (too slow
 * for live use) and reject any `temperature` but 1 unless reasoning is off. The SDK's types don't know
 * `reasoning_effort: 'none'` yet, hence the loosely typed object to spread into the request.
 */
export function openAiTuning(model: string, temperature?: number): Record<string, unknown> {
  return {
    ...(temperature === undefined ? {} : { temperature }),
    ...(/^gpt-(5\.\d|6)/.test(model) ? { reasoning_effort: 'none' } : {}),
  };
}
