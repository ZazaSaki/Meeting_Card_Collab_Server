import React, { useEffect, useRef, useState } from "react";
import { api, ApiError, Snapshot, Workspace } from "./api";
import { href, Route } from "./route";
import { CardsPage } from "./CardsPage";
import { BoardsPage } from "./BoardsPage";

const POLL_MS = 5000;

/** Loads the workspace snapshot and keeps it fresh (ETag polling: cheap when nothing changed). */
function useSnapshot(workspaceId: string) {
	const [snap, setSnap] = useState<Snapshot | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [updatedAt, setUpdatedAt] = useState<Date | null>(null);
	const etag = useRef<string | null>(null);

	useEffect(() => {
		let stop = false;
		let timer: number | undefined;
		etag.current = null;
		setSnap(null);
		const load = async () => {
			try {
				const r = await api.snapshot(workspaceId, etag.current);
				if (stop) return;
				if (r.snap) setSnap(r.snap);
				etag.current = r.etag;
				setError(null);
				setUpdatedAt(new Date());
			} catch (e) {
				if (!stop) setError(e instanceof ApiError ? e.message : "Cannot reach the server");
			}
			if (!stop) timer = window.setTimeout(load, document.hidden ? POLL_MS * 4 : POLL_MS);
		};
		void load();
		return () => {
			stop = true;
			window.clearTimeout(timer);
		};
	}, [workspaceId]);
	return { snap, error, updatedAt };
}

export function WorkspaceView({ workspace, route, multiple }: { workspace: Workspace; route: Exclude<Route, { page: "home" }>; multiple: boolean }) {
	const { snap, error, updatedAt } = useSnapshot(workspace.id);
	return (
		<div className="page">
			<header className="topbar">
				<h1>{workspace.name}</h1>
				<span className="badge">{workspace.role}</span>
				<nav className="tabs">
					<a className={route.page === "cards" ? "active" : ""} href={href({ page: "cards", workspaceId: workspace.id })}>Cards</a>
					<a className={route.page === "boards" ? "active" : ""} href={href({ page: "boards", workspaceId: workspace.id, board: null })}>Boards</a>
				</nav>
				<span className="spacer" />
				{error ? <span className="error small">{error}</span> : updatedAt && <span className="muted small" title="Refreshes every few seconds">live · {updatedAt.toLocaleTimeString()}</span>}
				{multiple && <a href="#/">Workspaces</a>}
				<span className="muted">{api.user?.name}</span>
				<button onClick={() => api.logout()}>Log out</button>
			</header>
			{!snap ? (
				<div className="center muted">{error ?? "Loading…"}</div>
			) : route.page === "cards" ? (
				<CardsPage snap={snap} />
			) : (
				<BoardsPage snap={snap} workspaceId={workspace.id} boardPath={route.board} />
			)}
		</div>
	);
}
