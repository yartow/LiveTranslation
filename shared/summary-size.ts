// The three summary sizes, shared by the server (prompt, file name) and the Summary dialog.

export const SUMMARY_SIZES = ['small', 'medium', 'large'] as const;
export type SummarySize = (typeof SUMMARY_SIZES)[number];
export const DEFAULT_SUMMARY_SIZE: SummarySize = 'medium';

export function isSummarySize(value: unknown): value is SummarySize {
  return SUMMARY_SIZES.includes(value as SummarySize);
}
