import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig } from "vite";

// The build and the dev server for `cf build`, `cf dev` and `cf deploy`. The Worker itself is
// described in cloudflare.config.ts.
// SIMETRIC_STATE=<dir> keeps the dev server's local data there (bin/screenshots uses it).
const state = process.env.SIMETRIC_STATE;
export default defineConfig({ plugins: [cloudflare(state ? { persistState: { path: state } } : {})] });
