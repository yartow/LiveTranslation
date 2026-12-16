import { describe, it, expect } from 'vitest';
import { extractTranslation } from '../../server/lib/sermon-translate';

describe('extractTranslation', () => {
  it('turns a line break the model escaped twice into a real one', () => {
    expect(extractTranslation('{"translation":"one,\\\\ntwo"}')).toBe('one,\ntwo');
  });
  it('keeps a normal line break', () => {
    expect(extractTranslation('{"translation":"one\\ntwo"}')).toBe('one\ntwo');
  });
});
