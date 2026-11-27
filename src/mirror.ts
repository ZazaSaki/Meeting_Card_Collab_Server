// Markdown mirror: every stored document is written as a plain file under
// DATA_DIR/workspaces/<id>/files/<path>, so the web viewer (and backups) can read it with no Yjs.

import { mkdirSync, readdirSync, rmSync, statSync, writeFileSync, readFileSync, existsSync, renameSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import * as Y from "yjs";
import { parseDocName, TEXT_FIELD, TREE_FIELD, TreeEntry } from "../shared/collab/protocol";
import type { Repo } from "./db";

export interface MirrorFile {
	path: string;
	size: number;
	mtime: number;
}

export class Mirror {
	private versions = new Map<string, number>();

	constructor(private dataDir: string, private repo: Repo, private maxDocBytes: number, private log: (msg: string) => void = () => {}) {}

	filesDir(workspaceId: string): string {
		return join(this.dataDir, "workspaces", workspaceId, "files");
	}

	/** Bumped on every mirror change; the web viewer uses it as an ETag. */
	version(workspaceId: string): number {
		return this.versions.get(workspaceId) ?? 0;
	}

	private bump(workspaceId: string): void {
		this.versions.set(workspaceId, this.version(workspaceId) + 1);
	}

	private target(workspaceId: string, path: string): string | null {
		const root = resolve(this.filesDir(workspaceId));
		const full = resolve(root, path);
		return full.startsWith(root + sep) ? full : null;
	}

	/** Called after Hocuspocus stored a document. */
	onStored(documentName: string, doc: Y.Doc): void {
		const parsed = parseDocName(documentName);
		if (!parsed) return;
		if (parsed.kind === "tree") {
			this.syncTree(parsed.workspaceId, doc);
			return;
		}
		const tree = this.treeEntries(parsed.workspaceId);
		const entry = tree.get(parsed.path);
		if (entry?.deleted) return;
		this.writeFile(parsed.workspaceId, parsed.path, doc.getText(TEXT_FIELD).toString());
	}

	private writeFile(workspaceId: string, path: string, text: string): void {
		const full = this.target(workspaceId, path);
		if (!full) return;
		const bytes = Buffer.byteLength(text, "utf8");
		if (bytes > this.maxDocBytes) {
			this.log(`mirror: ${workspaceId}/${path} is ${bytes} bytes (limit ${this.maxDocBytes}), not mirrored`);
			return;
		}
		if (existsSync(full) && readFileSync(full, "utf8") === text) return;
		mkdirSync(dirname(full), { recursive: true });
		const tmp = full + ".tmp-" + process.pid;
		writeFileSync(tmp, text);
		renameSync(tmp, full);
		this.bump(workspaceId);
	}

	private removeFile(workspaceId: string, path: string): void {
		const full = this.target(workspaceId, path);
		if (full && existsSync(full)) {
			rmSync(full);
			this.bump(workspaceId);
		}
	}

	private treeEntries(workspaceId: string, doc?: Y.Doc): Map<string, TreeEntry> {
		let d = doc;
		if (!d) {
			const state = this.repo.loadDoc(`ws:${workspaceId}::tree`);
			d = new Y.Doc();
			if (state) Y.applyUpdate(d, state);
		}
		const map = d.getMap<TreeEntry>(TREE_FIELD);
		return new Map([...map.entries()]);
	}

	/** Apply the tree: remove deleted files, (re)write live ones that are missing. */
	private syncTree(workspaceId: string, doc: Y.Doc): void {
		for (const [path, entry] of this.treeEntries(workspaceId, doc)) {
			if (entry.deleted) this.removeFile(workspaceId, path);
			else {
				const full = this.target(workspaceId, path);
				if (full && !existsSync(full)) {
					const state = this.repo.loadDoc(`ws:${workspaceId}/${path}`);
					if (state) {
						const d = new Y.Doc();
						Y.applyUpdate(d, state);
						this.writeFile(workspaceId, path, d.getText(TEXT_FIELD).toString());
					}
				}
			}
		}
	}

	/** Regenerate every workspace mirror from the database (on start-up). */
	rebuildAll(): void {
		const workspaces = new Set<string>();
		for (const name of this.repo.docNames("ws:")) {
			const p = parseDocName(name);
			if (p) workspaces.add(p.workspaceId);
		}
		for (const ws of workspaces) {
			const tree = this.treeEntries(ws);
			for (const [path, entry] of tree) {
				if (entry.deleted) {
					this.removeFile(ws, path);
					continue;
				}
				const state = this.repo.loadDoc(`ws:${ws}/${path}`);
				if (!state) continue;
				const d = new Y.Doc();
				Y.applyUpdate(d, state);
				this.writeFile(ws, path, d.getText(TEXT_FIELD).toString());
			}
			this.bump(ws);
		}
	}

	list(workspaceId: string): MirrorFile[] {
		const root = this.filesDir(workspaceId);
		const out: MirrorFile[] = [];
		const walk = (dir: string) => {
			let entries: string[];
			try {
				entries = readdirSync(dir);
			} catch {
				return;
			}
			for (const name of entries) {
				if (name.includes(".tmp-")) continue;
				const full = join(dir, name);
				const st = statSync(full);
				if (st.isDirectory()) walk(full);
				else out.push({ path: relative(root, full).split(sep).join("/"), size: st.size, mtime: st.mtimeMs });
			}
		};
		walk(root);
		return out.sort((a, b) => a.path.localeCompare(b.path));
	}

	read(workspaceId: string, path: string): string | null {
		const full = this.target(workspaceId, path);
		if (!full || !existsSync(full)) return null;
		return readFileSync(full, "utf8");
	}
}
