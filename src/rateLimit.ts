// Tiny fixed-window in-memory rate limiter (per key, e.g. client IP).

export class RateLimiter {
	private hits = new Map<string, { count: number; resetAt: number }>();

	constructor(private limit: number, private windowMs: number) {}

	/** true when the request is allowed */
	take(key: string, now = Date.now()): boolean {
		const h = this.hits.get(key);
		if (!h || h.resetAt <= now) {
			this.hits.set(key, { count: 1, resetAt: now + this.windowMs });
			if (this.hits.size > 10_000) this.prune(now);
			return true;
		}
		h.count++;
		return h.count <= this.limit;
	}

	retryAfterSeconds(key: string, now = Date.now()): number {
		const h = this.hits.get(key);
		return h ? Math.max(1, Math.ceil((h.resetAt - now) / 1000)) : 1;
	}

	private prune(now: number): void {
		for (const [k, v] of this.hits) if (v.resetAt <= now) this.hits.delete(k);
	}
}
