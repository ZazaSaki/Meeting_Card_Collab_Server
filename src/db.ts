// SQLite schema and data access (better-sqlite3, synchronous, WAL).

import Database from "better-sqlite3";
import { randomBytes } from "node:crypto";
import type { Role } from "../shared/collab/protocol";

export type DB = Database.Database;

export interface UserRow {
	id: string;
	email: string;
	name: string;
	password_hash: string;
	is_admin: number;
	created_at: number;
}

export interface WorkspaceRow {
	id: string;
	name: string;
	owner_id: string;
	created_at: number;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
	id TEXT PRIMARY KEY,
	email TEXT NOT NULL UNIQUE COLLATE NOCASE,
	name TEXT NOT NULL,
	password_hash TEXT NOT NULL,
	is_admin INTEGER NOT NULL DEFAULT 0,
	created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS workspaces (
	id TEXT PRIMARY KEY,
	name TEXT NOT NULL,
	owner_id TEXT NOT NULL REFERENCES users(id),
	created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS members (
	workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
	user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
	role TEXT NOT NULL CHECK (role IN ('owner','editor','viewer')),
	created_at INTEGER NOT NULL,
	PRIMARY KEY (workspace_id, user_id)
);
CREATE TABLE IF NOT EXISTS invites (
	code_hash TEXT PRIMARY KEY,
	workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
	role TEXT NOT NULL CHECK (role IN ('editor','viewer')),
	created_by TEXT NOT NULL REFERENCES users(id),
	created_at INTEGER NOT NULL,
	expires_at INTEGER NOT NULL,
	used_by TEXT REFERENCES users(id),
	used_at INTEGER
);
CREATE TABLE IF NOT EXISTS refresh_tokens (
	id TEXT PRIMARY KEY,
	user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
	token_hash TEXT NOT NULL UNIQUE,
	created_at INTEGER NOT NULL,
	expires_at INTEGER NOT NULL,
	revoked_at INTEGER
);
CREATE TABLE IF NOT EXISTS documents (
	name TEXT PRIMARY KEY,
	data BLOB NOT NULL,
	updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS login_failures (
	key TEXT PRIMARY KEY,
	count INTEGER NOT NULL,
	first_at INTEGER NOT NULL,
	locked_until INTEGER
);
`;

export function openDb(file: string): DB {
	const db = new Database(file);
	db.pragma("journal_mode = WAL");
	db.pragma("foreign_keys = ON");
	db.pragma("busy_timeout = 5000");
	db.exec(SCHEMA);
	return db;
}

export function newId(prefix: string): string {
	return `${prefix}_${randomBytes(9).toString("base64url")}`;
}

export class Repo {
	constructor(readonly db: DB) {}

	countUsers(): number {
		return (this.db.prepare("SELECT COUNT(*) AS n FROM users").get() as { n: number }).n;
	}

	userByEmail(email: string): UserRow | undefined {
		return this.db.prepare("SELECT * FROM users WHERE email = ?").get(email) as UserRow | undefined;
	}

	userById(id: string): UserRow | undefined {
		return this.db.prepare("SELECT * FROM users WHERE id = ?").get(id) as UserRow | undefined;
	}

	createUser(email: string, name: string, passwordHash: string, isAdmin: boolean): UserRow {
		const row: UserRow = { id: newId("u"), email, name, password_hash: passwordHash, is_admin: isAdmin ? 1 : 0, created_at: Date.now() };
		this.db.prepare("INSERT INTO users (id,email,name,password_hash,is_admin,created_at) VALUES (@id,@email,@name,@password_hash,@is_admin,@created_at)").run(row);
		return row;
	}

	createWorkspace(name: string, ownerId: string): WorkspaceRow {
		const row: WorkspaceRow = { id: newId("w"), name, owner_id: ownerId, created_at: Date.now() };
		const tx = this.db.transaction(() => {
			this.db.prepare("INSERT INTO workspaces (id,name,owner_id,created_at) VALUES (@id,@name,@owner_id,@created_at)").run(row);
			this.addMember(row.id, ownerId, "owner");
		});
		tx();
		return row;
	}

	workspace(id: string): WorkspaceRow | undefined {
		return this.db.prepare("SELECT * FROM workspaces WHERE id = ?").get(id) as WorkspaceRow | undefined;
	}

	workspacesOf(userId: string): (WorkspaceRow & { role: Role })[] {
		return this.db.prepare(
			"SELECT w.*, m.role FROM workspaces w JOIN members m ON m.workspace_id = w.id WHERE m.user_id = ? ORDER BY w.created_at",
		).all(userId) as (WorkspaceRow & { role: Role })[];
	}

	role(workspaceId: string, userId: string): Role | null {
		const r = this.db.prepare("SELECT role FROM members WHERE workspace_id = ? AND user_id = ?").get(workspaceId, userId) as { role: Role } | undefined;
		return r?.role ?? null;
	}

	/** Adds a member, or upgrades an existing membership (never downgrades). */
	addMember(workspaceId: string, userId: string, role: Role): Role {
		const rank: Record<Role, number> = { viewer: 0, editor: 1, owner: 2 };
		const current = this.role(workspaceId, userId);
		if (current && rank[current] >= rank[role]) return current;
		this.db.prepare(
			"INSERT INTO members (workspace_id,user_id,role,created_at) VALUES (?,?,?,?) ON CONFLICT(workspace_id,user_id) DO UPDATE SET role = excluded.role",
		).run(workspaceId, userId, role, Date.now());
		return role;
	}

	setRole(workspaceId: string, userId: string, role: Role): void {
		this.db.prepare("UPDATE members SET role = ? WHERE workspace_id = ? AND user_id = ?").run(role, workspaceId, userId);
	}

	removeMember(workspaceId: string, userId: string): void {
		this.db.prepare("DELETE FROM members WHERE workspace_id = ? AND user_id = ?").run(workspaceId, userId);
	}

	members(workspaceId: string): { userId: string; name: string; email: string; role: Role; joinedAt: number }[] {
		return this.db.prepare(
			"SELECT u.id AS userId, u.name, u.email, m.role, m.created_at AS joinedAt FROM members m JOIN users u ON u.id = m.user_id WHERE m.workspace_id = ? ORDER BY m.created_at",
		).all(workspaceId) as { userId: string; name: string; email: string; role: Role; joinedAt: number }[];
	}

	createInvite(codeHash: string, workspaceId: string, role: "editor" | "viewer", createdBy: string, expiresAt: number): void {
		this.db.prepare("INSERT INTO invites (code_hash,workspace_id,role,created_by,created_at,expires_at) VALUES (?,?,?,?,?,?)")
			.run(codeHash, workspaceId, role, createdBy, Date.now(), expiresAt);
	}

	/** Marks the invite used and returns it, or null when unknown, used or expired. Atomic. */
	consumeInvite(codeHash: string, userId: string): { workspace_id: string; role: "editor" | "viewer" } | null {
		const now = Date.now();
		const res = this.db.prepare(
			"UPDATE invites SET used_by = ?, used_at = ? WHERE code_hash = ? AND used_by IS NULL AND expires_at > ? RETURNING workspace_id, role",
		).get(userId, now, codeHash, now) as { workspace_id: string; role: "editor" | "viewer" } | undefined;
		return res ?? null;
	}

	inviteUsable(codeHash: string): boolean {
		return !!this.db.prepare("SELECT 1 FROM invites WHERE code_hash = ? AND used_by IS NULL AND expires_at > ?").get(codeHash, Date.now());
	}

	pendingInvites(workspaceId: string): { role: string; createdAt: number; expiresAt: number }[] {
		return this.db.prepare(
			"SELECT role, created_at AS createdAt, expires_at AS expiresAt FROM invites WHERE workspace_id = ? AND used_by IS NULL AND expires_at > ? ORDER BY created_at",
		).all(workspaceId, Date.now()) as { role: string; createdAt: number; expiresAt: number }[];
	}

	// ---------- refresh tokens ----------

	storeRefresh(userId: string, tokenHash: string, expiresAt: number): string {
		const id = newId("r");
		this.db.prepare("INSERT INTO refresh_tokens (id,user_id,token_hash,created_at,expires_at) VALUES (?,?,?,?,?)").run(id, userId, tokenHash, Date.now(), expiresAt);
		return id;
	}

	/** Revokes and returns the token's user when it is valid (single use: rotation). */
	useRefresh(tokenHash: string): string | null {
		const now = Date.now();
		const row = this.db.prepare(
			"UPDATE refresh_tokens SET revoked_at = ? WHERE token_hash = ? AND revoked_at IS NULL AND expires_at > ? RETURNING user_id",
		).get(now, tokenHash, now) as { user_id: string } | undefined;
		return row?.user_id ?? null;
	}

	revokeRefresh(tokenHash: string): void {
		this.db.prepare("UPDATE refresh_tokens SET revoked_at = ? WHERE token_hash = ? AND revoked_at IS NULL").run(Date.now(), tokenHash);
	}

	pruneRefresh(): void {
		this.db.prepare("DELETE FROM refresh_tokens WHERE expires_at < ? OR revoked_at < ?").run(Date.now(), Date.now() - 7 * 86400_000);
	}

	// ---------- documents ----------

	loadDoc(name: string): Uint8Array | null {
		const r = this.db.prepare("SELECT data FROM documents WHERE name = ?").get(name) as { data: Buffer } | undefined;
		return r ? new Uint8Array(r.data) : null;
	}

	saveDoc(name: string, data: Uint8Array): void {
		this.db.prepare(
			"INSERT INTO documents (name,data,updated_at) VALUES (?,?,?) ON CONFLICT(name) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at",
		).run(name, Buffer.from(data), Date.now());
	}

	docNames(prefix: string): string[] {
		return (this.db.prepare("SELECT name FROM documents WHERE substr(name, 1, ?) = ?").all(prefix.length, prefix) as { name: string }[]).map(r => r.name);
	}

	// ---------- login failures (lockout) ----------

	failure(key: string): { count: number; first_at: number; locked_until: number | null } | undefined {
		return this.db.prepare("SELECT count, first_at, locked_until FROM login_failures WHERE key = ?").get(key) as
			| { count: number; first_at: number; locked_until: number | null }
			| undefined;
	}

	setFailure(key: string, count: number, firstAt: number, lockedUntil: number | null): void {
		this.db.prepare(
			"INSERT INTO login_failures (key,count,first_at,locked_until) VALUES (?,?,?,?) ON CONFLICT(key) DO UPDATE SET count = excluded.count, first_at = excluded.first_at, locked_until = excluded.locked_until",
		).run(key, count, firstAt, lockedUntil);
	}

	clearFailure(key: string): void {
		this.db.prepare("DELETE FROM login_failures WHERE key = ?").run(key);
	}
}
