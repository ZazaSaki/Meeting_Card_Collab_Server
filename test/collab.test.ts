import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { fileDocName, TEXT_FIELD, treeDocName, TREE_FIELD } from "../shared/collab/protocol";
import { api, bootstrap, invitedUser, provider, socket, startServer, synced, TestServer, waitFor } from "./helpers";

let t: TestServer;
let ownerToken = "";
let editorToken = "";
let viewerToken = "";
let workspaceId = "";

beforeAll(async () => {
	t = await startServer();
	const b = await bootstrap(t.url);
	ownerToken = b.ownerToken;
	workspaceId = b.workspaceId;
	editorToken = (await invitedUser(t.url, ownerToken, workspaceId, "ed@example.com", "Ed")).token;
	viewerToken = (await invitedUser(t.url, ownerToken, workspaceId, "vi@example.com", "Vi", "viewer")).token;
});
afterAll(async () => {
	await t.stop();
});

describe("collaboration", () => {
	it("two editors converge on concurrent edits in the same paragraph", async () => {
		const name = fileDocName(workspaceId, "Atas/2026-11-26 Meeting.md");
		const wsA = socket(t.wsUrl);
		const wsB = socket(t.wsUrl);
		const a = provider(wsA, name, ownerToken);
		const b = provider(wsB, name, editorToken);
		await Promise.all([synced(a), synced(b)]);
		const ta = a.document.getText(TEXT_FIELD);
		const tb = b.document.getText(TEXT_FIELD);
		ta.insert(0, "# Aveiro\nhello world\n");
		await waitFor(() => tb.toString() === ta.toString(), 3000, "B receives A");
		// concurrent edits in the same line
		ta.insert(ta.toString().indexOf("world"), "big ");
		tb.insert(tb.toString().indexOf("\n", 9), "!");
		await waitFor(() => ta.toString() === tb.toString() && ta.toString().includes("big") && ta.toString().includes("!"), 3000, "convergence");
		expect(ta.toString()).toBe("# Aveiro\nhello big world!\n");
		a.destroy();
		b.destroy();
		wsA.destroy();
		wsB.destroy();
	});

	it("persists documents and writes the markdown mirror", async () => {
		const path = "Atas/2026-11-27 Persist.md";
		const ws = socket(t.wsUrl);
		const p = provider(ws, fileDocName(workspaceId, path), ownerToken);
		const tree = provider(ws, treeDocName(workspaceId), ownerToken);
		await Promise.all([synced(p), synced(tree)]);
		p.document.getText(TEXT_FIELD).insert(0, "# Coimbra\nTask #open-card ^card-abc123\n");
		tree.document.getMap(TREE_FIELD).set(path, { updatedAt: Date.now() });
		const mirrorFile = join(t.dataDir, "workspaces", workspaceId, "files", path);
		await waitFor(() => existsSync(mirrorFile) && readFileSync(mirrorFile, "utf8").includes("^card-abc123"), 5000, "mirror written");
		p.destroy();
		tree.destroy();
		ws.destroy();

		// a fresh client loads the stored state
		await waitFor(() => t.srv.repo.loadDoc(fileDocName(workspaceId, path)) !== null, 3000, "stored");
		const ws2 = socket(t.wsUrl);
		const p2 = provider(ws2, fileDocName(workspaceId, path), editorToken);
		await synced(p2);
		expect(p2.document.getText(TEXT_FIELD).toString()).toContain("Task #open-card");
		p2.destroy();
		ws2.destroy();

		const snap = await api(t.url, "GET", `/workspaces/${workspaceId}/snapshot`, undefined, viewerToken);
		expect(snap.status).toBe(200);
		expect(snap.body.cards.map((c: { id: string }) => c.id)).toContain("card-abc123");
		const etag = snap.headers.get("etag")!;
		const again = await fetch(`${t.url}/workspaces/${workspaceId}/snapshot`, { headers: { Authorization: `Bearer ${viewerToken}`, "If-None-Match": etag } });
		expect(again.status).toBe(304);
	});

	it("gives viewers read-only connections", async () => {
		const name = fileDocName(workspaceId, "Atas/readonly.md");
		const wsE = socket(t.wsUrl);
		const wsV = socket(t.wsUrl);
		const e = provider(wsE, name, editorToken);
		const v = provider(wsV, name, viewerToken);
		await Promise.all([synced(e), synced(v)]);
		e.document.getText(TEXT_FIELD).insert(0, "from editor\n");
		await waitFor(() => v.document.getText(TEXT_FIELD).toString() === "from editor\n", 3000, "viewer receives");
		v.document.getText(TEXT_FIELD).insert(0, "from viewer\n");
		await new Promise(r => setTimeout(r, 400));
		expect(e.document.getText(TEXT_FIELD).toString()).toBe("from editor\n");
		e.destroy();
		v.destroy();
		wsE.destroy();
		wsV.destroy();
	});

	it("rejects invalid tokens, non-members and bad document names", async () => {
		const failures: string[] = [];
		const check = async (name: string, token: string) => {
			const ws = socket(t.wsUrl);
			const doc = new Y.Doc();
			const { HocuspocusProvider } = await import("@hocuspocus/provider");
			const p = new HocuspocusProvider({ websocketProvider: ws, name, document: doc, token, onAuthenticationFailed: ({ reason }) => failures.push(reason) });
			p.attach();
			const before = failures.length;
			await waitFor(() => failures.length > before, 3000, "auth failure");
			p.destroy();
			ws.destroy();
		};
		await check(fileDocName(workspaceId, "Atas/x.md"), "not-a-jwt");
		const stranger = await api(t.url, "POST", `/workspaces/${workspaceId}/invites`, { role: "editor" }, ownerToken);
		const other = await api(t.url, "POST", "/auth/register", { email: "s@example.com", password: "password123", name: "S", inviteCode: stranger.body.code });
		const own = await api(t.url, "POST", "/workspaces", { name: "Mine" }, other.body.accessToken);
		await check(fileDocName(own.body.id, "a.md"), editorToken);
		await check(`ws:${workspaceId}/../etc/passwd`, ownerToken);
		expect(failures.length).toBe(3);
	});
});
