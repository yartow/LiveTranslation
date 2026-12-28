import { describe, expect, it } from 'vitest';
import { splitForLimit } from '../../scripts/lib/sarvam';
import { openAiTuning } from '../../shared/openai-models';

describe('splitForLimit', () => {
  it('leaves a short text whole', () => {
    expect(splitForLimit('Grace to you.', 100)).toEqual(['Grace to you.']);
  });

  it('cuts after sentences and lines, never over the limit, losing nothing', () => {
    const text = 'One sentence here. And a second one!\nA third line without a full stop';
    const pieces = splitForLimit(text, 25);
    expect(pieces.every(p => p.length <= 25)).toBe(true);
    expect(pieces.join('')).toBe(text);
    expect(pieces[0]).toBe('One sentence here. ');
  });

  it('cuts at a space, or mid-word, when there is no sentence end', () => {
    expect(splitForLimit('alpha beta gamma', 11)).toEqual(['alpha beta ', 'gamma']);
    expect(splitForLimit('abcdefghij', 4)).toEqual(['abcd', 'efgh', 'ij']);
  });
});

describe('openAiTuning for gpt-6.2-sol', () => {
  it('asks for low reasoning and no temperature: the model rejects "none"', () => {
    expect(openAiTuning('gpt-6.2-sol', 0.2)).toEqual({ reasoning_effort: 'low' });
  });
});
