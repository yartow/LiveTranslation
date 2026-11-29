import { describe, it, expect } from 'vitest';
import { initState, segmentReducer, selectRange, type SegmentStoreState } from '../../client/src/lib/sermon/segment-store.js';
import { editLogEntries } from '../../client/src/lib/sermon/edit-log.js';
import { computeBatch, computeRemovals, type PublishedEntry } from '../../client/src/hooks/useListenerBroadcast.js';
import { ListenerRoom } from '../../server/lib/listener-room.js';

function seed(count: number): SegmentStoreState {
  let state = initState('t');
  for (let i = 0; i < count; i++) {
    state = segmentReducer(state, { type: 'APPEND_SEGMENT', sourceText: `Zin ${i}.`, startTime: i, endTime: i + 1, now: 1 });
    state = segmentReducer(state, { type: 'SET_TARGET_MANUAL', id: state.ids[i], translatedText: `Line ${i}.`, now: 1 });
  }
  return state;
}

describe('deleting rows', () => {
  it('removes the rows, renumbers the rest and undoes back to the same order', () => {
    const before = seed(5);
    const [a, b, c, d, e] = before.ids;
    const after = segmentReducer(before, { type: 'DELETE_SEGMENTS', ids: [d, b] });
    expect(after.ids).toEqual([a, c, e]);
    expect(after.ids.map(id => after.byId[id].index)).toEqual([0, 1, 2]);
    expect(after.byId[a]).toBe(before.byId[a]);

    const undone = segmentReducer(after, { type: 'UNDO_DELETE' });
    expect(undone.ids).toEqual(before.ids);
    expect(undone.ids.map(id => undone.byId[id].index)).toEqual([0, 1, 2, 3, 4]);
    expect(undone.lastDeleted).toBeUndefined();
  });

  it('ignores unknown ids and never reuses a deleted id', () => {
    const before = seed(2);
    expect(segmentReducer(before, { type: 'DELETE_SEGMENTS', ids: ['nope'] })).toBe(before);
    let after = segmentReducer(before, { type: 'DELETE_SEGMENTS', ids: [before.ids[1]] });
    after = segmentReducer(after, { type: 'APPEND_SEGMENT', sourceText: 'Nieuw.', startTime: 2, endTime: 3, now: 2 });
    expect(after.ids[1]).not.toBe(before.ids[1]);
  });

  it('brings a live row back as PENDING', () => {
    let state = segmentReducer(initState('t'), { type: 'APPEND_SEGMENT', sourceText: 'Half', startTime: 0, endTime: 1, status: 'PROVISIONAL', now: 1 });
    state = segmentReducer(state, { type: 'DELETE_SEGMENTS', ids: [...state.ids] });
    state = segmentReducer(state, { type: 'UNDO_DELETE' });
    expect(state.byId[state.ids[0]].status).toBe('PENDING');
  });

  it('selects a range in either direction', () => {
    const state = seed(4);
    const [a, b, c] = state.ids;
    expect(selectRange(state, c, a)).toEqual([a, b, c]);
    expect(selectRange(state, 'gone', b)).toEqual([b]);
  });

  it('logs both texts of every deleted and restored row', () => {
    const before = seed(2);
    const action = { type: 'DELETE_SEGMENTS' as const, ids: [before.ids[0]] };
    expect(editLogEntries(action, before, 5).map(e => [e.field, e.prev, e.next])).toEqual([['source', 'Zin 0.', ''], ['target', 'Line 0.', '']]);
    const after = segmentReducer(before, action);
    expect(editLogEntries({ type: 'UNDO_DELETE' }, after, 6).map(e => e.next)).toEqual(['Zin 0.', 'Line 0.']);
  });

  it('takes a deleted line off the phones, and publishes it again after undo', () => {
    const published = new Map<string, PublishedEntry>();
    const room = new ListenerRoom({ translate: async req => req.texts });
    const phone: any[] = [];
    room.addListener('p', m => phone.push(m));
    const send = (m: unknown) => room.onBroadcasterMessage(m, { operator: true });

    let state = seed(3);
    send({ type: 'sync', lines: computeBatch(state, published, true) });

    const gone = state.ids[1];
    state = segmentReducer(state, { type: 'DELETE_SEGMENTS', ids: [gone] });
    expect(computeRemovals(state, published)).toEqual([gone]);
    send({ type: 'remove', ids: [gone] });
    expect(phone.at(-1)).toMatchObject({ type: 'snapshot', lang: 'en' });
    expect(phone.at(-1).lines.map((l: any) => l.text)).toEqual(['Line 0.', 'Line 2.']);
    expect(computeRemovals(state, published)).toEqual([]);

    state = segmentReducer(state, { type: 'UNDO_DELETE' });
    expect(computeBatch(state, published, false).map(l => l.id)).toContain(gone);
  });
});
