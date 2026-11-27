import React, { useMemo, useState } from "react";
import { cardMatches } from "@core/boardView";
import type { CardNode } from "@mc-types";
import type { Snapshot } from "./api";
import { CardDetail, pathLabel } from "./CardView";

type StatusFilter = "open" | "closed" | "all";

export function CardsPage({ snap }: { snap: Snapshot }) {
	const [status, setStatus] = useState<StatusFilter>("open");
	const [tag, setTag] = useState("");
	const [heading, setHeading] = useState("");
	const [query, setQuery] = useState("");
	const [sort, setSort] = useState<"updated" | "path">("updated");

	const allTags = useMemo(() => [...new Set(snap.cards.flatMap(c => c.tags))].sort(), [snap]);
	const headings = useMemo(() => {
		const set = new Map<string, string>();
		for (const c of snap.cards) {
			const segs = c.hierarchy.segments;
			for (let i = 1; i <= Math.min(2, segs.length); i++) {
				const slug = c.hierarchy.slug.split("/").slice(0, i).join("/");
				set.set(slug, segs.slice(0, i).map(s => s.text).join(" › "));
			}
		}
		return [...set].sort((a, b) => a[1].localeCompare(b[1]));
	}, [snap]);

	const cards = useMemo(() => {
		const q = query.trim().toLowerCase();
		const list = snap.cards.filter(c =>
			(status === "all" || c.status === status) &&
			(!tag || c.tags.includes(tag)) &&
			(!heading || c.hierarchy.slug === heading || c.hierarchy.slug.startsWith(heading + "/")) &&
			(!q || cardMatches(c, q)),
		);
		const cmp = sort === "updated"
			? (a: CardNode, b: CardNode) => (b.lastUpdated ?? "").localeCompare(a.lastUpdated ?? "") || a.title.localeCompare(b.title)
			: (a: CardNode, b: CardNode) => pathLabel(a).localeCompare(pathLabel(b)) || a.title.localeCompare(b.title);
		return list.sort(cmp);
	}, [snap, status, tag, heading, query, sort]);

	const counts = { open: snap.cards.filter(c => c.status === "open").length, closed: snap.cards.filter(c => c.status === "closed").length };

	return (
		<div className="cards-page">
			<div className="filters">
				<input type="search" placeholder="Search cards… (#tag)" value={query} onChange={e => setQuery(e.target.value)} />
				<select value={status} onChange={e => setStatus(e.target.value as StatusFilter)} aria-label="Status">
					<option value="open">Open ({counts.open})</option>
					<option value="closed">Closed ({counts.closed})</option>
					<option value="all">All ({snap.cards.length})</option>
				</select>
				<select value={tag} onChange={e => setTag(e.target.value)} aria-label="Tag">
					<option value="">Any tag</option>
					{allTags.map(t => <option key={t} value={t}>{t}</option>)}
				</select>
				<select value={heading} onChange={e => setHeading(e.target.value)} aria-label="Heading">
					<option value="">Any heading</option>
					{headings.map(([slug, label]) => <option key={slug} value={slug}>{label}</option>)}
				</select>
				<select value={sort} onChange={e => setSort(e.target.value as "updated" | "path")} aria-label="Sort">
					<option value="updated">Recently updated</option>
					<option value="path">By heading</option>
				</select>
				<span className="muted small">{cards.length} card{cards.length === 1 ? "" : "s"}</span>
			</div>
			{snap.duplicates.length > 0 && <p className="warn small">{snap.duplicates.length} card id(s) are used twice; the earliest meeting keeps the id.</p>}
			{cards.length === 0 ? <p className="muted center-text">No cards match.</p> : (
				<div className="card-list">{cards.map(c => <CardDetail key={c.id} card={c} />)}</div>
			)}
		</div>
	);
}
