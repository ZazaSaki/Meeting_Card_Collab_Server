// Entry point: node dist/index.js (reads the environment, see .env.example).

import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig } from "./config";
import { createServer } from "./server";

/** Minimal .env loader (KEY=VALUE lines) so the systemd unit and `npm start` behave the same. */
function loadDotEnv(file: string): void {
	if (!existsSync(file)) return;
	for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
		const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
		if (!m || line.trim().startsWith("#")) continue;
		const value = m[2].replace(/^(['"])(.*)\1$/, "$2");
		if (process.env[m[1]] === undefined) process.env[m[1]] = value;
	}
}

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");
loadDotEnv(process.env.ENV_FILE ?? join(root, ".env"));
const defaultWeb = join(root, "web", "dist");
const cfg = loadConfig(process.env, { webDir: process.env.WEB_DIR ?? (existsSync(defaultWeb) ? defaultWeb : null) });
const server = createServer(cfg);

const tailnet = /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(cfg.host); // Tailscale CGNAT range
const local = cfg.host === "127.0.0.1" || cfg.host === "::1" || cfg.host === "localhost";
if (!tailnet && !local && !cfg.publicUrl.startsWith("https://")) {
	console.warn(`WARNING: listening on ${cfg.host} without TLS. Passwords and notes travel in clear text; ` +
		"use the Tailscale IP, or put Caddy / Tailscale Funnel (https) in front and set PUBLIC_URL=https://…");
}

server.listen().then(port => {
	console.log(`Meeting Composer sync server on http://${cfg.host}:${port} (data: ${cfg.dataDir}, web: ${cfg.webDir ?? "not built"})`);
}, err => {
	console.error("could not start:", err);
	process.exit(1);
});

let stopping = false;
const stop = (sig: string) => {
	if (stopping) return;
	stopping = true;
	console.log(`${sig}: flushing documents and shutting down`);
	server.close().then(() => process.exit(0), e => {
		console.error(e);
		process.exit(1);
	});
	setTimeout(() => process.exit(1), 10_000).unref();
};
process.on("SIGTERM", () => stop("SIGTERM"));
process.on("SIGINT", () => stop("SIGINT"));
