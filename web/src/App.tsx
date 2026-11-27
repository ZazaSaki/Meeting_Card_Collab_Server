import React, { useEffect, useState } from "react";
import { api, ApiError, Workspace } from "./api";
import { href, useRoute } from "./route";
import { Login } from "./Login";
import { WorkspaceView } from "./WorkspaceView";

export function App() {
	const [loggedIn, setLoggedIn] = useState(api.loggedIn);
	const [workspaces, setWorkspaces] = useState<Workspace[] | null>(null);
	const [error, setError] = useState<string | null>(null);
	const route = useRoute();

	useEffect(() => {
		api.onLogout = () => {
			setLoggedIn(false);
			setWorkspaces(null);
		};
	}, []);

	useEffect(() => {
		if (!loggedIn) return;
		api.me().then(
			me => {
				setWorkspaces(me.workspaces);
				if (route.page === "home" && me.workspaces.length === 1) location.hash = href({ page: "cards", workspaceId: me.workspaces[0].id });
			},
			e => setError(e instanceof ApiError ? e.message : String(e)),
		);
	}, [loggedIn]);

	if (!loggedIn) return <Login onDone={() => setLoggedIn(true)} />;
	if (error) return <div className="center"><p className="error">{error}</p><button onClick={() => api.logout()}>Log out</button></div>;
	if (!workspaces) return <div className="center muted">Loading…</div>;

	if (route.page === "home") {
		return (
			<div className="page narrow">
				<header className="topbar">
					<h1>Meeting Composer</h1>
					<span className="spacer" />
					<span className="muted">{api.user?.name}</span>
					<button onClick={() => api.logout()}>Log out</button>
				</header>
				<h2>Workspaces</h2>
				{workspaces.length === 0 && <p className="muted">You are not a member of any workspace yet. Ask a workspace owner for an invite code and join from the Obsidian plugin settings.</p>}
				<ul className="ws-list">
					{workspaces.map(w => (
						<li key={w.id}>
							<a href={href({ page: "cards", workspaceId: w.id })}>{w.name}</a> <span className="badge">{w.role}</span>
						</li>
					))}
				</ul>
			</div>
		);
	}
	const ws = workspaces.find(w => w.id === route.workspaceId);
	if (!ws) return <div className="center"><p>Workspace not found.</p><a href="#/">Back</a></div>;
	return <WorkspaceView workspace={ws} route={route} multiple={workspaces.length > 1} />;
}
