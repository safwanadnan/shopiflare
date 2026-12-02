// Email blocks and their HTML. Shared by the editor preview (browser) and sending (Worker).
// PostShiba renders subject/html as Liquid, so merchant text is escaped and only MERGE_TAGS survive as Liquid.

export type Align = "left" | "center" | "right";
export type Block =
  | { id: string; type: "logo" }
  | { id: string; type: "heading"; text: string; align: Align }
  | { id: string; type: "text"; text: string; align: Align }
  | { id: string; type: "image"; src: string; alt: string; href: string }
  | { id: string; type: "button"; label: string; href: string; align: Align }
  | { id: string; type: "divider" }
  | { id: string; type: "spacer"; height: number };
export type BlockType = Block["type"];

export type Brand = {
  logoUrl: string;
  primaryColor: string;
  backgroundColor: string;
  contentColor: string;
  textColor: string;
  font: string;
  buttonRadius: number;
};

export const FONTS = {
  Helvetica: "Helvetica, Arial, sans-serif",
  Georgia: "Georgia, 'Times New Roman', serif",
  Verdana: "Verdana, Geneva, sans-serif",
  "Trebuchet MS": "'Trebuchet MS', Tahoma, sans-serif",
} as const;

export const DEFAULT_BRAND: Brand = {
  logoUrl: "",
  primaryColor: "#111111",
  backgroundColor: "#f4f4f5",
  contentColor: "#ffffff",
  textColor: "#1f2937",
  font: "Helvetica",
  buttonRadius: 6,
};

export const MERGE_TAGS = ["first_name", "last_name", "shop_name"] as const;
const SAMPLE: Record<(typeof MERGE_TAGS)[number], string> = { first_name: "Alex", last_name: "Lee", shop_name: "" };

const MAX_BLOCKS = 60;
const MAX_TEXT = 5000;
const hex = (v: unknown, fallback: string) => (typeof v === "string" && /^#[0-9a-f]{6}$/i.test(v) ? v.toLowerCase() : fallback);
const str = (v: unknown, max = MAX_TEXT) => (typeof v === "string" ? v.slice(0, max) : "");
const align = (v: unknown): Align => (v === "center" || v === "right" ? v : "left");
export const safeUrl = (v: unknown) => {
  const s = str(v, 2000).trim();
  try {
    const u = new URL(s);
    return u.protocol === "https:" || u.protocol === "http:" ? u.href : "";
  } catch {
    return "";
  }
};

export function parseBrand(input: unknown): Brand {
  const b = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  return {
    logoUrl: safeUrl(b.logoUrl),
    primaryColor: hex(b.primaryColor, DEFAULT_BRAND.primaryColor),
    backgroundColor: hex(b.backgroundColor, DEFAULT_BRAND.backgroundColor),
    contentColor: hex(b.contentColor, DEFAULT_BRAND.contentColor),
    textColor: hex(b.textColor, DEFAULT_BRAND.textColor),
    font: typeof b.font === "string" && b.font in FONTS ? b.font : DEFAULT_BRAND.font,
    buttonRadius: Math.min(30, Math.max(0, Math.round(Number(b.buttonRadius) || 0))),
  };
}

/** Validates untrusted block JSON (form posts, stored rows) into the exact shapes above. */
export function parseBlocks(input: unknown): Block[] {
  if (!Array.isArray(input)) return [];
  const out: Block[] = [];
  for (const raw of input.slice(0, MAX_BLOCKS)) {
    if (!raw || typeof raw !== "object") continue;
    const b = raw as Record<string, unknown>;
    const id = str(b.id, 40) || Math.random().toString(36).slice(2, 10);
    switch (b.type) {
      case "logo": case "divider": out.push({ id, type: b.type }); break;
      case "heading": out.push({ id, type: "heading", text: str(b.text, 300), align: align(b.align) }); break;
      case "text": out.push({ id, type: "text", text: str(b.text), align: align(b.align) }); break;
      case "image": out.push({ id, type: "image", src: safeUrl(b.src), alt: str(b.alt, 300), href: safeUrl(b.href) }); break;
      case "button": out.push({ id, type: "button", label: str(b.label, 80), href: safeUrl(b.href), align: align(b.align) }); break;
      case "spacer": out.push({ id, type: "spacer", height: Math.min(120, Math.max(8, Math.round(Number(b.height) || 24))) }); break;
    }
  }
  return out;
}

export function newBlock(type: BlockType): Block {
  const id = Math.random().toString(36).slice(2, 10);
  switch (type) {
    case "logo": case "divider": return { id, type };
    case "heading": return { id, type, text: "Your headline", align: "center" };
    case "text": return { id, type, text: "Hi {{ first_name }},\n\nWrite your message here.", align: "left" };
    case "image": return { id, type, src: "", alt: "", href: "" };
    case "button": return { id, type, label: "Shop now", href: "", align: "center" };
    case "spacer": return { id, type, height: 24 };
  }
}

const html = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
const MERGE = new RegExp(`\\{\\{\\s*(${MERGE_TAGS.join("|")})\\s*\\}\\}`, "g");

type Mode = { kind: "send" } | { kind: "preview"; shopName: string };

/** Escapes text for Liquid: braces become entities except recognised merge tags. */
function liquidSafe(s: string, mode: Mode, escapeHtml: boolean) {
  const parts = s.split(MERGE);
  // split with one capture group alternates: text, tag, text, tag, ...
  return parts.map((part, i) => {
    if (i % 2 === 1) {
      const tag = part as (typeof MERGE_TAGS)[number];
      if (mode.kind === "send") return escapeHtml ? `{{ ${tag} | escape }}` : `{{ ${tag} }}`;
      const value = tag === "shop_name" ? mode.shopName : SAMPLE[tag];
      return escapeHtml ? html(value) : value;
    }
    const escaped = escapeHtml ? html(part) : part;
    return escapeHtml ? escaped.replace(/\{/g, "&#123;").replace(/\}/g, "&#125;").replace(/%/g, "&#37;") : escaped;
  }).join("");
}

/** Subject lines are plain text, not HTML. Liquid tags other than merge tags are stripped. */
export function renderSubject(subject: string, mode: Mode) {
  const text = liquidSafe(subject.replace(/[\r\n]+/g, " ").slice(0, 200), mode, false);
  return mode.kind === "send" ? text.replace(/\{%|%\}/g, "").replace(/\{\{(?!\s*(?:first_name|last_name|shop_name)\s*\}\})/g, "{ {") : text;
}

export type RenderInput = {
  blocks: Block[];
  brand: Brand;
  previewText: string;
  shopName: string;
  shopAddress: string;
  /** Absolute origin for tracking links, e.g. https://shopify.usechatflow.com */
  appUrl: string;
  mode: "send" | "preview";
};

/**
 * Send mode: links point at /e/c/{{ t }}/<index> and the returned `links` holds the targets in that order.
 * `t` is the per-recipient EmailSend id that PostShiba substitutes.
 */
export function renderEmail(input: RenderInput): { html: string; text: string; links: string[] } {
  const { brand, appUrl } = input;
  const mode: Mode = input.mode === "send" ? { kind: "send" } : { kind: "preview", shopName: input.shopName };
  const font = FONTS[brand.font as keyof typeof FONTS] ?? FONTS.Helvetica;
  const links: string[] = [];
  const href = (url: string) => {
    if (!url) return "";
    if (input.mode === "preview") return html(url);
    links.push(url);
    return `${appUrl}/e/c/{{ t }}/${links.length - 1}`;
  };
  const textLines: string[] = [];
  const rows: string[] = [];
  const cell = (content: string, style = "") => `<tr><td style="padding:0 32px;${style}">${content}</td></tr>`;

  for (const b of input.blocks) {
    switch (b.type) {
      case "logo":
        rows.push(cell(brand.logoUrl
          ? `<img src="${html(brand.logoUrl)}" alt="${html(input.shopName)}" width="140" style="display:block;margin:24px auto;max-width:140px;height:auto;border:0">`
          : `<p style="margin:24px 0;text-align:center;font-size:20px;font-weight:700">${html(input.shopName)}</p>`));
        textLines.push(input.shopName);
        break;
      case "heading":
        rows.push(cell(`<h1 style="margin:16px 0;font-size:26px;line-height:1.3;font-weight:700;text-align:${b.align}">${liquidSafe(b.text, mode, true)}</h1>`));
        textLines.push(b.text);
        break;
      case "text":
        rows.push(cell(`<p style="margin:12px 0;font-size:16px;line-height:1.6;text-align:${b.align}">${liquidSafe(b.text, mode, true).replace(/\n/g, "<br>")}</p>`));
        textLines.push(b.text);
        break;
      case "image": {
        if (!b.src) {
          if (input.mode === "preview") rows.push(cell(`<div style="margin:12px 0;height:180px;background:#e5e7eb;border-radius:4px;text-align:center;line-height:180px;color:#6b7280;font-size:14px">Image</div>`));
          break;
        }
        const img = `<img src="${html(b.src)}" alt="${html(b.alt)}" width="536" style="display:block;width:100%;max-width:536px;height:auto;border:0;margin:12px 0">`;
        const link = href(b.href);
        rows.push(cell(link ? `<a href="${link}" target="_blank">${img}</a>` : img));
        break;
      }
      case "button": {
        const link = href(b.href) || (input.mode === "preview" ? "#" : "");
        if (!link) break;
        rows.push(cell(`<table role="presentation" cellpadding="0" cellspacing="0" border="0" align="${b.align}" style="margin:16px ${b.align === "center" ? "auto" : "0"}"><tr><td style="border-radius:${brand.buttonRadius}px;background:${brand.primaryColor}"><a href="${link}" target="_blank" style="display:inline-block;padding:14px 28px;font-family:${font};font-size:16px;font-weight:700;color:#ffffff;text-decoration:none;border-radius:${brand.buttonRadius}px">${liquidSafe(b.label, mode, true)}</a></td></tr></table>`));
        textLines.push(`${b.label}: ${b.href}`);
        break;
      }
      case "divider":
        rows.push(cell(`<hr style="border:0;border-top:1px solid #e5e7eb;margin:20px 0">`));
        textLines.push("---");
        break;
      case "spacer":
        rows.push(`<tr><td style="height:${b.height}px;line-height:${b.height}px;font-size:1px">&nbsp;</td></tr>`);
        break;
    }
  }

  const unsubscribe = input.mode === "send" ? `${appUrl}/e/u/{{ t }}` : "#";
  const pixel = input.mode === "send" ? `<img src="${appUrl}/e/o/{{ t }}" width="1" height="1" alt="" style="display:block;border:0;width:1px;height:1px">` : "";
  const footer = `${html(input.shopName)}${input.shopAddress ? `<br>${html(input.shopAddress)}` : ""}<br><a href="${unsubscribe}" style="color:#6b7280;text-decoration:underline">Unsubscribe</a>`;
  const preheader = liquidSafe(input.previewText.slice(0, 200), mode, true);

  const body = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"></head>
<body style="margin:0;padding:0;background:${brand.backgroundColor}">
<div style="display:none;max-height:0;overflow:hidden;opacity:0">${preheader}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:${brand.backgroundColor}"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:600px;background:${brand.contentColor};color:${brand.textColor};font-family:${font};border-radius:8px">
${rows.join("\n")}
<tr><td style="height:24px">&nbsp;</td></tr>
</table>
<p style="margin:16px 0 0;font-family:${font};font-size:12px;line-height:1.6;color:#6b7280;text-align:center">${footer}</p>
${pixel}
</td></tr></table></body></html>`;

  textLines.push("", input.shopName, input.shopAddress, `Unsubscribe: ${unsubscribe}`);
  const text = textLines.filter((l, i, a) => l !== "" || a[i - 1] !== "").join("\n\n");
  return { html: body, text: input.mode === "send" ? liquidSafe(text, mode, false).replace(/\{%|%\}/g, "") : text, links };
}
