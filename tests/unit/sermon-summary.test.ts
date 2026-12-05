import { describe, it, expect } from 'vitest';
import { summaryBoundaries } from '../../client/src/lib/sermon/summary-client.js';
import { cleanSummaryReply, summaryErrorMessage, summaryPrompt, SummaryError } from '../../server/lib/sermon-summary.js';

describe('summaryBoundaries', () => {
  it('reads the three lines at the foot of a summary', () => {
    const md = '# T\n\n- Start: not this one\n\n---\nSermon boundaries\n- Start: "Dear friends."\n- **End:** "Amen."\n- Confidence: high, clear\n';
    expect(summaryBoundaries(md)).toEqual({ start: '"Dear friends."', end: '"Amen."', confidence: 'high, clear' });
  });
  it('gives empty strings when the section is missing', () => {
    expect(summaryBoundaries('# T\ntext')).toEqual({ start: '', end: '', confidence: '' });
  });
});

describe('summary replies and errors', () => {
  it('keeps a plain reply and refuses anything without a title', () => {
    expect(cleanSummaryReply('  # T\nbody  ')).toBe('# T\nbody\n');
    expect(() => cleanSummaryReply('')).toThrow(SummaryError);
  });
  it('never shows provider details', () => {
    expect(summaryErrorMessage(new Error('Anthropic API error 500: secret host'))).toBe('The summary failed. See the server log.');
    expect(summaryErrorMessage(Object.assign(new Error('nope'), { status: 401 }), 'claude')).toBe('Anthropic: API key missing or invalid');
    expect(summaryErrorMessage(Object.assign(new Error('429'), { status: 429, code: 'insufficient_quota' }), 'openai')).toContain('out of credit');
    expect(summaryErrorMessage(new SummaryError('Read only part'))).toBe('Read only part');
  });
});

describe('summaryPrompt', () => {
  it('sets the length and sections per size', () => {
    expect(summaryPrompt('small')).toContain('80-120 words');
    expect(summaryPrompt('small')).not.toContain('## Quotes');
    expect(summaryPrompt('medium')).toContain('300-500 words');
    expect(summaryPrompt('medium')).not.toContain('## Questions for reflection');
    expect(summaryPrompt('large')).toContain('900-1400 words');
    expect(summaryPrompt('large')).toContain('## Questions for reflection');
  });
});
