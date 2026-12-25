import { describe, it, expect } from 'vitest';
import { stripAsrArtifacts } from '../../server/lib/asr-artifacts';

describe('"Succes allemaal" hallucination', () => {
  it('is removed after real speech and on its own', () => {
    expect(stripAsrArtifacts("In Jezus' naam. Amen. Succes allemaal.", 'nl')).toBe("In Jezus' naam. Amen.");
    expect(stripAsrArtifacts('Succes allemaal.', 'nl')).toBe('');
  });
  it('stays when it is part of a longer sentence', () => {
    const text = 'Ik wens jullie veel succes allemaal met de examens.';
    expect(stripAsrArtifacts(text, 'nl')).toBe(text);
  });
});
