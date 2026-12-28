// Which OpenAI text models the app uses, and what a request to them needs.

export const OPENAI_TEXT_MODEL = 'gpt-6-luna';
/** For the glossary review, where a second opinion should come from a stronger model than the draft. */
export const OPENAI_REVIEW_MODEL = 'gpt-6.1-terra';

/**
 * Shut down by OpenAI, or about to be (developers.openai.com/api/docs/deprecations): 4.1-nano, 3.5-turbo and 4
 * on 23 October 2026, the gpt-5 family on 11 December 2026, 4o and 4.1 on 14 January 2027.
 */
const RETIRED = /^gpt-(3\.5-turbo|4|4-turbo|4o-mini|4o|4\.1-nano|4\.1-mini|4\.1|5-nano|5-mini|5)(-\d{4}(-\d{2}-\d{2})?)?$/;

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
  // These can't turn reasoning off, so they take neither setting.
  if (/^gpt-(6\.1-sol|6-astra)/.test(model)) return {};
  // This one can't either, but takes 'low', which keeps a short translation about as fast.
  if (/^gpt-6\.2-sol/.test(model)) return { reasoning_effort: 'low' };
  return {
    ...(temperature === undefined ? {} : { temperature }),
    ...(/^gpt-(5\.\d|6)/.test(model) ? { reasoning_effort: 'none' } : {}),
  };
}
