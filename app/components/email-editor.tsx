import { useEffect, useMemo, useRef, useState } from "react";
import { newBlock, renderEmail, type Block, type BlockType, type Brand } from "../services/email/render";

const BLOCK_LABELS: Record<BlockType, string> = {
  logo: "Logo",
  heading: "Heading",
  text: "Text",
  image: "Image",
  button: "Button",
  divider: "Divider",
  spacer: "Spacer",
};

type Props = {
  /** Form field name that receives the blocks as JSON. */
  name: string;
  initialBlocks: Block[];
  previewText: string;
  brand: Brand;
  shopName: string;
  shopAddress: string;
};

// React 18 only forwards native events it knows to custom elements; `input` is one of them.
const value = (e: Event | React.SyntheticEvent) => (e.currentTarget as unknown as { value: string }).value;

function BlockFields({ block, onChange }: { block: Block; onChange: (next: Block) => void }) {
  const alignSelect = "align" in block && (
    <s-select label="Alignment" value={block.align} onInput={(e) => onChange({ ...block, align: value(e) as typeof block.align })}>
      <s-option value="left">Left</s-option>
      <s-option value="center">Center</s-option>
      <s-option value="right">Right</s-option>
    </s-select>
  );
  switch (block.type) {
    case "logo":
      return <s-text color="subdued">Shows your logo from Brand and styling, or your store name.</s-text>;
    case "divider":
      return <s-text color="subdued">A thin line between sections.</s-text>;
    case "heading":
      return (
        <s-stack gap="small-200">
          <s-text-field label="Heading" value={block.text} maxLength={300} onInput={(e) => onChange({ ...block, text: value(e) })} />
          {alignSelect}
        </s-stack>
      );
    case "text":
      return (
        <s-stack gap="small-200">
          <s-text-area label="Text" rows={5} value={block.text} maxLength={5000} details="Use {{ first_name }}, {{ last_name }} or {{ shop_name }} to personalize." onInput={(e) => onChange({ ...block, text: value(e) })} />
          {alignSelect}
        </s-stack>
      );
    case "image":
      return (
        <s-stack gap="small-200">
          <s-url-field label="Image URL" value={block.src} placeholder="https://cdn.shopify.com/..." details="Copy an image link from Content > Files in your Shopify admin." onInput={(e) => onChange({ ...block, src: value(e) })} />
          <s-text-field label="Alt text" value={block.alt} onInput={(e) => onChange({ ...block, alt: value(e) })} />
          <s-url-field label="Link (optional)" value={block.href} onInput={(e) => onChange({ ...block, href: value(e) })} />
        </s-stack>
      );
    case "button":
      return (
        <s-stack gap="small-200">
          <s-text-field label="Button text" value={block.label} maxLength={80} onInput={(e) => onChange({ ...block, label: value(e) })} />
          <s-url-field label="Link" value={block.href} placeholder="https://your-store.com/collections/sale" onInput={(e) => onChange({ ...block, href: value(e) })} />
          {alignSelect}
        </s-stack>
      );
    case "spacer":
      return <s-number-field label="Height" suffix="px" min={8} max={120} value={String(block.height)} onInput={(e) => onChange({ ...block, height: Number(value(e)) || 24 })} />;
  }
}

export function EmailEditor({ name, initialBlocks, previewText, brand, shopName, shopAddress }: Props) {
  const [blocks, setBlocks] = useState<Block[]>(initialBlocks);
  const [selected, setSelected] = useState<string | null>(initialBlocks[0]?.id ?? null);
  const [adding, setAdding] = useState<BlockType>("text");

  const preview = useMemo(
    () => renderEmail({ blocks, brand, previewText, shopName, shopAddress, appUrl: "", mode: "preview" }).html,
    [blocks, brand, previewText, shopName, shopAddress],
  );

  const update = (id: string, next: Block) => setBlocks((all) => all.map((b) => (b.id === id ? next : b)));
  const move = (index: number, by: number) =>
    setBlocks((all) => {
      const next = [...all];
      const [item] = next.splice(index, 1);
      next.splice(Math.max(0, Math.min(next.length, index + by)), 0, item);
      return next;
    });
  const add = () => {
    const block = newBlock(adding);
    setBlocks((all) => [...all, block]);
    setSelected(block.id);
  };

  return (
    <s-grid gridTemplateColumns="minmax(280px, 2fr) 3fr" gap="base">
      <input type="hidden" name={name} value={JSON.stringify(blocks)} />
      <s-stack gap="small-200">
        {blocks.length === 0 && <s-text color="subdued">This email is empty. Add a block to start.</s-text>}
        {blocks.map((block, i) => (
          <s-box key={block.id} padding="small-200" border="base" borderRadius="base" background={selected === block.id ? "subdued" : "base"}>
            <s-stack gap="small-200">
              <s-stack direction="inline" justifyContent="space-between" alignItems="center">
                <s-clickable onClick={() => setSelected(selected === block.id ? null : block.id)} accessibilityLabel={`Edit ${BLOCK_LABELS[block.type]} block`}>
                  <s-text type="strong">{BLOCK_LABELS[block.type]}</s-text>
                </s-clickable>
                <s-stack direction="inline" gap="small-100">
                  <s-button variant="tertiary" icon="arrow-up" accessibilityLabel="Move up" disabled={i === 0} onClick={() => move(i, -1)} />
                  <s-button variant="tertiary" icon="arrow-down" accessibilityLabel="Move down" disabled={i === blocks.length - 1} onClick={() => move(i, 1)} />
                  <s-button variant="tertiary" tone="critical" icon="delete" accessibilityLabel="Remove block" onClick={() => setBlocks((all) => all.filter((b) => b.id !== block.id))} />
                </s-stack>
              </s-stack>
              {selected === block.id && <BlockFields block={block} onChange={(next) => update(block.id, next)} />}
            </s-stack>
          </s-box>
        ))}
        <s-stack direction="inline" gap="small-200" alignItems="end">
          <s-select label="Add a block" value={adding} onInput={(e) => setAdding(value(e) as BlockType)}>
            {(Object.keys(BLOCK_LABELS) as BlockType[]).map((type) => <s-option key={type} value={type}>{BLOCK_LABELS[type]}</s-option>)}
          </s-select>
          <s-button icon="plus" onClick={add}>Add</s-button>
        </s-stack>
      </s-stack>
      <EmailPreview html={preview} height={720} />
    </s-grid>
  );
}

/**
 * Renders email HTML in a shadow root so its styles stay isolated. An about:srcdoc iframe would inherit the
 * embedded app's frame-ancestors policy and be blocked. The HTML comes from renderEmail, which escapes merchant text.
 */
export function EmailPreview({ html, height }: { html: string; height: number }) {
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const root = el.shadowRoot ?? el.attachShadow({ mode: "open" });
    const body = /<body[^>]*style="([^"]*)"[^>]*>([\s\S]*)<\/body>/i.exec(html);
    root.innerHTML = `<div style="${body?.[1] ?? ""}">${body?.[2] ?? html}</div>`;
  }, [html]);
  return (
    <s-box border="base" borderRadius="base" overflow="hidden">
      <div ref={host} role="img" aria-label="Email preview" style={{ height, overflowY: "auto" }} />
    </s-box>
  );
}

/** Name, subject and preview text, shared by the template and campaign editors. */
export function ContentFields({ name, subject, previewText, onPreviewText, nameLabel }: { name: string; subject: string; previewText: string; onPreviewText: (v: string) => void; nameLabel: string }) {
  return (
    <s-stack gap="base">
      <s-text-field name="name" label={nameLabel} defaultValue={name} maxLength={120} />
      <s-text-field name="subject" label="Subject line" defaultValue={subject} maxLength={200} details="Personalize with {{ first_name }} or {{ shop_name }}." />
      <s-text-field name="previewText" label="Preview text" defaultValue={previewText} maxLength={200} details="Shown after the subject line in most inboxes." onInput={(e) => onPreviewText(value(e))} />
    </s-stack>
  );
}

/** s-button can't carry name/value, so submit the form's fields plus an intent. */
export function submitIntent(fetcher: { submit: (data: FormData, opts: { method: "post" }) => unknown }, formId: string, intent: string, extra: Record<string, string> = {}) {
  const form = document.getElementById(formId) as HTMLFormElement | null;
  if (!form) return;
  const data = new FormData(form);
  data.set("intent", intent);
  for (const [k, v] of Object.entries(extra)) data.set(k, v);
  fetcher.submit(data, { method: "post" });
}

export function TemplateCard({ title, body, onSelect }: { title: string; body: string; onSelect: () => void }) {
  return (
    <s-clickable onClick={onSelect} border="base" borderRadius="base" padding="base" accessibilityLabel={`Use ${title}`}>
      <s-stack gap="small-200">
        <s-text type="strong">{title}</s-text>
        <s-text color="subdued">{body}</s-text>
      </s-stack>
    </s-clickable>
  );
}

export const CAMPAIGN_STATUS: Record<string, { tone: "neutral" | "info" | "success" | "critical" | "warning"; label: string }> = {
  draft: { tone: "neutral", label: "Draft" },
  scheduled: { tone: "info", label: "Scheduled" },
  sending: { tone: "warning", label: "Sending" },
  sent: { tone: "success", label: "Sent" },
  failed: { tone: "critical", label: "Failed" },
};
