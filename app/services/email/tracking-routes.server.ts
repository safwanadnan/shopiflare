import { logger } from "../logger.server";
import { trackClick, trackOpen, unsubscribe } from "./email.server";

// 1x1 transparent GIF.
const PIXEL = Uint8Array.from(atob("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7"), c => c.charCodeAt(0));
const noStore = { "Cache-Control": "no-store, private", "Referrer-Policy": "no-referrer" };

const page = (title: string, body: string, status = 200) => new Response(
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${title}</title>
<style>body{margin:0;font:16px/1.5 system-ui,sans-serif;background:#f4f4f5;color:#1f2937;display:grid;place-items:center;min-height:100vh}main{background:#fff;padding:32px;border-radius:12px;max-width:420px;margin:16px;text-align:center}button{font:inherit;padding:10px 20px;border:0;border-radius:8px;background:#111;color:#fff;cursor:pointer}</style></head>
<body><main>${body}</main></body></html>`,
  { status, headers: { "Content-Type": "text/html; charset=utf-8", "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'", ...noStore } },
);

/** Public email links: /e/o/<token> (open), /e/c/<token>/<n> (click), /e/u/<token> (unsubscribe). */
export async function handleTracking(request: Request, env: Parameters<typeof trackOpen>[0], ctx: ExecutionContext, path: string): Promise<Response | null> {
  const [, , kind, token, index] = path.split("/");
  try {
    if (kind === "o" && request.method === "GET") {
      ctx.waitUntil(trackOpen(env, token).catch(error => logger.error("email.track_open_failed", { error })));
      return new Response(PIXEL, { headers: { "Content-Type": "image/gif", ...noStore } });
    }
    if (kind === "c" && request.method === "GET") {
      const url = await trackClick(env, token, Number(index));
      return url ? new Response(null, { status: 302, headers: { Location: url, ...noStore } }) : page("Link not found", "<p>This link is no longer available.</p>", 404);
    }
    if (kind === "u") {
      // GET only confirms: link scanners prefetch URLs. Mail apps' one-click unsubscribe is a POST (RFC 8058).
      if (request.method === "GET") {
        return page("Unsubscribe", `<h1 style="font-size:20px">Unsubscribe from these emails?</h1><form method="post"><button type="submit">Unsubscribe</button></form>`);
      }
      if (request.method === "POST") {
        const ok = await unsubscribe(env, token);
        return ok ? page("Unsubscribed", `<h1 style="font-size:20px">You're unsubscribed</h1><p>You won't get marketing emails from this store anymore.</p>`)
          : page("Link not found", "<p>This unsubscribe link isn't valid.</p>", 404);
      }
    }
  } catch (error) {
    logger.error("email.tracking_failed", { error, kind });
    return page("Something went wrong", "<p>Please try again in a moment.</p>", 500);
  }
  return null;
}
