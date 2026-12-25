import { describe, it, expect } from 'vitest';
import { getFileGlossaryContext } from '../../server/lib/sermon-prompt';
import type { GlossaryBundle } from '../../server/lib/glossary-store';

const bundle = { version: 'lsb-test', disambiguationTemplate: 'Bijbel: {DOELVERTALING}', fixedBlock: '' } as GlossaryBundle;
const block = (bibleVersion: string) => getFileGlossaryContext({ bundle, bibleVersion, deityCapitals: false }).disambiguationBlock;

describe('divine name per Bible version', () => {
  it('asks for "Yahweh" with the LSB only', () => {
    expect(block('LSB')).toContain('"Yahweh"');
    expect(block('ESV')).not.toContain('Yahweh');
  });
});
