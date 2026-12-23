import { describe, it, expect } from 'vitest';
import { openAiTuning, replaceRetiredModel } from '../../shared/openai-models';

describe('replaceRetiredModel', () => {
  it('replaces the models OpenAI shuts down, dated snapshots included', () => {
    for (const m of ['gpt-4o-mini', 'gpt-4o', 'gpt-4.1', 'gpt-4.1-mini', 'gpt-4o-mini-2024-07-18']) {
      expect(replaceRetiredModel(m)).toBe('gpt-6-luna');
    }
  });
  it('keeps any other model', () => {
    for (const m of ['gpt-6.1-terra', 'gpt-4o-transcribe', 'my-model']) expect(replaceRetiredModel(m)).toBe(m);
  });
});

describe('openAiTuning', () => {
  it('turns reasoning off for models that would otherwise reason and reject the temperature', () => {
    expect(openAiTuning('gpt-6-luna', 0.2)).toEqual({ temperature: 0.2, reasoning_effort: 'none' });
    expect(openAiTuning('gpt-5.4-mini')).toEqual({ reasoning_effort: 'none' });
  });
  it('sends only the temperature to older models', () => {
    expect(openAiTuning('gpt-3.5-turbo', 0.2)).toEqual({ temperature: 0.2 });
  });
});
