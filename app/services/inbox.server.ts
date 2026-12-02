import type { AppDb } from "../db.server";
import { listMessages } from "./chat.server";
import { getContact, listAccounts, replyWindowOpen } from "./whatsapp.server";

// One conversation for the inbox: its latest messages and what the reply box needs to know.
export async function loadThread(db: AppDb, shop: string, conversation: string) {
  const [messages, contact, numbers] = await Promise.all([
    listMessages(db, shop, conversation),
    getContact(db, shop, conversation),
    listAccounts(db, shop),
  ]);
  return {
    messages,
    thread: {
      channel: contact?.channel ?? "web",
      contactName: contact?.name ?? null,
      phone: contact?.externalId ?? null,
      canReply: !contact || replyWindowOpen(contact.lastInboundAt),
      // Which of the store's numbers the customer wrote to, when it has several.
      via: contact ? numbers.find((n) => n.phoneNumberId === contact.accountId)?.displayPhoneNumber ?? "a disconnected number" : null,
      manyNumbers: numbers.length > 1,
    },
  };
}
