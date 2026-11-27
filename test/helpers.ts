import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import WebSocket from "ws";
import * as Y from "yjs";
import { HocuspocusProvider, HocuspocusProviderWebsocket } from "@hocuspocus/provider";
import { loadConfig, Config } from "../src/config";
import { createServer, RunningServer } from "../src/server";

export interface TestServer {
	srv: RunningServer;
	url: string;
	wsUrl: string;
	dataDir: string;
	stop(): Promise<void>;
}

export async function startServer(overrides: Partial<Config> = {}): Promise<TestServer> {
	const dataDir = mkdtempSync(join(tmpdir(), "mc-server-test-"));
	const cfg = loadConfig({ HOST: "127.0.0.1", PORT: "0" } as NodeJS.ProcessEnv, {
		dataDir,
		jwtSecret: "test-secret-test-secret-test-secret-0123456789",
		storeDebounceMs: 50,
		quiet: true,
		...overrides,
	});
	const srv = createServer(cfg, () => {});
	const port = await srv.listen();
	return {
		srv,
		url: `http://127.0.0.1:${port}`,
		wsUrl: `ws://127.0.0.1:${port}/collab`,
		dataDir,
		stop: async () => {
			await srv.close();
			rmSync(dataDir, { recursive: true, force: true });
		},
	};
}

export async function api(base: string, method: string, path: string, body?: unknown, token?: string) {
	const res = await fetch(base + path, {
		method,
		headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
		body: body === undefined ? undefined : JSON.stringify(body),
	});
	const text = await res.text();
	let json: any = null;
	try {
		json = text ? JSON.parse(text) : null;
	} catch {
		json = text;
	}
	return { status: res.status, body: json, headers: res.headers };
}

export function socket(wsUrl: string) {
	return new HocuspocusProviderWebsocket({ url: wsUrl, WebSocketPolyfill: WebSocket, delay: 50, minDelay: 50, maxDelay: 200 });
}

export function provider(ws: HocuspocusProviderWebsocket, name: string, token: string, doc = new Y.Doc()) {
	const p = new HocuspocusProvider({ websocketProvider: ws, name, document: doc, token });
	p.attach();
	return p;
}

export function waitFor(cond: () => boolean, timeoutMs = 5000, label = "condition"): Promise<void> {
	const start = Date.now();
	return new Promise((resolve, reject) => {
		const tick = () => {
			if (cond()) return resolve();
			if (Date.now() - start > timeoutMs) return reject(new Error(`timeout waiting for ${label}`));
			setTimeout(tick, 20);
		};
		tick();
	});
}

export function synced(p: HocuspocusProvider, timeoutMs = 5000): Promise<void> {
	return waitFor(() => p.isSynced, timeoutMs, "provider synced");
}

/** Registers the first user (owner) and a workspace; returns tokens and ids. */
export async function bootstrap(base: string) {
	const reg = await api(base, "POST", "/auth/register", { email: "owner@example.com", password: "correct horse", name: "Owner" });
	const ownerToken = reg.body.accessToken as string;
	const ws = await api(base, "POST", "/workspaces", { name: "Team" }, ownerToken);
	return { ownerToken, owner: reg.body, workspaceId: ws.body.id as string };
}

export async function invitedUser(base: string, ownerToken: string, workspaceId: string, email: string, name: string, role: "editor" | "viewer" = "editor") {
	const inv = await api(base, "POST", `/workspaces/${workspaceId}/invites`, { role }, ownerToken);
	const reg = await api(base, "POST", "/auth/register", { email, password: "another password", name, inviteCode: inv.body.code });
	return { token: reg.body.accessToken as string, body: reg.body };
}
