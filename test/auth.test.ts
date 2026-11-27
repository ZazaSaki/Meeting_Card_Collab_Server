import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { api, bootstrap, startServer, TestServer } from "./helpers";

let t: TestServer;
beforeAll(async () => {
	t = await startServer();
});
afterAll(async () => {
	await t.stop();
});

describe("auth and workspaces", () => {
	let ownerToken = "";
	let refresh = "";
	let workspaceId = "";

	it("reports health", async () => {
		const r = await api(t.url, "GET", "/health");
		expect(r.status).toBe(200);
		expect(r.body.ok).toBe(true);
	});

	it("lets the first user register without an invite", async () => {
		const s = await api(t.url, "GET", "/auth/status");
		expect(s.body.hasUsers).toBe(false);
		const b = await bootstrap(t.url);
		ownerToken = b.ownerToken;
		refresh = b.owner.refreshToken;
		workspaceId = b.workspaceId;
		expect(b.owner.user.isAdmin).toBe(true);
		expect(workspaceId).toMatch(/^w_/);
	});

	it("rejects a second registration without an invite code", async () => {
		const r = await api(t.url, "POST", "/auth/register", { email: "x@example.com", password: "password123", name: "X" });
		expect(r.status).toBe(403);
	});

	it("validates input", async () => {
		expect((await api(t.url, "POST", "/auth/register", { email: "bad", password: "password123", name: "X" })).status).toBe(400);
		expect((await api(t.url, "POST", "/auth/register", { email: "a@b.co", password: "short", name: "X" })).status).toBe(400);
	});

	it("logs in, rejects wrong passwords and returns /me", async () => {
		expect((await api(t.url, "POST", "/auth/login", { email: "owner@example.com", password: "nope nope" })).status).toBe(401);
		const ok = await api(t.url, "POST", "/auth/login", { email: "OWNER@example.com", password: "correct horse" });
		expect(ok.status).toBe(200);
		const me = await api(t.url, "GET", "/me", undefined, ok.body.accessToken);
		expect(me.body.user.email).toBe("owner@example.com");
		expect(me.body.workspaces).toEqual([expect.objectContaining({ id: workspaceId, role: "owner", name: "Team" })]);
		expect((await api(t.url, "GET", "/me")).status).toBe(401);
		expect((await api(t.url, "GET", "/me", undefined, "garbage")).status).toBe(401);
	});

	it("rotates refresh tokens (single use)", async () => {
		const r1 = await api(t.url, "POST", "/auth/refresh", { refreshToken: refresh });
		expect(r1.status).toBe(200);
		expect(r1.body.refreshToken).not.toBe(refresh);
		const reuse = await api(t.url, "POST", "/auth/refresh", { refreshToken: refresh });
		expect(reuse.status).toBe(401);
		const logout = await api(t.url, "POST", "/auth/logout", { refreshToken: r1.body.refreshToken });
		expect(logout.status).toBe(200);
		expect((await api(t.url, "POST", "/auth/refresh", { refreshToken: r1.body.refreshToken })).status).toBe(401);
	});

	it("registers with a one-time invite code and joins the workspace", async () => {
		const inv = await api(t.url, "POST", `/workspaces/${workspaceId}/invites`, { role: "viewer" }, ownerToken);
		expect(inv.status).toBe(201);
		expect(inv.body.code).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
		const reg = await api(t.url, "POST", "/auth/register", { email: "viewer@example.com", password: "password123", name: "Vee", inviteCode: inv.body.code.toLowerCase() });
		expect(reg.status).toBe(201);
		expect(reg.body.joined).toEqual({ workspaceId, role: "viewer" });
		const again = await api(t.url, "POST", "/auth/register", { email: "v2@example.com", password: "password123", name: "V2", inviteCode: inv.body.code });
		expect(again.status).toBe(403);
	});

	it("lets an existing user accept an invite, and only owners create invites", async () => {
		const viewer = await api(t.url, "POST", "/auth/login", { email: "viewer@example.com", password: "password123" });
		const denied = await api(t.url, "POST", `/workspaces/${workspaceId}/invites`, { role: "editor" }, viewer.body.accessToken);
		expect(denied.status).toBe(403);
		const inv = await api(t.url, "POST", `/workspaces/${workspaceId}/invites`, { role: "editor" }, ownerToken);
		const acc = await api(t.url, "POST", `/invites/${inv.body.code}/accept`, {}, viewer.body.accessToken);
		expect(acc.status).toBe(200);
		expect(acc.body.role).toBe("editor");
		const members = await api(t.url, "GET", `/workspaces/${workspaceId}/members`, undefined, ownerToken);
		expect(members.body.members.map((m: { name: string; role: string }) => `${m.name}:${m.role}`)).toEqual(["Owner:owner", "Vee:editor"]);
	});

	it("hides other workspaces", async () => {
		const viewer = await api(t.url, "POST", "/auth/login", { email: "viewer@example.com", password: "password123" });
		const own = await api(t.url, "POST", "/workspaces", { name: "Private" }, viewer.body.accessToken);
		expect((await api(t.url, "GET", `/workspaces/${own.body.id}/members`, undefined, ownerToken)).status).toBe(404);
	});

	it("locks an account after repeated failures", async () => {
		for (let i = 0; i < 5; i++) await api(t.url, "POST", "/auth/login", { email: "viewer@example.com", password: "wrong" + i });
		const locked = await api(t.url, "POST", "/auth/login", { email: "viewer@example.com", password: "password123" });
		expect(locked.status).toBe(429);
	});
});

describe("setup code", () => {
	it("requires SETUP_CODE for the first account when configured", async () => {
		const s = await startServer({ setupCode: "ABCD-EFGH-JKLM" });
		try {
			const st = await api(s.url, "GET", "/auth/status");
			expect(st.body.setupCodeRequired).toBe(true);
			const no = await api(s.url, "POST", "/auth/register", { email: "a@example.com", password: "password123", name: "A" });
			expect(no.status).toBe(403);
			const bad = await api(s.url, "POST", "/auth/register", { email: "a@example.com", password: "password123", name: "A", inviteCode: "WRONG" });
			expect(bad.status).toBe(403);
			const ok = await api(s.url, "POST", "/auth/register", { email: "a@example.com", password: "password123", name: "A", inviteCode: "abcd efgh jklm" });
			expect(ok.status).toBe(201);
			expect(ok.body.user.isAdmin).toBe(true);
		} finally {
			await s.stop();
		}
	});
});

describe("rate limiting", () => {
	it("limits auth requests per client", async () => {
		const s = await startServer();
		try {
			let limited = false;
			for (let i = 0; i < 25 && !limited; i++) {
				const r = await api(s.url, "POST", "/auth/login", { email: `n${i}@example.com`, password: "whatever1" });
				if (r.status === 429) limited = true;
			}
			expect(limited).toBe(true);
		} finally {
			await s.stop();
		}
	});
});
