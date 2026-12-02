import type { ActionFunctionArgs } from "react-router";
import { applyDeliveryEvents } from "../services/email/email.server";
import { verifyPostShibaWebhook, type EmailEnv } from "../services/email/postshiba.server";

// PostShiba delivery events (SendGrid Event Webhook format), signed with the endpoint secret.
export const action = async ({ request, context }: ActionFunctionArgs) => {
  const env = context.cloudflare.env as EmailEnv;
  if (request.method !== "POST") return new Response(null, { status: 405 });
  const events = await verifyPostShibaWebhook(request, env.POSTSHIBA_WEBHOOK_SECRET);
  await applyDeliveryEvents(env, events);
  return new Response(null, { status: 204 });
};
