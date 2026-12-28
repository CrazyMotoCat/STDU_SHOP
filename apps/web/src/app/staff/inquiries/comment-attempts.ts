type CommentAttempt = Readonly<{
  scope: string;
  body: string;
  key: string;
  preparedAt: number;
}>;

// Frozen R1-010 durable receipt retention is 30 days. Stop one day early
// to avoid client/server clock skew at the expiry boundary.
export const COMMENT_RETRY_MAX_AGE_MS = 29 * 24 * 60 * 60 * 1000;
type ReplacementReason = 'changed' | 'expired';

// Keep sensitive comment text and pending command identity only in this
// component's memory. Never persist comments to session/local storage.
export class InquiryCommentAttempts {
  private pending: CommentAttempt | null = null;
  private active: CommentAttempt | null = null;

  begin(
    scope: string,
    body: string,
    createKey: () => string,
    confirmReplacement: (reason: ReplacementReason) => boolean,
    now = Date.now(),
  ): CommentAttempt | null {
    if (this.active || !scope || !body) return null;
    const previous = this.pending?.scope === scope ? this.pending : null;
    const age = previous ? now - previous.preparedAt : 0;
    const expired =
      previous !== null &&
      (age < 0 || age >= COMMENT_RETRY_MAX_AGE_MS || !Number.isFinite(age));
    if (expired && !confirmReplacement('expired')) return null;
    if (
      previous &&
      !expired &&
      previous.body !== body &&
      !confirmReplacement('changed')
    )
      return null;
    const attempt =
      previous?.body === body && !expired
        ? previous
        : { scope, body, key: createKey(), preparedAt: now };
    this.pending = attempt;
    this.active = attempt;
    return attempt;
  }

  owns(attempt: CommentAttempt): boolean {
    return this.active === attempt;
  }

  finish(attempt: CommentAttempt, committed: boolean): void {
    if (!this.owns(attempt)) return;
    if (committed) this.pending = null;
    this.active = null;
  }

  clear(): void {
    this.pending = null;
    this.active = null;
  }
}
