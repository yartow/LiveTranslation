import { describe, it, expect } from 'vitest';
import { liveMessages, type PublishCursor } from '../../client/src/hooks/useListenerBroadcast';
import { initState, segmentReducer, type SegmentStoreState } from '../../client/src/lib/sermon/segment-store';
import { ListenerRoom } from '../../server/lib/listener-room';

const typed = (sessionId: string, text: string): SegmentStoreState => {
  const state = segmentReducer(initState(sessionId), { type: 'APPEND_SEGMENT', id: 'a', sourceText: 'Hallo', startTime: 0, endTime: 0, now: 1 });
  return segmentReducer(state, { type: 'SET_TARGET_MANUAL', id: 'a', translatedText: text, now: 2 });
};

/** The operator page's messages fed into a real room with one phone on it. */
function setup() {
  const room = new ListenerRoom({ translate: async (r) => r.texts, log: () => {} });
  const seen: Array<{ type: string; lines?: Array<{ text: string }> }> = [];
  room.addListener('phone', (m) => seen.push(m as never));
  const send = (messages: object[]) => messages.forEach((m) => room.onBroadcasterMessage(m, { operator: true }));
  const onPhone = () => {
    let lines: string[] = [];
    for (const m of seen) {
      if (m.type === 'snapshot') lines = (m.lines ?? []).map((l) => l.text);
      else if (m.type === 'update') lines = [...lines, ...(m.lines ?? []).map((l) => l.text)];
      else if (m.type === 'clear') lines = [];
    }
    return lines;
  };
  return { send, onPhone, seen };
}

const freshPage = (): PublishCursor => ({ sessionId: 'new-page', needsSync: false, published: new Map() });

describe('phones after the operator reloads and restores', () => {
  it('get the restored rows at once, without waiting for another change', () => {
    const { send, onPhone } = setup();
    send(liveMessages(typed('service', 'Hello'), freshPage(), true, true));
    expect(onPhone()).toEqual(['Hello']);
  });

  it('get them when sending is switched back on, if it was paused during the restore', () => {
    const { send, onPhone } = setup();
    const cursor = freshPage();
    const restored = typed('service', 'Hello');
    send(liveMessages(restored, cursor, false, true));
    send(liveMessages(restored, cursor, true, true));
    expect(onPhone()).toEqual(['Hello']);
  });

  it('are emptied by Clear all', () => {
    const { send, onPhone, seen } = setup();
    const cursor = freshPage();
    send(liveMessages(typed('service', 'Hello'), cursor, true, true));
    send(liveMessages(initState('next'), cursor, true, true));
    expect(seen.some((m) => m.type === 'clear')).toBe(true);
    expect(onPhone()).toEqual([]);
  });
});
