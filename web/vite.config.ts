import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { resolve } from "node:path";

// The viewer imports the plugin's pure modules (src/core, src/types.ts) through these aliases,
// so cards and boards are computed exactly like in Obsidian.
export default defineConfig({
	root: __dirname,
	base: "./",
	plugins: [react()],
	resolve: {
		alias: {
			"@core": resolve(__dirname, "../shared/core"),
			"@mc-types": resolve(__dirname, "../shared/types.ts"),
		},
	},
	build: { outDir: "dist", emptyOutDir: true, target: "es2020", sourcemap: false },
	server: {
		fs: { allow: [resolve(__dirname, "..")] },
		proxy: Object.fromEntries(["/auth", "/me", "/workspaces", "/invites", "/health"].map(p => [p, "http://127.0.0.1:8787"])),
	},
});
