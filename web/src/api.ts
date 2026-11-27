// Browser API client. Tokens live in sessionStorage (closing the tab logs out); the access token
// is refreshed (rotating refresh token) once when the server answers 401.

import type { CardNode, OrgBoardFileSchema } from "@mc-types";

export interface User {
	id: string;
	email: string;
	name: string;
	isAdmin: boolean;
}

export interface Workspace {
	id: string;
	name: string;
	role: "owner" | "editor" | "viewer";
}

export interface Snapshot {
	version: number;
	files: { path: string; size: number; mtime: number }[];
	cards: CardNode[];
	duplicates: CardNode[];
	unassigned: { filePath: string; titleLine: number; title: string }[];
	boards: { path: string; ok: boolean; board?: OrgBoardFileSchema; error?: string }[];
	fileDates: { path: string; date: string | null }[];
}

interface Tokens {
	accessToken: string;
	refreshToken: string;
}

const KEY = "mc-viewer-session";

export class ApiError extends Error {
	constructor(readonly status: number, message: string) {
		super(message);
	}
}

export class Api {
	private tokens: Tokens | null = null;
	user: User | null = null;
	onLogout: () => void = () => {};

	constructor() {
		try {
			const raw = sessionStorage.getItem(KEY);
			if (raw) {
				const s = JSON.parse(raw);
				this.tokens = s.tokens;
				this.user = s.user;
			}
		} catch {
			this.tokens = null;
		}
	}

	get loggedIn(): boolean {
		return !!this.tokens;
	}

	private persist(): void {
		if (this.tokens) sessionStorage.setItem(KEY, JSON.stringify({ tokens: this.tokens, user: this.user }));
		else sessionStorage.removeItem(KEY);
	}

	private async raw(method: string, path: string, body?: unknown, extra: Record<string, string> = {}): Promise<Response> {
		const headers: Record<string, string> = { ...extra };
		if (body !== undefined) headers["Content-Type"] = "application/json";
		if (this.tokens) headers.Authorization = `Bearer ${this.tokens.accessToken}`;
		return fetch(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
	}

	private async call<T>(method: string, path: string, body?: unknown, extra: Record<string, string> = {}): Promise<{ status: number; data: T | null; etag: string | null }> {
		let res = await this.raw(method, path, body, extra);
		if (res.status === 401 && this.tokens && !path.startsWith("/auth/")) {
			if (await this.refresh()) res = await this.raw(method, path, body, extra);
		}
		if (res.status === 304) return { status: 304, data: null, etag: res.headers.get("ETag") };
		const json = await res.json().catch(() => null);
		if (!res.ok) {
			if (res.status === 401) this.logout();
			throw new ApiError(res.status, (json as { error?: string } | null)?.error ?? `HTTP ${res.status}`);
		}
		return { status: res.status, data: json as T, etag: res.headers.get("ETag") };
	}

	private async refresh(): Promise<boolean> {
		if (!this.tokens) return false;
		const res = await this.raw("POST", "/auth/refresh", { refreshToken: this.tokens.refreshToken });
		if (!res.ok) return false;
		const j = await res.json();
		this.tokens = { accessToken: j.accessToken, refreshToken: j.refreshToken };
		this.user = j.user;
		this.persist();
		return true;
	}

	async login(email: string, password: string): Promise<User> {
		const { data } = await this.call<{ user: User } & Tokens>("POST", "/auth/login", { email, password });
		this.tokens = { accessToken: data!.accessToken, refreshToken: data!.refreshToken };
		this.user = data!.user;
		this.persist();
		return this.user;
	}

	logout(): void {
		const t = this.tokens;
		this.tokens = null;
		this.user = null;
		this.persist();
		if (t) void fetch("/auth/logout", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ refreshToken: t.refreshToken }) });
		this.onLogout();
	}

	async me(): Promise<{ user: User; workspaces: Workspace[] }> {
		return (await this.call<{ user: User; workspaces: Workspace[] }>("GET", "/me")).data!;
	}

	/** null when unchanged since `etag` */
	async snapshot(workspaceId: string, etag: string | null): Promise<{ snap: Snapshot | null; etag: string | null }> {
		const r = await this.call<Snapshot>("GET", `/workspaces/${encodeURIComponent(workspaceId)}/snapshot`, undefined, etag ? { "If-None-Match": etag } : {});
		return { snap: r.status === 304 ? null : r.data, etag: r.etag };
	}
}

export const api = new Api();
