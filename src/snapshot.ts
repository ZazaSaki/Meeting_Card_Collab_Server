// Workspace snapshot for the web viewer: the mirrored notes parsed with the plugin's own pure
// modules (shared/core, copied from the plugin), so cards, recall history and boards match what the plugin shows.

import { parseFile } from "../shared/core/cardParser";
import { buildCardIndex, IndexedFile } from "../shared/core/cardIndex";
import { parseBoardFile } from "../shared/core/boardFile";
import { dateFromFileName, formatDate } from "../shared/core/syntax";
import type { CardNode, OrgBoardFileSchema } from "../shared/types";

export interface SnapshotInput {
	path: string;
	text: string;
	mtime: number;
}

export interface WorkspaceSnapshot {
	files: { path: string; size: number; mtime: number }[];
	cards: CardNode[];
	duplicates: CardNode[];
	unassigned: { filePath: string; titleLine: number; title: string }[];
	boards: { path: string; ok: boolean; board?: OrgBoardFileSchema; error?: string }[];
	fileDates: { path: string; date: string | null }[];
}

function basename(path: string): string {
	const name = path.slice(path.lastIndexOf("/") + 1);
	return name.replace(/\.md$/i, "");
}

/** Same idea as Obsidian's getFirstLinkpathDest: exact path, then path without .md, then shortest basename match. */
export function makeLinkResolver(paths: string[]): (linkPath: string, source: string) => string | null {
	const md = paths.filter(p => p.endsWith(".md"));
	const byPath = new Set(md);
	return (linkPath: string, source: string) => {
		if (!linkPath) return source;
		const clean = linkPath.replace(/^\/+/, "");
		if (byPath.has(clean)) return clean;
		if (byPath.has(clean + ".md")) return clean + ".md";
		const dir = source.includes("/") ? source.slice(0, source.lastIndexOf("/") + 1) : "";
		if (byPath.has(dir + clean + ".md")) return dir + clean + ".md";
		const name = basename(clean);
		const hits = md.filter(p => basename(p) === name && (clean.includes("/") ? p.endsWith(clean + ".md") : true));
		hits.sort((a, b) => a.length - b.length || a.localeCompare(b));
		return hits[0] ?? null;
	};
}

export function buildSnapshot(inputs: SnapshotInput[]): WorkspaceSnapshot {
	const notes = inputs.filter(f => f.path.endsWith(".md"));
	const indexed: IndexedFile[] = notes.map(f => ({
		parsed: parseFile(f.text, f.path),
		openedAt: dateFromFileName(basename(f.path)) ?? formatDate(new Date(f.mtime)),
	}));
	const index = buildCardIndex(indexed, makeLinkResolver(inputs.map(f => f.path)));
	const boards = inputs
		.filter(f => f.path.endsWith(".orgboard"))
		.map(f => {
			const r = parseBoardFile(f.text);
			return r.ok ? { path: f.path, ok: true, board: r.board } : { path: f.path, ok: false, error: r.error };
		});
	return {
		files: inputs.map(f => ({ path: f.path, size: Buffer.byteLength(f.text, "utf8"), mtime: f.mtime })),
		cards: [...index.cards.values()],
		duplicates: index.duplicates,
		unassigned: index.unassigned,
		boards,
		fileDates: indexed.map(f => ({ path: f.parsed.path, date: f.openedAt })),
	};
}
