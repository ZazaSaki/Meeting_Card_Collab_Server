import React from "react";
import type { CardNode } from "@mc-types";

export function pathLabel(c: CardNode): string {
	return c.hierarchy.segments.map(s => s.text).join(" › ");
}

function fileName(p: string): string {
	return p.slice(p.lastIndexOf("/") + 1).replace(/\.md$/, "");
}

export function Tags({ card }: { card: CardNode }) {
	return (
		<span className="tags">
			<span className={`status status-${card.status}`}>{card.status}</span>
			{card.tags.map(t => <span key={t} className="tag">{t}</span>)}
		</span>
	);
}

/** Compact face used on boards. */
export function CardFace({ card, onOpen, note }: { card: CardNode; onOpen: () => void; note?: string }) {
	return (
		<button className="card-face" onClick={onOpen}>
			<span className="card-title">{card.title || <em>(untitled)</em>}</span>
			<span className="card-path">{pathLabel(card)}</span>
			<Tags card={card} />
			<span className="muted small">
				{note ?? `${card.recalls.length ? `${card.recalls.length} recall${card.recalls.length > 1 ? "s" : ""} · ` : ""}updated ${card.lastUpdated ?? "?"}`}
			</span>
		</button>
	);
}

/** Full card: description and the chronological recall history. */
export function CardDetail({ card }: { card: CardNode }) {
	return (
		<article className={`card-detail ${card.status}`}>
			<header>
				<h3>{card.title || <em>(untitled)</em>}</h3>
				<Tags card={card} />
			</header>
			<p className="card-path">{pathLabel(card)}</p>
			<p className="muted small">
				Opened in <strong>{fileName(card.filePath)}</strong>
				{card.openedAt ? ` (${card.openedAt})` : ""} · <code>^{card.id}</code>
				{card.duplicateOf ? <span className="error"> · duplicate id (first used in {fileName(card.duplicateOf)})</span> : null}
			</p>
			{card.description.trim() && <pre className="desc">{card.description}</pre>}
			{card.recalls.length > 0 && (
				<section className="history">
					<h4>History</h4>
					<ol>
						{card.recalls.map((r, i) => (
							<li key={i} className={r.closes ? "closes" : ""}>
								<div className="muted small">
									{r.timestamp ?? "no date"} · {fileName(r.sourceFilePath)}
									{r.closes && <span className="status status-closed">closed here</span>}
								</div>
								{r.content.trim() && <pre className="desc">{r.content}</pre>}
							</li>
						))}
					</ol>
				</section>
			)}
		</article>
	);
}

export function Drawer({ card, onClose }: { card: CardNode | null; onClose: () => void }) {
	if (!card) return null;
	return (
		<div className="drawer-backdrop" onClick={onClose}>
			<aside className="drawer" onClick={e => e.stopPropagation()}>
				<button className="close" onClick={onClose} aria-label="Close">×</button>
				<CardDetail card={card} />
			</aside>
		</div>
	);
}
