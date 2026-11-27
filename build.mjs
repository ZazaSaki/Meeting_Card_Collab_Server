// Bundles the server (and the shared pure modules in shared/ it imports) into dist/index.js.
import esbuild from "esbuild";

await esbuild.build({
	entryPoints: ["src/index.ts"],
	bundle: true,
	platform: "node",
	format: "esm",
	target: "node20",
	outfile: "dist/index.js",
	sourcemap: true,
	// native / CJS-heavy deps stay in node_modules
	packages: "external",
	banner: { js: "import { createRequire } from 'module'; const require = createRequire(import.meta.url);" },
	logLevel: "info",
});
