import { createContext, useContext, useState } from "react";
import { DateRangePicker, defaultRange, type DateRange } from "./date-range-picker";

// Analytics read Shopify's own store of our App Events (FROM app_events) through the Analytics UI metric card,
// so we keep no reporting tables of our own. See https://shopify.dev/docs/api/analytics-ui/latest.

export const AppNameContext = createContext("ChatFlow");
export const useAppName = () => useContext(AppNameContext);

// app_name is a string literal inside ShopifyQL; double any single quote.
const literal = (s: string) => `'${s.replaceAll("'", "''")}'`;

type Query = {
  show: string[];
  where?: string;
  groupBy?: string;
  /** Default: a daily line over the last 30 days compared with the 30 before. */
  timeseries?: boolean;
  visualize?: string;
  orderBy?: string;
  limit?: number;
};

export function appEventsQuery(appName: string, q: Query, range: DateRange) {
  const timeseries = q.timeseries ?? !q.groupBy;
  return [
    `FROM app_events SHOW ${q.show.join(", ")}`,
    `WHERE app_name = ${literal(appName)}${q.where ? ` AND ${q.where}` : ""}`,
    q.groupBy ? `GROUP BY ${q.groupBy}` : "",
    timeseries ? "TIMESERIES day WITH TOTALS, PERCENT_CHANGE" : "WITH TOTALS",
    `SINCE ${range.since} UNTIL ${range.until}`,
    timeseries ? "COMPARE TO previous_period" : "",
    timeseries ? "ORDER BY day ASC" : `ORDER BY ${q.orderBy ?? `${q.show[0]} DESC`}`,
    q.limit ? `LIMIT ${q.limit}` : "",
    q.visualize ? `VISUALIZE ${q.visualize}` : timeseries ? `VISUALIZE ${q.show.join(", ")} TYPE line` : "",
  ].filter(Boolean).join("\n");
}

export type Card = { heading: string; query: Query; description?: string };

export function MetricCard({ card, size, range }: { card: Card; size?: "small" | "base"; range: DateRange }) {
  const appName = useAppName();
  return <s-shopifyql-metric-card heading={card.heading} description={card.description} size={size} query={appEventsQuery(appName, card.query, range)} />;
}

/** At-a-glance row for a sub-app's overview, linking to its detailed analytics page. */
export function MetricsAtAGlance({ label, cards, detailsHref }: { label: string; cards: Card[]; detailsHref: string }) {
  const [range, setRange] = useState<DateRange>(defaultRange);
  return (
    <s-section heading="Analytics at a glance" accessibilityLabel={label}>
      <s-button slot="secondary-actions" href={detailsHref}>View analytics</s-button>
      <s-stack gap="base">
        <s-stack direction="inline"><DateRangePicker value={range} onDateRangeSelect={setRange} /></s-stack>
        <s-metrics-bar accessibilityLabel={label}>
          {cards.map((card) => <MetricCard key={card.heading} card={card} range={range} />)}
        </s-metrics-bar>
      </s-stack>
    </s-section>
  );
}

/** Detailed analytics in a bento grid: `span` is how many of 6 columns a card takes. */
export type BentoCard = Card & { span: 2 | 3 | 4 | 6; height?: number };

export function AnalyticsBento({ cards }: { cards: BentoCard[] }) {
  const [range, setRange] = useState<DateRange>(defaultRange);
  return (
    <s-stack gap="base">
      <s-stack direction="inline" justifyContent="space-between" alignItems="center">
        <DateRangePicker value={range} onDateRangeSelect={setRange} />
        <s-text color="subdued">{CHANNEL_NOTE}</s-text>
      </s-stack>
      <s-grid gridTemplateColumns="repeat(6, minmax(0, 1fr))" gap="base">
        {cards.map((card) => (
          <s-grid-item key={card.heading} gridColumn={`span ${card.span}`}>
            {/* The card fills its container's height, or the chart collapses to its minimum. */}
            <s-box blockSize={`${card.height ?? 320}px`}><MetricCard card={card} range={range} /></s-box>
          </s-grid-item>
        ))}
      </s-grid>
    </s-stack>
  );
}

export const CHANNEL_NOTE = "Analytics come from Shopify Analytics and can take a few hours to appear after activity.";
