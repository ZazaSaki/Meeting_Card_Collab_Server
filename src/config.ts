// Runtime configuration from the environment (see .env.example).

import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

export interface Config {
	host: string;
	port: number;
	dataDir: string;
	jwtSecret: string;
	publicUrl: string;
	/** Origins allowed by CORS (the web viewer is served from the same origin, so this is usually empty). */
	corsOrigins: string[];
	accessTtlSeconds: number;
	refreshTtlDays: number;
	/** Anyone may register without an invite code (default false: only the first user, or with an invite). */
	openRegistration: boolean;
	/** When set, the very first account must give this code (in the invite-code field). */
	setupCode: string;
	/** Largest document text the server accepts into the markdown mirror, in bytes. */
	maxDocBytes: number;
	/** Largest single WebSocket message, in bytes. */
	maxMessageBytes: number;
	/** Hocuspocus store debounce (ms). */
	storeDebounceMs: number;
	webDir: string | null;
	quiet: boolean;
}

function expandHome(p: string): string {
	return p.startsWith("~/") ? join(homedir(), p.slice(2)) : p;
}

function int(v: string | undefined, def: number): number {
	const n = v === undefined || v === "" ? NaN : Number(v);
	return Number.isFinite(n) ? n : def;
}

/** Reads JWT_SECRET, or creates DATA_DIR/jwt-secret (mode 600) once and reuses it. */
function loadSecret(dataDir: string, fromEnv: string | undefined): string {
	if (fromEnv && fromEnv.length >= 32) return fromEnv;
	if (fromEnv) throw new Error("JWT_SECRET must be at least 32 characters");
	const file = join(dataDir, "jwt-secret");
	if (existsSync(file)) return readFileSync(file, "utf8").trim();
	const secret = randomBytes(48).toString("base64url");
	writeFileSync(file, secret + "\n", { mode: 0o600 });
	return secret;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env, overrides: Partial<Config> = {}): Config {
	const dataDir = resolve(expandHome(overrides.dataDir ?? env.DATA_DIR ?? "~/meeting-composer-data"));
	mkdirSync(dataDir, { recursive: true, mode: 0o700 });
	const port = int(env.PORT, 8787);
	const host = env.HOST ?? "127.0.0.1";
	const cfg: Config = {
		host,
		port,
		dataDir,
		jwtSecret: overrides.jwtSecret ?? loadSecret(dataDir, env.JWT_SECRET),
		publicUrl: (env.PUBLIC_URL ?? `http://${host}:${port}`).replace(/\/+$/, ""),
		corsOrigins: (env.CORS_ORIGINS ?? "").split(",").map(s => s.trim()).filter(Boolean),
		accessTtlSeconds: int(env.ACCESS_TTL_SECONDS, 15 * 60),
		refreshTtlDays: int(env.REFRESH_TTL_DAYS, 30),
		openRegistration: env.OPEN_REGISTRATION === "true",
		setupCode: (env.SETUP_CODE ?? "").trim(),
		maxDocBytes: int(env.MAX_DOC_BYTES, 5 * 1024 * 1024),
		maxMessageBytes: int(env.MAX_MESSAGE_BYTES, 8 * 1024 * 1024),
		storeDebounceMs: int(env.STORE_DEBOUNCE_MS, 2000),
		webDir: env.WEB_DIR ?? null,
		quiet: env.QUIET === "true",
	};
	return { ...cfg, ...overrides };
}
