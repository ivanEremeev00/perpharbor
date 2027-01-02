// Public feed cursors are per browser tab. Session storage survives navigation
// and reload, while the in-memory copy also works when storage is unavailable.
export class FeedCheckpoints {
  private values = new Map<string, number>();

  constructor(private readonly storage?: Storage) {}

  read(key: string): number {
    const cached = this.values.get(key);
    if (cached !== undefined) return cached;
    try {
      const value = Number(this.storage?.getItem('perpharbor.feed.cursor.' + key));
      if (Number.isSafeInteger(value) && value > 0) {
        this.values.set(key, value);
        return value;
      }
    } catch { /* Continue with the in-memory cursor. */ }
    return 0;
  }

  advance(key: string, value: number) {
    if (!Number.isSafeInteger(value) || value <= this.read(key)) return;
    this.values.set(key, value);
    try { this.storage?.setItem('perpharbor.feed.cursor.' + key, String(value)); }
    catch { /* Keep this document's cursor on storage failure. */ }
  }
}

export function browserFeedCheckpoints() {
  try { return new FeedCheckpoints(window.sessionStorage); }
  catch { return new FeedCheckpoints(); }
}
