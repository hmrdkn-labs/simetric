import { viewerGate } from "./auth";
import type { Env } from "./env";
import { runHourly } from "./hourly";
import { renderPage } from "./page";
import { handleSample } from "./samples";
import { handleSeries } from "./series";
import { text } from "./util";

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const { pathname } = new URL(request.url);

    if (pathname === "/v1/samples") return handleSample(request, env);

    const viewer = pathname === "/" || pathname === "/api" || pathname.startsWith("/api/");
    if (!viewer) return text(404, "not found\n");

    const refused = await viewerGate(request, env);
    if (refused) return refused;
    if (request.method !== "GET" && request.method !== "HEAD") return text(405, "method not allowed\n", { allow: "GET, HEAD" });

    if (pathname === "/") return renderPage();
    if (pathname === "/api/series") return handleSeries(request, env);
    return text(404, "not found\n");
  },

  async scheduled(_controller: ScheduledController, env: Env): Promise<void> {
    await runHourly(env, Date.now());
  },
} satisfies ExportedHandler<Env>;
