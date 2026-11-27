import React, { useMemo, useState } from "react";
import { boardColumns } from "@core/boardView";
import { normalizeColumn } from "@core/boardEngine";
import { PENDING_TOPICS } from "@core/pendingTopics";
import type { BoardColumnRule, CardNode } from "@mc-types";
import type { Snapshot } from "./api";
import { href } from "./route";
import { CardFace, Drawer } from "./CardView";

function ruleLabel(c: BoardColumnRule): string {
	if (c.ruleType === "status") return `status: ${c.ruleValue}`;
	if (c.ruleType === "tag") return [c.ruleValue, ...(c.requiredTags ?? [])].join(" + ");
	return `heading: ${c.ruleValue}`;
}

function boardName(path: string): string {
	return path.slice(path.lastIndexOf("/") + 1).replace(/\.orgboard$/, "");
}

export function BoardsPage({ snap, workspaceId, boardPath }: { snap: Snapshot; workspaceId: string; boardPath: string | null }) {
	const boards = snap.boards;
	const current = boards.find(b => b.path === boardPath) ?? boards[0] ?? null;
	const [presetId, setPresetId] = useState<string | null>(null);
	const [query, setQuery] = useState("");
	const [open, setOpen] = useState<CardNode | null>(null);

	const board = current?.ok ? current.board! : null;
	const preset = board ? board.presets.find(p => p.id === presetId) ?? board.presets.find(p => p.id === board.activePresetId) ?? board.presets[0] : null;
	const fileDate = useMemo(() => {
		const m = new Map(snap.fileDates.map(f => [f.path, f.date]));
		return (p: string) => m.get(p) ?? null;
	}, [snap]);
	const view = useMemo(() => (preset ? boardColumns(snap.cards, preset, snap.fileDates, fileDate, query) : null), [snap, preset, query, fileDate]);
	const smart = preset?.smart === PENDING_TOPICS;

	if (boards.length === 0) {
		return <p className="muted center-text">No .orgboard files in this workspace yet. Create one in Obsidian (command “Create new org board”).</p>;
	}
	return (
		<div className="boards-page">
			<aside className="board-list">
				<h4>Boards</h4>
				{boards.map(b => (
					<a key={b.path} className={b === current ? "active" : ""} href={href({ page: "boards", workspaceId, board: b.path })} onClick={() => setPresetId(null)}>
						{boardName(b.path)}
						{!b.ok && <span className="error small"> (invalid)</span>}
					</a>
				))}
			</aside>
			<section className="board">
				{!current?.ok ? (
					<p className="error">This board file could not be read: {current?.error}</p>
				) : (
					<>
						<div className="board-toolbar">
							<div className="preset-tabs">
								{board!.presets.map(p => (
									<button key={p.id} className={p.id === preset?.id ? "active" : ""} onClick={() => setPresetId(p.id)}>{p.name}</button>
								))}
							</div>
							<span className="spacer" />
							<input type="search" placeholder="Filter cards…" value={query} onChange={e => setQuery(e.target.value)} />
						</div>
						{smart && view?.pending && (
							<p className="muted small">Latest meeting: <strong>{view.pending.latestPath ?? "—"}</strong></p>
						)}
						{preset && view && (
							<div className={`columns layout-${preset.layout}`}>
								{preset.columns.map((col, i) => {
									const cards = view.columns.get(col.id) ?? [];
									const norm = normalizeColumn(col, preset.scopeFilter?.hierarchyPrefix);
									return (
										<div key={col.id} className="column" style={col.color ? { borderTopColor: col.color } : undefined}>
											<div className="column-head">
												<strong>{col.title}</strong> <span className="count">{cards.length}</span>
												<div className="muted small">{smart ? (i === 0 ? "oldest mention first" : "in the latest meeting") : ruleLabel(norm)}</div>
											</div>
											<div className="column-body">
												{cards.map(c => (
													<CardFace
														key={c.id}
														card={c}
														onOpen={() => setOpen(c)}
														note={smart && i === 0 ? `last mentioned ${view.pending?.lastMention.get(c.id) ?? "never"}` : undefined}
													/>
												))}
												{cards.length === 0 && <p className="muted small empty">{smart ? (i === 0 ? "Everything open was discussed 🎉" : "Nothing discussed yet") : "No cards"}</p>}
											</div>
										</div>
									);
								})}
							</div>
						)}
					</>
				)}
			</section>
			<Drawer card={open} onClose={() => setOpen(null)} />
		</div>
	);
}
