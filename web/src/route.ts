// Tiny hash router: #/ (workspaces), #/w/<id>/cards, #/w/<id>/boards[/<board path>]

import { useEffect, useState } from "react";

export type Route =
	| { page: "home" }
	| { page: "cards"; workspaceId: string }
	| { page: "boards"; workspaceId: string; board: string | null };

export function parseRoute(hash: string): Route {
	const parts = hash.replace(/^#\/?/, "").split("/").map(decodeURIComponent);
	if (parts[0] === "w" && parts[1]) {
		if (parts[2] === "boards") return { page: "boards", workspaceId: parts[1], board: parts.slice(3).join("/") || null };
		return { page: "cards", workspaceId: parts[1] };
	}
	return { page: "home" };
}

export function href(r: Route): string {
	if (r.page === "home") return "#/";
	if (r.page === "cards") return `#/w/${encodeURIComponent(r.workspaceId)}/cards`;
	return `#/w/${encodeURIComponent(r.workspaceId)}/boards${r.board ? "/" + r.board.split("/").map(encodeURIComponent).join("/") : ""}`;
}

export function useRoute(): Route {
	const [route, setRoute] = useState(() => parseRoute(location.hash));
	useEffect(() => {
		const on = () => setRoute(parseRoute(location.hash));
		window.addEventListener("hashchange", on);
		return () => window.removeEventListener("hashchange", on);
	}, []);
	return route;
}
