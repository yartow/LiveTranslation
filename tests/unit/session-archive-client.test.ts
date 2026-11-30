// The page's side of the "Save recording" switch around the awkward moments: before the server has answered,
// during a reconnect, and after Stop. Private members are reached directly: no microphone or server here.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { ChunkBasedTranscription, type ChunkTranscriptionEvents } from '../../client/src/lib/chunk-based-transcription';

const events = (): ChunkTranscriptionEvents => ({
  onReady: () => {}, onRawTranscript: () => {}, onTranslation: () => {}, onError: () => {}, onClose: () => {},
});

function recorder() {
  const sent: any[] = [];
  const backend = new ChunkBasedTranscription(events()) as any;
  backend.ws = { readyState: 1, send: (d: unknown) => sent.push(typeof d === 'string' ? JSON.parse(d) : d), close: () => {} };
  backend.isRecording = true;
  backend.assembler.push(new Float32Array(16_000));
  backend.gate.keepChunk = () => true;
  return { backend, sent, types: () => sent.filter(m => m.type).map(m => m.type) };
}

describe('chunk transcription: saving the recording', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('describes a chunk once saving was asked for, even before the server confirms', () => {
    vi.stubGlobal('WebSocket', { OPEN: 1 });
    const { backend, types } = recorder();
    backend.setArchive(true);
    backend.commitChunk('vad');
    expect(types()).toEqual(['archive', 'chunk_meta']);
  });

  it('describes nothing while saving is off', () => {
    vi.stubGlobal('WebSocket', { OPEN: 1 });
    const { backend, types } = recorder();
    backend.commitChunk('vad');
    expect(types()).toEqual([]);
  });

  it('closes a reconnect that is still waiting when the recording stops', async () => {
    vi.stubGlobal('WebSocket', { OPEN: 1 });
    const backend = new ChunkBasedTranscription(events()) as any;
    const close = vi.fn();
    backend.reconnectingWs = { close };
    await backend.stop();
    expect(close).toHaveBeenCalled();
  });

  it('starts no page-load monitor for an answer that arrives during Stop', () => {
    const backend = new ChunkBasedTranscription(events()) as any;
    backend.intentionalClose = true;
    backend.applyArchiveState({ archive: true });
    expect(backend.perf).toBeNull();
  });
});
