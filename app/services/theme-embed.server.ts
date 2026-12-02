// Reads the live theme's ChatFlow embed settings (read_themes) so the app can show them on each load.
// Editing stays in the theme editor: writing theme files needs write_themes, which Shopify restricts.

// Mirrors the schema defaults in extensions/chat-widget/blocks/chat.liquid for settings the merchant never changed.
const DEFAULTS = {
  position: "right",
  color_scheme: "light",
  font_family: "chatflow",
  welcome_message: "Hey, how can we help you today?",
  show_branding: true,
  show_on_mobile: true,
};

export type EmbedStatus =
  | { state: "on" | "off"; themeName: string; settings: Record<string, unknown> }
  | { state: "missing-permission" | "unknown"; themeName?: undefined; settings?: undefined };

type Admin = { graphql: (query: string) => Promise<Response> };
type Block = { type?: string; disabled?: boolean; settings?: Record<string, unknown> };

const QUERY = `#graphql
  query ChatFlowEmbed {
    currentAppInstallation { app { handle } }
    themes(first: 1, roles: [MAIN]) {
      nodes {
        name
        files(filenames: ["config/settings_data.json"]) {
          nodes { body { ... on OnlineStoreThemeFileBodyText { content } } }
        }
      }
    }
  }`;

// The embed's block type is shopify://apps/<app handle>/blocks/chat/<id>; the handle differs per app (dev, production).
export function findEmbed(settingsData: string, appHandle: string): Block | undefined {
  // settings_data.json may start with a generated /* … */ comment.
  const data = JSON.parse(settingsData.replace(/^\s*\/\*[\s\S]*?\*\//, ""));
  const blocks: Block[] = Object.values(data?.current?.blocks ?? {});
  return blocks.find((b) => b.type?.startsWith(`shopify://apps/${appHandle}/blocks/chat/`));
}

export async function getEmbedStatus(admin: Admin): Promise<EmbedStatus> {
  try {
    const response = await admin.graphql(QUERY);
    const json = (await response.json()) as {
      data?: { currentAppInstallation?: { app: { handle: string } }; themes?: { nodes: { name: string; files: { nodes: { body: { content?: string } }[] } }[] } };
      errors?: unknown;
    };
    const theme = json.data?.themes?.nodes[0];
    if (!theme) return { state: json.errors ? "missing-permission" : "unknown" };
    const content = theme.files.nodes[0]?.body.content;
    const handle = json.data?.currentAppInstallation?.app.handle;
    const block = content && handle ? findEmbed(content, handle) : undefined;
    return {
      state: block && !block.disabled ? "on" : "off",
      themeName: theme.name,
      settings: { ...DEFAULTS, ...block?.settings },
    };
  } catch {
    // A store that hasn't approved read_themes yet makes the SDK throw on the access error.
    return { state: "missing-permission" };
  }
}
