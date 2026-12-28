import { describe, expect, it, vi } from 'vitest';
import {
  InquiryCommentAttempts,
  COMMENT_RETRY_MAX_AGE_MS,
} from './comment-attempts';

describe('staff inquiry comment attempts (B01 analogue)', () => {
  const scope = 'session:actor:inquiry';
  it('synchronously rejects double submit and only generates one key', () => {
    const attempts = new InquiryCommentAttempts();
    const key = vi.fn(() => 'key-one');
    const confirm = vi.fn(() => true);
    const first = attempts.begin(scope, 'private comment', key, confirm)!;
    expect(attempts.begin(scope, first.body, key, confirm)).toBeNull();
    expect(key).toHaveBeenCalledTimes(1);
    expect(confirm).not.toHaveBeenCalled();
    attempts.finish(first, true);
    expect(attempts.begin(scope, first.body, key, confirm)).not.toBe(first);
    expect(key).toHaveBeenCalledTimes(2);
  });

  it('retains the exact body/key after 503 or lost response until confirmed', () => {
    const attempts = new InquiryCommentAttempts();
    const key = vi
      .fn()
      .mockReturnValueOnce('key-one')
      .mockReturnValue('key-two');
    const confirm = vi.fn(() => true);
    const first = attempts.begin(scope, 'original comment', key, confirm)!;
    attempts.finish(first, false);
    const retry = attempts.begin(scope, 'original comment', key, confirm)!;
    expect(retry).toBe(first);
    expect(retry).toEqual({
      scope,
      body: 'original comment',
      key: 'key-one',
      preparedAt: first.preparedAt,
    });
    expect(key).toHaveBeenCalledTimes(1);
    expect(confirm).not.toHaveBeenCalled();
    attempts.finish(retry, true);
    expect(attempts.begin(scope, 'original comment', key, confirm)?.key).toBe(
      'key-two',
    );
  });

  it('requires explicit choice before replacing an uncertain changed body', () => {
    const attempts = new InquiryCommentAttempts();
    const key = vi
      .fn()
      .mockReturnValueOnce('key-one')
      .mockReturnValue('key-two');
    const confirm = vi
      .fn()
      .mockReturnValueOnce(false)
      .mockReturnValueOnce(true);
    const first = attempts.begin(scope, 'original', key, confirm)!;
    attempts.finish(first, false);
    expect(attempts.begin(scope, 'edited', key, confirm)).toBeNull();
    expect(key).toHaveBeenCalledTimes(1);
    const retry = attempts.begin(scope, 'original', key, confirm)!;
    expect(retry.key).toBe('key-one');
    attempts.finish(retry, false);
    const next = attempts.begin(scope, 'edited', key, confirm)!;
    expect(next).toMatchObject({ body: 'edited', key: 'key-two' });
    expect(confirm).toHaveBeenCalledTimes(2);
  });

  it('fails closed at the conservative expiry boundary and only creates a new key on explicit confirmation', () => {
    const attempts = new InquiryCommentAttempts();
    const key = vi
      .fn()
      .mockReturnValueOnce('key-old')
      .mockReturnValue('key-new');
    const confirm = vi
      .fn()
      .mockReturnValueOnce(false)
      .mockReturnValueOnce(true);
    const started = Date.UTC(2026, 11, 28);
    const first = attempts.begin(scope, 'same', key, confirm, started)!;
    attempts.finish(first, false);
    const before = attempts.begin(
      scope,
      'same',
      key,
      confirm,
      started + COMMENT_RETRY_MAX_AGE_MS - 1,
    )!;
    expect(before).toBe(first);
    expect(before.preparedAt).toBe(started);
    attempts.finish(before, false);
    const at = started + COMMENT_RETRY_MAX_AGE_MS;
    expect(attempts.begin(scope, 'same', key, confirm, at)).toBeNull();
    expect(key).toHaveBeenCalledTimes(1);
    expect(confirm).toHaveBeenCalledWith('expired');
    expect(attempts.begin(scope, 'same', key, confirm, at)).toMatchObject({
      key: 'key-new',
      preparedAt: at,
    });
    expect(confirm).toHaveBeenCalledTimes(2);
  });

  it('does not silently retry a pending key if the clock goes backward', () => {
    const attempts = new InquiryCommentAttempts();
    const key = vi.fn(() => 'key-old');
    const confirm = vi.fn(() => false);
    const first = attempts.begin(scope, 'same', key, confirm, 1000)!;
    attempts.finish(first, false);
    expect(attempts.begin(scope, 'same', key, confirm, 999)).toBeNull();
    expect(confirm).toHaveBeenCalledWith('expired');
    expect(key).toHaveBeenCalledTimes(1);
  });

  it('does not reuse keys across actors, inquiry targets or cleared sessions', () => {
    const attempts = new InquiryCommentAttempts();
    const key = vi
      .fn()
      .mockReturnValueOnce('actor-a')
      .mockReturnValueOnce('actor-b')
      .mockReturnValueOnce('other-target')
      .mockReturnValueOnce('new-session');
    const confirm = vi.fn(() => true);
    const first = attempts.begin(scope, 'same', key, confirm)!;
    attempts.finish(first, false);
    const actor = attempts.begin(
      'session:other:inquiry',
      'same',
      key,
      confirm,
    )!;
    expect(actor.key).toBe('actor-b');
    attempts.finish(actor, false);
    const target = attempts.begin(
      'session:other:other-inquiry',
      'same',
      key,
      confirm,
    )!;
    expect(target.key).toBe('other-target');
    attempts.clear();
    const next = attempts.begin(scope, 'same', key, confirm)!;
    expect(next.key).toBe('new-session');
    attempts.finish(target, true); // stale completion cannot release new attempt
    expect(attempts.owns(next)).toBe(true);
    expect(confirm).not.toHaveBeenCalled();
  });
});
