// Wires HTTP (REST + static web) and WebSocket (Hocuspocus at /collab) on one port.

import { createServer as createHttpServer, Server as HttpServer } from "node:http";
import { join } from "node:path";
import { WebSocketServer } from "ws";
import type { Hocuspocus } from "@hocuspocus/server";
import { createApp } from "./app";
import { createCollab, flushAll } from "./collab";
import type { Config } from "./config";
import { openDb, Repo } from "./db";
import { Mirror } from "./mirror";
import { RateLimiter } from "./rateLimit";

export interface RunningServer {
	http: HttpServer;
	hocuspocus: Hocuspocus;
	repo: Repo;
	mirror: Mirror;
	cfg: Config;
	/** resolves with the bound port */
	listen(): Promise<number>;
	close(): Promise<void>;
}

export function createServer(cfg: Config, log: (msg: string) => void = cfg.quiet ? () => {} : m => console.log(m)): RunningServer {
	const repo = new Repo(openDb(join(cfg.dataDir, "meeting-composer.sqlite")));
	repo.pruneRefresh();
	const mirror = new Mirror(cfg.dataDir, repo, cfg.maxDocBytes, log);
	mirror.rebuildAll();
	const hocuspocus = createCollab(cfg, repo, mirror, log);
	const app = createApp({
		cfg,
		repo,
		mirror,
		log,
		stats: () => ({ documents: hocuspocus.getDocumentsCount(), connections: hocuspocus.getConnectionsCount() }),
	});

	const http = createHttpServer(app);
	const wss = new WebSocketServer({ noServer: true, maxPayload: cfg.maxMessageBytes });
	const wsLimiter = new RateLimiter(120, 60_000);

	http.on("upgrade", (req, socket, head) => {
		const url = new URL(req.url ?? "/", "http://x");
		const ip = req.socket.remoteAddress ?? "unknown";
		if (url.pathname !== "/collab" || !wsLimiter.take(ip)) {
			socket.write("HTTP/1.1 " + (url.pathname !== "/collab" ? "404 Not Found" : "429 Too Many Requests") + "\r\n\r\n");
			socket.destroy();
			return;
		}
		wss.handleUpgrade(req, socket, head, ws => {
			hocuspocus.handleConnection(ws as never, req);
		});
	});

	return {
		http,
		hocuspocus,
		repo,
		mirror,
		cfg,
		listen: () =>
			new Promise((resolve, reject) => {
				http.once("error", reject);
				http.listen(cfg.port, cfg.host, () => {
					const addr = http.address();
					resolve(typeof addr === "object" && addr ? addr.port : cfg.port);
				});
			}),
		close: async () => {
			flushAll(hocuspocus, repo, mirror);
			hocuspocus.closeConnections();
			for (const c of wss.clients) c.terminate();
			await new Promise<void>(r => http.close(() => r()));
			repo.db.close();
		},
	};
}
