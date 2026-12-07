import { describe, expect, it, vi } from 'vitest';

import { buildCommentThreadKey } from '../domain/commentThread';
import { createEmptyReviewSnapshot, type SnapshotComment } from '../domain/reviewSnapshot';

import { createCommentThreadStore } from './commentThreadStore';

import { present } from '@/testing/present';

function makeComment(
  partial: Partial<SnapshotComment> & { commentId: string; annotationId: string; createdAt: number },
): SnapshotComment {
  return {
    annotationType: 'text',
    content: '',
    ...partial,
  };
}

describe('createCommentThreadStore', () => {
  it('starts empty', () => {
    const store = createCommentThreadStore();
    const idx = store.getIndex();
    expect(idx.size).toBe(0);
    expect(idx.totalEntries).toBe(0);
    expect(store.getAllThreads()).toEqual([]);
  });

  it('mergeFromSnapshot rebuilds index, notifies once, then is idempotent', () => {
    const store = createCommentThreadStore();
    const listener = vi.fn();
    store.subscribe(listener);

    const snapshot = createEmptyReviewSnapshot({ source: 'task_records' });
    snapshot.comments.push(
      makeComment({ commentId: 'c-1', annotationId: 'a-1', createdAt: 1 }),
      makeComment({ commentId: 'c-2', annotationId: 'a-1', createdAt: 2 }),
      makeComment({ commentId: 'c-3', annotationId: 'a-2', annotationType: 'cloud', createdAt: 1 }),
    );

    expect(store.mergeFromSnapshot(snapshot).changed).toBe(true);
    expect(listener).toHaveBeenCalledTimes(1);

    expect(store.getIndex().size).toBe(2);
    expect(store.getIndex().totalEntries).toBe(3);
    expect(store.getThread(buildCommentThreadKey('text', 'a-1'))?.entries.map((e) => e.commentId)).toEqual([
      'c-1',
      'c-2',
    ]);

    // Same snapshot again → no change, no notify
    expect(store.mergeFromSnapshot(snapshot).changed).toBe(false);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('upsertComment inserts when commentId missing and notifies', () => {
    const store = createCommentThreadStore();
    const listener = vi.fn();
    store.subscribe(listener);

    expect(
      store.upsertComment(makeComment({ commentId: 'c-1', annotationId: 'a-1', createdAt: 1 })).changed,
    ).toBe(true);
    expect(listener).toHaveBeenCalledTimes(1);

    expect(store.getIndex().totalEntries).toBe(1);
    expect(present(store.getThread(buildCommentThreadKey('text', 'a-1'))?.entries[0], 'thread entry').commentId).toBe('c-1');
  });

  it('upsertComment replaces existing entry by commentId, notifies only when changed', () => {
    const store = createCommentThreadStore();
    store.upsertComment(makeComment({ commentId: 'c-1', annotationId: 'a-1', createdAt: 1, content: 'v1' }));

    const listener = vi.fn();
    store.subscribe(listener);

    expect(
      store.upsertComment(makeComment({ commentId: 'c-1', annotationId: 'a-1', createdAt: 1, content: 'v1' })).changed,
    ).toBe(false);
    expect(listener).not.toHaveBeenCalled();

    expect(
      store.upsertComment(makeComment({ commentId: 'c-1', annotationId: 'a-1', createdAt: 5, content: 'v2' })).changed,
    ).toBe(true);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(present(store.getThread(buildCommentThreadKey('text', 'a-1'))?.entries[0], 'thread entry').createdAt).toBe(5);
  });

  it('upsertComment 只改内容（编号、创建时间、顺序都不变）也算变化，读回的是新内容', () => {
    const store = createCommentThreadStore();
    store.upsertComment(makeComment({ commentId: 'c-1', annotationId: 'a-1', createdAt: 1, content: '原文' }));

    const listener = vi.fn();
    store.subscribe(listener);

    expect(
      store.upsertComment(makeComment({ commentId: 'c-1', annotationId: 'a-1', createdAt: 1, content: '已改' })).changed,
    ).toBe(true);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(present(store.getThread(buildCommentThreadKey('text', 'a-1'))?.entries[0], 'thread entry').content).toBe('已改');
  });

  it('setThreadComments 同一批评论只改内容也算变化（后端同步回来的编辑）', () => {
    const store = createCommentThreadStore();
    const key = buildCommentThreadKey('text', 'a-1');
    store.setThreadComments(key, [makeComment({ commentId: 'c-1', annotationId: 'a-1', createdAt: 1, content: '原文' })]);

    const listener = vi.fn();
    store.subscribe(listener);

    expect(
      store.setThreadComments(key, [makeComment({ commentId: 'c-1', annotationId: 'a-1', createdAt: 1, content: '已改' })]).changed,
    ).toBe(true);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(present(store.getThread(key)?.entries[0], 'thread entry').content).toBe('已改');
  });

  it('upsertComment keeps the same commentId isolated by formId and taskId', () => {
    const store = createCommentThreadStore();
    store.upsertComment(makeComment({
      commentId: 'c-1',
      annotationId: 'a-1',
      createdAt: 1,
      formId: 'FORM-1',
      taskId: 'task-1',
      content: 'task-1',
    }));
    store.upsertComment(makeComment({
      commentId: 'c-1',
      annotationId: 'a-1',
      createdAt: 2,
      formId: 'FORM-1',
      taskId: 'task-2',
      content: 'task-2',
    }));

    expect(store.getIndex().totalEntries).toBe(2);
    expect(present(store.getThread(buildCommentThreadKey('text', 'a-1', 'FORM-1', 'task-1'))?.entries[0], 'thread entry').content).toBe('task-1');
    expect(present(store.getThread(buildCommentThreadKey('text', 'a-1', 'FORM-1', 'task-2'))?.entries[0], 'thread entry').content).toBe('task-2');
  });

  it('deleteComment removes entry and clears empty thread', () => {
    const store = createCommentThreadStore();
    store.upsertComment(makeComment({ commentId: 'c-1', annotationId: 'a-1', createdAt: 1 }));
    store.upsertComment(makeComment({ commentId: 'c-2', annotationId: 'a-1', createdAt: 2 }));

    const listener = vi.fn();
    store.subscribe(listener);

    expect(store.deleteComment(buildCommentThreadKey('text', 'a-1'), 'c-1').changed).toBe(true);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(store.getThread(buildCommentThreadKey('text', 'a-1'))?.entries.map((e) => e.commentId)).toEqual([
      'c-2',
    ]);

    expect(store.deleteComment(buildCommentThreadKey('text', 'a-1'), 'c-2').changed).toBe(true);
    expect(store.getThread(buildCommentThreadKey('text', 'a-1'))).toBeUndefined();
    expect(store.getIndex().totalEntries).toBe(0);
  });

  it('deleteComment on missing entry does nothing', () => {
    const store = createCommentThreadStore();
    const listener = vi.fn();
    store.subscribe(listener);
    expect(store.deleteComment(buildCommentThreadKey('text', 'a-x'), 'missing').changed).toBe(false);
    expect(listener).not.toHaveBeenCalled();
  });

  it('clear() empties the store and notifies once', () => {
    const store = createCommentThreadStore();
    store.upsertComment(makeComment({ commentId: 'c-1', annotationId: 'a-1', createdAt: 1 }));

    const listener = vi.fn();
    store.subscribe(listener);

    expect(store.clear().changed).toBe(true);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(store.getIndex().totalEntries).toBe(0);

    expect(store.clear().changed).toBe(false);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('setThreadComments replaces only the targeted thread', () => {
    const store = createCommentThreadStore();
    store.upsertComment(makeComment({ commentId: 'c-1', annotationId: 'a-1', createdAt: 1, content: 'old-1' }));
    store.upsertComment(makeComment({ commentId: 'c-2', annotationId: 'a-1', createdAt: 2, content: 'old-2' }));
    store.upsertComment(
      makeComment({ commentId: 'c-3', annotationId: 'a-2', annotationType: 'cloud', createdAt: 1 }),
    );

    const listener = vi.fn();
    store.subscribe(listener);

    const targetKey = buildCommentThreadKey('text', 'a-1');
    const replacement = [
      makeComment({ commentId: 'c-9', annotationId: 'a-1', createdAt: 10, content: 'new-9' }),
    ];
    expect(store.setThreadComments(targetKey, replacement).changed).toBe(true);
    expect(listener).toHaveBeenCalledTimes(1);

    expect(store.getThread(targetKey)?.entries.map((e) => e.commentId)).toEqual(['c-9']);
    // Other threads must be untouched.
    expect(
      store.getThread(buildCommentThreadKey('cloud', 'a-2'))?.entries.map((e) => e.commentId),
    ).toEqual(['c-3']);
  });

  it('setThreadComments with the same content is a no-op', () => {
    const store = createCommentThreadStore();
    const c = makeComment({ commentId: 'c-1', annotationId: 'a-1', createdAt: 1, content: 'same' });
    store.upsertComment(c);

    const listener = vi.fn();
    store.subscribe(listener);

    expect(store.setThreadComments(buildCommentThreadKey('text', 'a-1'), [c]).changed).toBe(false);
    expect(listener).not.toHaveBeenCalled();
  });

  it('setThreadComments with empty array clears the thread', () => {
    const store = createCommentThreadStore();
    store.upsertComment(makeComment({ commentId: 'c-1', annotationId: 'a-1', createdAt: 1 }));
    store.upsertComment(
      makeComment({ commentId: 'c-2', annotationId: 'a-2', annotationType: 'cloud', createdAt: 2 }),
    );

    expect(store.setThreadComments(buildCommentThreadKey('text', 'a-1'), []).changed).toBe(true);
    expect(store.getThread(buildCommentThreadKey('text', 'a-1'))).toBeUndefined();
    // Cloud thread is untouched.
    expect(store.getThread(buildCommentThreadKey('cloud', 'a-2'))?.entries).toHaveLength(1);
  });

  it('subscribe returns unsubscribe handle', () => {
    const store = createCommentThreadStore();
    const listener = vi.fn();
    const stop = store.subscribe(listener);
    store.upsertComment(makeComment({ commentId: 'c-1', annotationId: 'a-1', createdAt: 1 }));
    expect(listener).toHaveBeenCalledTimes(1);
    stop();
    store.upsertComment(makeComment({ commentId: 'c-2', annotationId: 'a-1', createdAt: 2 }));
    expect(listener).toHaveBeenCalledTimes(1);
  });
});
