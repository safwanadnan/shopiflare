import type { BentoCard, Card } from "./analytics";

// Every chart in the app, as ShopifyQL over our standard App Events. Metric names come from Shopify's
// standard event registry: https://shopify.dev/docs/apps/build/app-events/analytics/standard-event-registry

const live = "channel = 'live_chat'";
const whatsapp = "channel = 'whatsapp'";

export const LIVE_CHAT_GLANCE: Card[] = [
  { heading: "Chats started", query: { show: ["tickets_created"], where: live } },
  { heading: "Chats answered", query: { show: ["first_responses_sent"], where: live } },
];

export const LIVE_CHAT_BENTO: BentoCard[] = [
  { span: 6, heading: "Chats started and answered", query: { show: ["tickets_created", "first_responses_sent"], where: live } },
  { span: 3, heading: "Time to first reply", description: "Chats by how long the first reply took",
    query: { show: ["first_responses_sent"], where: live, groupBy: "response_time_bucket", visualize: "first_responses_sent TYPE bar" } },
  { span: 3, heading: "Chats by channel", description: "Live chat compared with WhatsApp",
    query: { show: ["tickets_created"], groupBy: "channel", visualize: "tickets_created TYPE donut" } },
];

export const WHATSAPP_GLANCE: Card[] = [
  { heading: "Conversations", query: { show: ["tickets_created"], where: whatsapp } },
  { heading: "Replies sent", query: { show: ["whatsapp_messages_sent"] } },
  { heading: "Delivered", query: { show: ["whatsapp_messages_delivered"] } },
  { heading: "Read", query: { show: ["whatsapp_messages_read"] } },
];

export const WHATSAPP_BENTO: BentoCard[] = [
  { span: 6, heading: "Replies sent, delivered and read", query: { show: ["whatsapp_messages_sent", "whatsapp_messages_delivered", "whatsapp_messages_read"] } },
  { span: 2, heading: "New conversations", query: { show: ["tickets_created"], where: whatsapp } },
  { span: 2, heading: "Conversations answered", query: { show: ["first_responses_sent"], where: whatsapp } },
  { span: 2, heading: "Failed replies", query: { show: ["whatsapp_messages_failed"] } },
  { span: 3, heading: "Time to first reply", description: "Conversations by how long the first reply took",
    query: { show: ["first_responses_sent"], where: whatsapp, groupBy: "response_time_bucket", visualize: "first_responses_sent TYPE bar" } },
  { span: 3, heading: "Why replies failed", query: { show: ["whatsapp_messages_failed"], groupBy: "failure_reason", visualize: "whatsapp_messages_failed TYPE bar" } },
];

export const EMAIL_GLANCE: Card[] = [
  { heading: "Emails sent", query: { show: ["emails_sent"] } },
  { heading: "Opens", query: { show: ["emails_opened"] } },
  { heading: "Clicks", query: { show: ["email_clicks"] } },
  { heading: "Orders from email", query: { show: ["attributed_conversions"], where: "channel = 'email'" } },
];

export const EMAIL_BENTO: BentoCard[] = [
  { span: 6, heading: "Email engagement", query: { show: ["emails_sent", "emails_delivered", "emails_opened", "email_clicks"] } },
  { span: 2, heading: "Orders from email", query: { show: ["attributed_conversions"], where: "channel = 'email'" } },
  { span: 2, heading: "Bounces", query: { show: ["emails_bounced"] } },
  { span: 2, heading: "Unsubscribes", query: { show: ["email_unsubscribes"] } },
  { span: 3, heading: "Bounces by type", query: { show: ["emails_bounced"], groupBy: "recipient_status", visualize: "emails_bounced TYPE donut" } },
  { span: 3, heading: "Most clicked sites", query: { show: ["email_clicks"], groupBy: "link_domain", limit: 10, visualize: "email_clicks TYPE bar" } },
  { span: 6, heading: "Spam complaints", query: { show: ["emails_marked_spam"] } },
];

export const HOME_GLANCE: Card[] = [
  { heading: "Conversations", query: { show: ["tickets_created"] } },
  { heading: "WhatsApp replies", query: { show: ["whatsapp_messages_sent"] } },
  { heading: "Emails sent", query: { show: ["emails_sent"] } },
  { heading: "Orders from email", query: { show: ["attributed_conversions"], where: "channel = 'email'" } },
];

export const HOME_BENTO: BentoCard[] = [
  { span: 6, heading: "Conversations across live chat and WhatsApp", query: { show: ["tickets_created", "first_responses_sent"] } },
  { span: 3, heading: "Conversations by channel", query: { show: ["tickets_created"], groupBy: "channel", visualize: "tickets_created TYPE donut" } },
  { span: 3, heading: "Time to first reply", query: { show: ["first_responses_sent"], groupBy: "response_time_bucket", visualize: "first_responses_sent TYPE bar" } },
  { span: 4, heading: "Email engagement", query: { show: ["emails_sent", "emails_opened", "email_clicks"] } },
  { span: 2, heading: "Orders from email", query: { show: ["attributed_conversions"], where: "channel = 'email'" } },
  { span: 6, heading: "WhatsApp replies", query: { show: ["whatsapp_messages_sent", "whatsapp_messages_delivered", "whatsapp_messages_read"] } },
];
