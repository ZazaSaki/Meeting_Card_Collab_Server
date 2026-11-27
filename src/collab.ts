// Hocuspocus (Yjs) server: one Y.Doc per synced file plus one tree doc per workspace.
// Auth: the provider token is a JWT access token; membership and role are checked per document,
// viewers get read-only connections. Persistence: SQLite (documents table) + markdown mirror.

import { Hocuspocus } from "@hocuspocus/server";
import { Database } from "@hocuspocus/extension-database";
import * as Y from "yjs";
import { canWrite, parseDocName } from "../shared/collab/protocol";
import { verifyAccess } from "./auth";
import type { Config } from "./config";
import type { Repo } from "./db";
import type { Mirror } from "./mirror";

export interface CollabContext {
	userId: string;
	name: string;
	role: string;
	workspaceId: string;
}

export function createCollab(cfg: Config, repo: Repo, mirror: Mirror, log: (msg: string) => void): Hocuspocus {
	return new Hocuspocus({
		name: "meeting-composer",
		quiet: true,
		debounce: cfg.storeDebounceMs,
		maxDebounce: Math.max(cfg.storeDebounceMs * 5, 10_000),
		extensions: [
			new Database({
				fetch: async ({ documentName }) => repo.loadDoc(documentName),
				store: async ({ documentName, state, document }) => {
					repo.saveDoc(documentName, state);
					try {
						mirror.onStored(documentName, document);
					} catch (e) {
						log(`mirror failed for ${documentName}: ${(e as Error).message}`);
					}
				},
			}),
		],
		async onAuthenticate({ token, documentName, connectionConfig }): Promise<CollabContext> {
			const claims = verifyAccess(cfg, token);
			if (!claims) throw new Error("invalid or expired token");
			const parsed = parseDocName(documentName);
			if (!parsed) throw new Error("invalid document name");
			const role = repo.role(parsed.workspaceId, claims.sub);
			if (!role) throw new Error("not a member of this workspace");
			if (!canWrite(role)) connectionConfig.readOnly = true;
			return { userId: claims.sub, name: claims.name, role, workspaceId: parsed.workspaceId };
		},
		async beforeHandleMessage({ update }) {
			if (update.byteLength > cfg.maxMessageBytes) throw new Error("message too large");
		},
	});
}

/** Persist every loaded document right now (shutdown). */
export function flushAll(hocuspocus: Hocuspocus, repo: Repo, mirror: Mirror): void {
	for (const [name, doc] of hocuspocus.documents) {
		repo.saveDoc(name, Y.encodeStateAsUpdate(doc));
		mirror.onStored(name, doc);
	}
}
