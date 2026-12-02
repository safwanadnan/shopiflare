import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { getDb } from "../db.server";
import { messageActivity } from "../services/chat-analytics.server";
import { publishMessage } from "../services/realtime.server";
import { handleWebhook, isConfigured, verifySignature, type WhatsAppEnv } from "../services/whatsapp.server";

const MAX_BODY_BYTES = 1024 * 1024;

// Meta verifies the callback URL once with a GET that must echo hub.challenge.
export const loader = async ({ request, context }: LoaderFunctionArgs) => {
  const env = context.cloudflare.env as WhatsAppEnv;
  const params = new URL(request.url).searchParams;
  const challenge = params.get("hub.challenge") ?? "";
  if (
    !env.WHATSAPP_VERIFY_TOKEN ||
    params.get("hub.mode") !== "subscribe" ||
    params.get("hub.verify_token") !== env.WHATSAPP_VERIFY_TOKEN ||
    !/^[A-Za-z0-9_-]{1,128}$/.test(challenge)
  ) {
    return new Response("Forbidden", { status: 403 });
  }
  return new Response(challenge, { headers: { "Content-Type": "text/plain" } });
};

async function readBounded(request: Request) {
  const reader = request.body?.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (reader) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BODY_BYTES) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const body = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return body.buffer;
}

export const action = async ({ request, context }: ActionFunctionArgs) => {
  const env = context.cloudflare.env as WhatsAppEnv;
  if (!isConfigured(env)) return new Response("WhatsApp is not configured", { status: 503 });
  const body = await readBounded(request);
  if (!body) return new Response("Payload too large", { status: 413 });
  // Verify before parsing: unsigned bodies are never read.
  if (!(await verifySignature(env.META_APP_SECRET!, body, request.headers.get("X-Hub-Signature-256")))) {
    return new Response("Invalid signature", { status: 401 });
  }

  let payload: unknown;
  try {
    payload = JSON.parse(new TextDecoder().decode(body));
  } catch {
    return new Response("Invalid JSON", { status: 400 });
  }
  // On failure Meta retries; storage is idempotent on the WhatsApp message ID.
  const changed = await handleWebhook(getDb(env), payload);
  const db = getDb(env);
  context.cloudflare.ctx.waitUntil(Promise.all(changed.flatMap(({ shop, message }) => [publishMessage(env, shop, message), messageActivity(env, db, shop, message)])));
  return new Response(null, { status: 200 });
};
