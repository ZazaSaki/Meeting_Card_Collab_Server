// REST API (auth, workspaces, invites, members, web viewer snapshot) + static web UI.

import express, { NextFunction, Request, Response } from "express";
import { existsSync } from "node:fs";
import type { Role } from "../shared/collab/protocol";
import {
	burnPasswordCheck,
	hashPassword,
	inviteHash,
	issueTokens,
	lockedUntil,
	newInviteCode,
	normalizeInviteCode,
	recordFailure,
	sha256,
	validEmail,
	validName,
	validPassword,
	verifyAccess,
	verifyPassword,
} from "./auth";
import type { Config } from "./config";
import type { Repo, UserRow } from "./db";
import type { Mirror } from "./mirror";
import { RateLimiter } from "./rateLimit";
import { buildSnapshot, WorkspaceSnapshot } from "./snapshot";

declare module "express-serve-static-core" {
	interface Request {
		user?: UserRow;
	}
}

class HttpError extends Error {
	constructor(readonly status: number, message: string, readonly extra: Record<string, unknown> = {}) {
		super(message);
	}
}

function publicUser(u: UserRow) {
	return { id: u.id, email: u.email, name: u.name, isAdmin: !!u.is_admin };
}

export interface AppDeps {
	cfg: Config;
	repo: Repo;
	mirror: Mirror;
	stats: () => { documents: number; connections: number };
	log: (msg: string) => void;
}

export function createApp({ cfg, repo, mirror, stats, log }: AppDeps) {
	const app = express();
	app.disable("x-powered-by");
	app.set("trust proxy", "loopback");

	const authLimiter = new RateLimiter(20, 60_000);
	const snapshotCache = new Map<string, { version: number; snap: WorkspaceSnapshot }>();

	// security headers + CORS (only for configured origins; the web UI is same-origin)
	app.use((req, res, next) => {
		res.setHeader("X-Content-Type-Options", "nosniff");
		res.setHeader("Referrer-Policy", "no-referrer");
		res.setHeader("X-Frame-Options", "DENY");
		res.setHeader(
			"Content-Security-Policy",
			"default-src 'self'; connect-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'",
		);
		const origin = req.headers.origin;
		if (origin && cfg.corsOrigins.includes(origin)) {
			res.setHeader("Access-Control-Allow-Origin", origin);
			res.setHeader("Vary", "Origin");
			res.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type, If-None-Match");
			res.setHeader("Access-Control-Allow-Methods", "GET, POST, PATCH, DELETE, OPTIONS");
			if (req.method === "OPTIONS") {
				res.status(204).end();
				return;
			}
		}
		next();
	});
	app.use(express.json({ limit: "64kb" }));

	const wrap = (fn: (req: Request, res: Response) => unknown) => (req: Request, res: Response, next: NextFunction) => {
		Promise.resolve(fn(req, res)).catch(next);
	};

	const limitAuth = (req: Request, res: Response, next: NextFunction) => {
		const key = req.ip ?? "unknown";
		if (!authLimiter.take(key)) {
			res.setHeader("Retry-After", String(authLimiter.retryAfterSeconds(key)));
			res.status(429).json({ error: "Too many requests, try again later" });
			return;
		}
		next();
	};

	const requireUser = (req: Request, _res: Response, next: NextFunction) => {
		const h = req.headers.authorization ?? "";
		const token = h.startsWith("Bearer ") ? h.slice(7) : "";
		const claims = token ? verifyAccess(cfg, token) : null;
		const user = claims ? repo.userById(claims.sub) : undefined;
		if (!user) return next(new HttpError(401, "Not logged in or session expired"));
		req.user = user;
		next();
	};

	const requireRole = (min: Role) => (req: Request, _res: Response, next: NextFunction) => {
		const rank: Record<Role, number> = { viewer: 0, editor: 1, owner: 2 };
		const ws = repo.workspace(String(req.params.id));
		const role = ws && req.user ? repo.role(ws.id, req.user.id) : null;
		if (!ws || !role) return next(new HttpError(404, "Workspace not found"));
		if (rank[role] < rank[min]) return next(new HttpError(403, `Requires the ${min} role`));
		next();
	};

	app.get("/health", (_req, res) => {
		res.json({ ok: true, ...stats(), uptimeSeconds: Math.round(process.uptime()) });
	});

	// ---------- auth ----------

	app.get("/auth/status", (_req, res) => {
		res.json({ hasUsers: repo.countUsers() > 0, openRegistration: cfg.openRegistration, setupCodeRequired: !!cfg.setupCode && repo.countUsers() === 0 });
	});

	app.post("/auth/register", limitAuth, wrap(async (req, res) => {
		const { email, password, name, inviteCode } = req.body ?? {};
		if (!validEmail(email)) throw new HttpError(400, "Enter a valid e-mail address");
		if (!validPassword(password)) throw new HttpError(400, "The password needs at least 8 characters");
		if (!validName(name)) throw new HttpError(400, "Enter a display name (1–80 characters)");
		const first = repo.countUsers() === 0;
		if (first && cfg.setupCode && normalizeInviteCode(String(inviteCode ?? "")) !== normalizeInviteCode(cfg.setupCode)) {
			throw new HttpError(403, "The first account needs the server's setup code (SETUP_CODE in the server config) in the invite code field");
		}
		const code = !first && typeof inviteCode === "string" && inviteCode.trim() ? inviteHash(inviteCode) : null;
		if (!first && !cfg.openRegistration) {
			if (!code) throw new HttpError(403, "Registration needs an invite code from a workspace owner");
			if (!repo.inviteUsable(code)) throw new HttpError(403, "This invite code is invalid, used or expired");
		}
		if (repo.userByEmail(email)) throw new HttpError(409, "An account with this e-mail already exists");
		const hash = await hashPassword(password);
		let joined: { workspaceId: string; role: Role } | null = null;
		const user = repo.db.transaction(() => {
			const u = repo.createUser(email.trim(), name.trim(), hash, first);
			if (code) {
				const inv = repo.consumeInvite(code, u.id);
				if (!inv && !first && !cfg.openRegistration) throw new HttpError(403, "This invite code is invalid, used or expired");
				if (inv) joined = { workspaceId: inv.workspace_id, role: repo.addMember(inv.workspace_id, u.id, inv.role) };
			}
			return u;
		})();
		log(`user registered: ${user.id}${first ? " (first user, admin)" : ""}`);
		res.status(201).json({ user: publicUser(user), joined, ...issueTokens(cfg, repo, user) });
	}));

	app.post("/auth/login", limitAuth, wrap(async (req, res) => {
		const { email, password } = req.body ?? {};
		if (typeof email !== "string" || typeof password !== "string") throw new HttpError(400, "E-mail and password are required");
		const key = "email:" + email.trim().toLowerCase();
		const locked = lockedUntil(repo, key);
		if (locked) {
			res.setHeader("Retry-After", String(Math.ceil((locked - Date.now()) / 1000)));
			throw new HttpError(429, "Too many failed logins for this account, try again in a few minutes");
		}
		const user = repo.userByEmail(email.trim());
		const ok = user ? await verifyPassword(user.password_hash, password) : (await burnPasswordCheck(password), false);
		if (!user || !ok) {
			recordFailure(repo, key);
			throw new HttpError(401, "Wrong e-mail or password");
		}
		repo.clearFailure(key);
		res.json({ user: publicUser(user), ...issueTokens(cfg, repo, user) });
	}));

	app.post("/auth/refresh", limitAuth, wrap(async (req, res) => {
		const { refreshToken } = req.body ?? {};
		if (typeof refreshToken !== "string") throw new HttpError(400, "refreshToken is required");
		const userId = repo.useRefresh(sha256(refreshToken));
		const user = userId ? repo.userById(userId) : undefined;
		if (!user) throw new HttpError(401, "Session expired, log in again");
		res.json({ user: publicUser(user), ...issueTokens(cfg, repo, user) });
	}));

	app.post("/auth/logout", wrap(async (req, res) => {
		const { refreshToken } = req.body ?? {};
		if (typeof refreshToken === "string") repo.revokeRefresh(sha256(refreshToken));
		res.json({ ok: true });
	}));

	app.get("/me", requireUser, (req, res) => {
		const u = req.user as UserRow;
		res.json({
			user: publicUser(u),
			workspaces: repo.workspacesOf(u.id).map(w => ({ id: w.id, name: w.name, role: w.role, ownerId: w.owner_id })),
		});
	});

	// ---------- workspaces ----------

	app.post("/workspaces", requireUser, (req, res) => {
		const { name } = req.body ?? {};
		if (!validName(name)) throw new HttpError(400, "Enter a workspace name (1–80 characters)");
		const ws = repo.createWorkspace(name.trim(), (req.user as UserRow).id);
		log(`workspace created: ${ws.id}`);
		res.status(201).json({ id: ws.id, name: ws.name, role: "owner", ownerId: ws.owner_id });
	});

	app.get("/workspaces/:id", requireUser, requireRole("viewer"), (req, res) => {
		const ws = repo.workspace(String(req.params.id))!;
		res.json({ id: ws.id, name: ws.name, ownerId: ws.owner_id, role: repo.role(ws.id, (req.user as UserRow).id) });
	});

	app.get("/workspaces/:id/members", requireUser, requireRole("viewer"), (req, res) => {
		const id = String(req.params.id);
		const isOwner = repo.role(id, (req.user as UserRow).id) === "owner";
		res.json({ members: repo.members(id), pendingInvites: isOwner ? repo.pendingInvites(id) : undefined });
	});

	app.patch("/workspaces/:id/members/:userId", requireUser, requireRole("owner"), (req, res) => {
		const id = String(req.params.id);
		const target = String(req.params.userId);
		const { role } = req.body ?? {};
		if (role !== "editor" && role !== "viewer") throw new HttpError(400, "role must be editor or viewer");
		if (repo.role(id, target) === null) throw new HttpError(404, "Not a member");
		if (repo.workspace(id)!.owner_id === target) throw new HttpError(400, "The owner's role cannot change");
		repo.setRole(id, target, role);
		res.json({ ok: true });
	});

	app.delete("/workspaces/:id/members/:userId", requireUser, requireRole("owner"), (req, res) => {
		const id = String(req.params.id);
		const target = String(req.params.userId);
		if (repo.workspace(id)!.owner_id === target) throw new HttpError(400, "The owner cannot be removed");
		repo.removeMember(id, target);
		res.json({ ok: true });
	});

	app.post("/workspaces/:id/invites", requireUser, requireRole("owner"), (req, res) => {
		const { role = "editor", expiresInDays = 7 } = req.body ?? {};
		if (role !== "editor" && role !== "viewer") throw new HttpError(400, "role must be editor or viewer");
		const days = Number(expiresInDays);
		if (!Number.isFinite(days) || days <= 0 || days > 90) throw new HttpError(400, "expiresInDays must be between 1 and 90");
		const code = newInviteCode();
		const expiresAt = Date.now() + days * 86400_000;
		repo.createInvite(inviteHash(code), String(req.params.id), role, (req.user as UserRow).id, expiresAt);
		res.status(201).json({ code, role, expiresAt, workspaceId: String(req.params.id) });
	});

	app.post("/invites/:code/accept", requireUser, (req, res) => {
		const user = req.user as UserRow;
		const inv = repo.consumeInvite(inviteHash(String(req.params.code)), user.id);
		if (!inv) throw new HttpError(404, "This invite code is invalid, used or expired");
		const role = repo.addMember(inv.workspace_id, user.id, inv.role);
		const ws = repo.workspace(inv.workspace_id)!;
		res.json({ id: ws.id, name: ws.name, role, ownerId: ws.owner_id });
	});

	// ---------- web viewer (read-only) ----------

	app.get("/workspaces/:id/snapshot", requireUser, requireRole("viewer"), (req, res) => {
		const id = String(req.params.id);
		const version = mirror.version(id);
		const etag = `"v${version}"`;
		res.setHeader("ETag", etag);
		res.setHeader("Cache-Control", "private, no-cache");
		if (req.headers["if-none-match"] === etag) {
			res.status(304).end();
			return;
		}
		let cached = snapshotCache.get(id);
		if (!cached || cached.version !== version) {
			const inputs = mirror.list(id).map(f => ({ path: f.path, mtime: f.mtime, text: mirror.read(id, f.path) ?? "" }));
			cached = { version, snap: buildSnapshot(inputs) };
			snapshotCache.set(id, cached);
		}
		res.json({ version, ...cached.snap });
	});

	app.get("/workspaces/:id/file", requireUser, requireRole("viewer"), (req, res) => {
		const path = String(req.query.path ?? "");
		const text = mirror.read(String(req.params.id), path);
		if (text === null) throw new HttpError(404, "File not found");
		res.type("text/plain; charset=utf-8").send(text);
	});

	// ---------- static web UI ----------
	if (cfg.webDir && existsSync(cfg.webDir)) {
		app.use(express.static(cfg.webDir, { index: "index.html", maxAge: "1h" }));
	} else {
		app.get("/", (_req, res) => {
			res.type("text/plain").send("Meeting Composer sync server. The web viewer is not built (npm run build:web).");
		});
	}

	app.use((_req, _res, next) => next(new HttpError(404, "Not found")));
	// eslint-disable-next-line @typescript-eslint/no-unused-vars
	app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
		if (err instanceof HttpError) {
			res.status(err.status).json({ error: err.message, ...err.extra });
			return;
		}
		const e = err as { type?: string; status?: number; message?: string };
		if (e?.type === "entity.too.large" || e?.type === "entity.parse.failed") {
			res.status(e.status ?? 400).json({ error: e.type === "entity.too.large" ? "Request too large" : "Invalid JSON" });
			return;
		}
		log(`error: ${e?.message ?? String(err)}`);
		res.status(500).json({ error: "Internal server error" });
	});

	return app;
}
