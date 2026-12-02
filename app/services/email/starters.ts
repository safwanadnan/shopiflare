import type { Block } from "./render";

let n = 0;
const id = () => `s${++n}`;
const heading = (text: string): Block => ({ id: id(), type: "heading", text, align: "center" });
const text = (t: string, align: "left" | "center" = "left"): Block => ({ id: id(), type: "text", text: t, align });
const button = (label: string): Block => ({ id: id(), type: "button", label, href: "", align: "center" });
const image = (): Block => ({ id: id(), type: "image", src: "", alt: "", href: "" });
const logo = (): Block => ({ id: id(), type: "logo" });
const divider = (): Block => ({ id: id(), type: "divider" });

export type Starter = { key: string; name: string; description: string; subject: string; previewText: string; blocks: Block[] };

export const STARTERS: Starter[] = [
  {
    key: "product-launch",
    name: "New product launch",
    description: "Announce a new product with a hero image and a clear call to action.",
    subject: "Just dropped: meet our newest product",
    previewText: "Be one of the first to get it.",
    blocks: [logo(), image(), heading("Meet our newest arrival"), text("Hi {{ first_name }},\n\nWe've been working on something special and it's finally here. Be one of the first to get it.", "center"), button("Shop the launch")],
  },
  {
    key: "seasonal-sale",
    name: "Seasonal sale",
    description: "Sitewide sale with bold imagery and a discount reminder.",
    subject: "Our seasonal sale starts now",
    previewText: "Save on everything, for a limited time.",
    blocks: [logo(), heading("The seasonal sale is on"), text("Save on everything in store for a limited time. Use code SEASON at checkout.", "center"), image(), button("Shop the sale")],
  },
  {
    key: "newsletter",
    name: "Newsletter",
    description: "Multi-section store update for ongoing customer engagement.",
    subject: "What's new at {{ shop_name }}",
    previewText: "Our latest news, picks and stories.",
    blocks: [logo(), heading("This month at {{ shop_name }}"), text("Hi {{ first_name }},\n\nHere's what we've been up to."), image(), text("Tell your story here: new arrivals, behind the scenes, or tips for your customers."), divider(), image(), text("Add a second story or a featured product."), button("Visit the store")],
  },
  {
    key: "flash-sale",
    name: "Flash sale",
    description: "Short-window promotion that creates urgency.",
    subject: "24 hours only: flash sale",
    previewText: "It ends tomorrow at midnight.",
    blocks: [logo(), heading("Flash sale: 24 hours only"), text("Our biggest discounts, for one day. When it's gone, it's gone.", "center"), button("Shop before it ends")],
  },
  {
    key: "restock",
    name: "Back in stock",
    description: "Tell customers a popular item is available again.",
    subject: "It's back in stock",
    previewText: "Your favourite is available again, while it lasts.",
    blocks: [logo(), image(), heading("It's back"), text("Hi {{ first_name }},\n\nThe item everyone's been asking about is available again. Stock is limited.", "center"), button("Get yours")],
  },
  {
    key: "product-showcase",
    name: "Product showcase",
    description: "Spotlight a single product and why customers love it.",
    subject: "A customer favourite you'll love",
    previewText: "See why everyone is talking about it.",
    blocks: [logo(), image(), heading("A customer favourite"), text("Describe the product, what makes it special, and why customers keep coming back for it.", "center"), button("Shop now")],
  },
];
