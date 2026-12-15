// MCP Apps cards (extension io.modelcontextprotocol/ui; D-23). A widget is a ui:// resource holding
// one self-contained HTML document, built from widgets/ by scripts/build-widgets.mjs. A tool shows
// one by naming it in tool()'s `ui` field. The HTML is static and the same for every caller: user
// data reaches it only through the tool results the host hands it. There is one document for
// every card; it picks its view from the result's shape (widgets/model.ts).
import type { McpServer } from "@modelcontextprotocol/server";
import { registerAppResource, RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import { CARDS_HTML } from "./widgets.generated";

export const WIDGETS = {
  cards: { uri: "ui://liftersledger/cards.html", title: "Lifters Ledger", html: CARDS_HTML },
} as const;
export type WidgetId = keyof typeof WIDGETS;

export function registerWidgets(server: McpServer) {
  for (const w of Object.values(WIDGETS)) {
    registerAppResource(server, w.title, w.uri, { description: w.title }, async () => ({
      // The host draws the card's edge, so a card looks like the host's own. The one outside origin
      // is where Claude serves its typeface from; the card itself fetches nothing.
      contents: [{ uri: w.uri, mimeType: RESOURCE_MIME_TYPE, text: w.html, _meta: { ui: { prefersBorder: true, csp: { resourceDomains: ["https://assets.claude.ai"] } } } }],
    }));
  }
}
