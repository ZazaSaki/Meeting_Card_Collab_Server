// Passwords (argon2id), JWT access tokens, rotating refresh tokens, invite codes, login lockout.

import argon2 from "argon2";
import jwt from "jsonwebtoken";
import { createHash, randomBytes, randomInt } from "node:crypto";
import type { Config } from "./config";
import type { Repo, UserRow } from "./db";

export interface AccessClaims {
	sub: string;
	name: string;
	typ: "access";
}

export interface TokenPair {
	accessToken: string;
	refreshToken: string;
	/** ms epoch */
	accessExpiresAt: number;
	refreshExpiresAt: number;
}

export function sha256(s: string): string {
	return createHash("sha256").update(s).digest("hex");
}

export function hashPassword(password: string): Promise<string> {
	return argon2.hash(password, { type: argon2.argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1 });
}

export async function verifyPassword(hash: string, password: string): Promise<boolean> {
	try {
		return await argon2.verify(hash, password);
	} catch {
		return false;
	}
}

/** A dummy hash so unknown e-mails cost the same time as wrong passwords. */
let dummyHash: Promise<string> | null = null;
export async function burnPasswordCheck(password: string): Promise<void> {
	dummyHash ??= hashPassword(randomBytes(16).toString("hex"));
	await verifyPassword(await dummyHash, password);
}

export function issueTokens(cfg: Config, repo: Repo, user: Pick<UserRow, "id" | "name">): TokenPair {
	const now = Date.now();
	const claims: AccessClaims = { sub: user.id, name: user.name, typ: "access" };
	const accessToken = jwt.sign(claims, cfg.jwtSecret, { algorithm: "HS256", expiresIn: cfg.accessTtlSeconds, issuer: "meeting-composer" });
	const refreshToken = randomBytes(32).toString("base64url");
	const refreshExpiresAt = now + cfg.refreshTtlDays * 86400_000;
	repo.storeRefresh(user.id, sha256(refreshToken), refreshExpiresAt);
	return { accessToken, refreshToken, accessExpiresAt: now + cfg.accessTtlSeconds * 1000, refreshExpiresAt };
}

export function verifyAccess(cfg: Config, token: string): AccessClaims | null {
	try {
		const c = jwt.verify(token, cfg.jwtSecret, { algorithms: ["HS256"], issuer: "meeting-composer" }) as AccessClaims;
		return c.typ === "access" && typeof c.sub === "string" ? c : null;
	} catch {
		return null;
	}
}

// ---------- invite codes ----------

const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // no 0/O/1/I

/** "K7QM-X2PA-9RTD" (60 bits). */
export function newInviteCode(): string {
	let s = "";
	for (let i = 0; i < 12; i++) s += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
	return `${s.slice(0, 4)}-${s.slice(4, 8)}-${s.slice(8)}`;
}

export function normalizeInviteCode(code: string): string {
	return code.toUpperCase().replace(/[^A-Z0-9]/g, "");
}

export function inviteHash(code: string): string {
	return sha256("invite:" + normalizeInviteCode(code));
}

// ---------- lockout ----------

export const LOCKOUT = { maxFailures: 5, windowMs: 15 * 60_000, lockMs: 15 * 60_000 };

export function lockedUntil(repo: Repo, key: string, now = Date.now()): number | null {
	const f = repo.failure(key);
	return f?.locked_until && f.locked_until > now ? f.locked_until : null;
}

export function recordFailure(repo: Repo, key: string, now = Date.now()): void {
	const f = repo.failure(key);
	if (!f || now - f.first_at > LOCKOUT.windowMs) {
		repo.setFailure(key, 1, now, null);
		return;
	}
	const count = f.count + 1;
	repo.setFailure(key, count, f.first_at, count >= LOCKOUT.maxFailures ? now + LOCKOUT.lockMs : null);
}

// ---------- validation ----------

export function validEmail(email: unknown): email is string {
	return typeof email === "string" && email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

export function validPassword(pw: unknown): pw is string {
	return typeof pw === "string" && pw.length >= 8 && pw.length <= 256;
}

export function validName(name: unknown): name is string {
	return typeof name === "string" && name.trim().length >= 1 && name.trim().length <= 80;
}
