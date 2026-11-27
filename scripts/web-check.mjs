// End-to-end check of the read-only web viewer: server + pushed notes + headless Chrome (temporary
// profile). Usage: npm run build && node scripts/web-check.mjs
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import WebSocket from "ws";
import * as Y from "yjs";
import { HocuspocusProvider, HocuspocusProviderWebsocket } from "@hocuspocus/provider";

const ROOT = resolve(new URL("..", import.meta.url).pathname);
const OUT = join(homedir(), ".cache", "mc-obsidian-e2e", "web");
mkdirSync(OUT, { recursive: true });
const sleep = ms => new Promise(r => setTimeout(r, ms));
const results = [];
const check = (name, ok, detail = "") => {
	results.push(ok);
	console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  — ${detail}` : ""}`);
};
async function waitFor(cond, ms = 10000, label = "condition") {
	const t = Date.now();
	for (;;) {
		try { if (await cond()) return; } catch { /* retry */ }
		if (Date.now() - t > ms) throw new Error("timeout: " + label);
		await sleep(50);
	}
}
const freePort = () => new Promise(r => { const s = createServer(); s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => r(p)); }); });

const port = await freePort();
const base = `http://127.0.0.1:${port}`;
const dataDir = mkdtempSync(join(tmpdir(), "mc-web-"));
const server = spawn(process.execPath, [join(ROOT, "dist", "index.js")], {
	env: { ...process.env, HOST: "127.0.0.1", PORT: String(port), DATA_DIR: dataDir, ENV_FILE: "/nonexistent", STORE_DEBOUNCE_MS: "50", WEB_DIR: join(ROOT, "web", "dist") },
	stdio: ["ignore", "inherit", "inherit"],
});
let chrome;
try {
	await waitFor(async () => (await fetch(base + "/health")).ok, 10000, "server");
	const post = async (path, body, token) => (await fetch(base + path, { method: "POST", headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) })).json();
	const ana = await post("/auth/register", { email: "ana@example.com", password: "password-ana", name: "Ana" });
	const ws = await post("/workspaces", { name: "Equipa" }, ana.accessToken);

	// push notes as the plugin would
	const files = {
		"Atas/2026-11-20 Reunião.md": "# Aveiro\n## University of Aveiro\n### Prof. Silva\nConfirm lab equipment budget #open-card #calling ^card-k3x9f2\n\nAsk for the quote by Friday.\n\n# Coimbra\n## City Council\nPrepare the agenda #open-card ^card-p7q2m1\n\n## Old\nPaint the hall #closed-card ^card-zz0001\n",
		"Atas/2026-11-26 Meeting.md": "# Aveiro\n## University of Aveiro\n### Prof. Silva\n[[2026-11-20 Reunião#^card-k3x9f2|Confirm lab equipment budget]] %%recall:2026-11-26 10:15%%\n- Quote received.\n",
		"Boards/Ops.orgboard": JSON.stringify({ version: 1, activePresetId: "v1", presets: [
			{ id: "v1", name: "Workflow", layout: "kanban", dropMode: "tag", columns: [
				{ id: "o", title: "Open", ruleType: "status", ruleValue: "open" },
				{ id: "c", title: "Calling", ruleType: "tag", ruleValue: "#calling" },
				{ id: "x", title: "Closed", ruleType: "status", ruleValue: "closed" } ] },
			{ id: "p", name: "Pending topics", layout: "kanban", dropMode: "tag", smart: "pending-topics", scopeFilter: { showClosed: false }, columns: [
				{ id: "p-todo", title: "Still to discuss", ruleType: "status", ruleValue: "open" },
				{ id: "p-done", title: "Discussed this meeting", ruleType: "status", ruleValue: "open" } ] } ] }, null, 2),
	};
	const sock = new HocuspocusProviderWebsocket({ url: `ws://127.0.0.1:${port}/collab`, WebSocketPolyfill: WebSocket });
	const tree = new HocuspocusProvider({ websocketProvider: sock, name: `ws:${ws.id}::tree`, token: ana.accessToken });
	tree.attach();
	for (const [path, text] of Object.entries(files)) {
		const p = new HocuspocusProvider({ websocketProvider: sock, name: `ws:${ws.id}/${path}`, token: ana.accessToken });
		p.attach();
		await waitFor(() => p.isSynced, 5000, "synced");
		p.document.getText("content").insert(0, text);
		tree.document.getMap("files").set(path, { updatedAt: Date.now(), by: "Ana" });
	}
	await waitFor(async () => (await (await fetch(`${base}/workspaces/${ws.id}/snapshot`, { headers: { Authorization: `Bearer ${ana.accessToken}` } })).json()).cards?.length === 3, 8000, "mirror");

	// headless Chrome with a throw-away profile
	const cdpPort = await freePort();
	const profile = join(OUT, "chrome-profile");
	rmSync(profile, { recursive: true, force: true });
	chrome = spawn("/opt/google/chrome/chrome", ["--headless=new", `--remote-debugging-port=${cdpPort}`, `--user-data-dir=${profile}`, "--no-first-run", "--window-size=1400,900", "about:blank"], { stdio: "ignore" });
	let target;
	await waitFor(async () => { target = (await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json()).find(t => t.type === "page"); return !!target; }, 15000, "chrome");
	const cdp = new WebSocket(target.webSocketDebuggerUrl);
	await new Promise(r => cdp.once("open", r));
	let id = 0;
	const pending = new Map();
	cdp.on("message", m => { const j = JSON.parse(String(m)); pending.get(j.id)?.(j); pending.delete(j.id); });
	const send = (method, params = {}) => new Promise(r => { const i = ++id; pending.set(i, r); cdp.send(JSON.stringify({ id: i, method, params })); });
	const ev = async expr => (await send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true })).result?.result?.value;
	const shot = async name => writeFileSync(join(OUT, name), Buffer.from((await send("Page.captureScreenshot", { format: "png" })).result.data, "base64"));

	await send("Page.navigate", { url: base + "/" });
	await waitFor(() => ev(`!!document.querySelector("input[type=email]")`), 10000, "login page");
	check("web viewer is served by the sync server and shows the login page", true);
	const fill = (sel, v) => ev(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set; set.call(el, ${JSON.stringify(v)}); el.dispatchEvent(new Event("input", { bubbles: true })); return true })()`);
	await fill("input[type=email]", "ana@example.com");
	await fill("input[type=password]", "wrong password");
	await ev(`document.querySelector("form").requestSubmit() || true`);
	await waitFor(() => ev(`!!document.querySelector(".login .error")`), 5000, "login error");
	check("wrong password is rejected", true, await ev(`document.querySelector(".login .error").textContent`));
	await fill("input[type=password]", "password-ana");
	await ev(`document.querySelector("form").requestSubmit() || true`);
	await waitFor(() => ev(`document.querySelectorAll(".card-detail").length > 0`), 10000, "cards page");
	const open = await ev(`[...document.querySelectorAll(".card-detail h3")].map(e => e.textContent).sort().join(" | ")`);
	check("Cards page lists the open cards (single workspace opens directly)", open === "Confirm lab equipment budget | Prepare the agenda", open);
	const history = await ev(`[...document.querySelectorAll(".card-detail")].find(c => c.textContent.includes("Confirm lab"))?.querySelectorAll(".history li").length`);
	check("a card shows its recall history", history === 1, `${history} entry`);
	await shot("cards.png");
	await ev(`(() => { const s = document.querySelector("select[aria-label=Status]"); s.value = "closed"; s.dispatchEvent(new Event("change", { bubbles: true })); return true })()`);
	await sleep(200);
	const closed = await ev(`[...document.querySelectorAll(".card-detail h3")].map(e => e.textContent).join(" | ")`);
	check("status filter: closed", closed === "Paint the hall", closed);
	await ev(`(() => { location.hash = document.querySelector(".tabs a:nth-child(2)").getAttribute("href"); return true })()`);
	await waitFor(() => ev(`document.querySelectorAll(".column").length > 0`), 8000, "board");
	const cols = await ev(`[...document.querySelectorAll(".column")].map(c => c.querySelector(".column-head strong").textContent + "=" + [...c.querySelectorAll(".card-title")].map(t => t.textContent).join("/")).join(" ; ")`);
	check("Boards page renders the preset columns like the plugin (boardEngine)", cols === "Open=Prepare the agenda ; Calling=Confirm lab equipment budget ; Closed=Paint the hall", cols);
	await shot("board-workflow.png");
	await ev(`(() => { [...document.querySelectorAll(".preset-tabs button")].find(b => b.textContent === "Pending topics").click(); return true })()`);
	await sleep(300);
	const pend = await ev(`[...document.querySelectorAll(".column")].map(c => c.querySelector(".column-head strong").textContent + "=" + [...c.querySelectorAll(".card-title")].map(t => t.textContent).join("/")).join(" ; ")`);
	check("Pending topics smart view splits by the latest meeting", pend === "Still to discuss=Prepare the agenda ; Discussed this meeting=Confirm lab equipment budget", pend);
	await shot("board-pending.png");
	// live refresh: a change in a note appears without reloading
	const p = new HocuspocusProvider({ websocketProvider: sock, name: `ws:${ws.id}/Atas/2026-11-26 Meeting.md`, token: ana.accessToken });
	p.attach();
	await waitFor(() => p.isSynced, 5000, "synced");
	p.document.getText("content").insert(p.document.getText("content").length, "\n# Porto\nNew from Obsidian #open-card ^card-live01\n");
	await ev(`(() => { [...document.querySelectorAll(".preset-tabs button")].find(b => b.textContent === "Workflow").click(); return true })()`);
	await waitFor(() => ev(`document.body.textContent.includes("New from Obsidian")`), 12000, "live refresh");
	check("the viewer refreshes by itself when a note changes", true);
	await ev(`(() => { [...document.querySelectorAll(".card-face")].find(b => b.textContent.includes("Confirm lab")).click(); return true })()`);
	await sleep(200);
	check("clicking a board card opens its details with history", await ev(`!!document.querySelector(".drawer .history")`));
	await shot("board-drawer.png");
	sock.destroy();
	cdp.close();
} catch (e) {
	check("web check ran to the end", false, e.message);
} finally {
	chrome?.kill();
	server.kill("SIGTERM");
	await sleep(500);
	rmSync(dataDir, { recursive: true, force: true });
}
console.log(`${results.filter(Boolean).length}/${results.length} checks passed; screenshots in ${OUT}`);
process.exit(results.every(Boolean) ? 0 : 1);
