import { useId, useState } from "react";

// Your DateRangePicker, rebuilt on Polaris web components (the app doesn't load Polaris React):
// presets on the left, Since/Until and a two-month range calendar on the right, Cancel/Apply below.

export type DateRange = { since: string; until: string; title: string }; // YYYY-MM-DD, inclusive

const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const daysAgo = (n: number) => {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - n);
  return iso(d);
};

export function presetRanges(): DateRange[] {
  return [
    { title: "Today", since: daysAgo(0), until: daysAgo(0) },
    { title: "Yesterday", since: daysAgo(1), until: daysAgo(1) },
    { title: "Last 7 days", since: daysAgo(7), until: daysAgo(1) },
    { title: "Last 30 days", since: daysAgo(30), until: daysAgo(1) },
    { title: "Last 90 days", since: daysAgo(90), until: daysAgo(1) },
    { title: "Last 365 days", since: daysAgo(365), until: daysAgo(1) },
  ];
}

export const defaultRange = () => presetRanges()[3];

const value = (e: Event | React.SyntheticEvent) => (e.currentTarget as unknown as { value: string; values?: string[] }) ;

export function DateRangePicker({ value: applied, onDateRangeSelect }: { value: DateRange; onDateRangeSelect: (range: DateRange) => void }) {
  const id = useId().replace(/:/g, "");
  const popoverId = `${id}-popover`;
  const ranges = presetRanges();
  const [draft, setDraft] = useState<DateRange>(applied);
  const titles = [...ranges.map((r) => r.title), "Custom"];

  const pickPreset = (title: string) => setDraft(ranges.find((r) => r.title === title) ?? { ...draft, title: "Custom" });
  const pickDates = (raw: string) => {
    const [since, until = since] = raw.split("--").map((s) => s.trim());
    if (/^\d{4}-\d{2}-\d{2}$/.test(since) && /^\d{4}-\d{2}-\d{2}$/.test(until)) {
      setDraft({ since, until, title: ranges.find((r) => r.since === since && r.until === until)?.title ?? "Custom" });
    }
  };

  return (
    <>
      <s-button icon="calendar" commandFor={popoverId} onClick={() => setDraft(applied)}>{applied.title === "Custom" ? `${applied.since} – ${applied.until}` : applied.title}</s-button>
      <s-popover id={popoverId}>
        <s-box padding="base">
          <s-stack gap="base">
            <s-grid gridTemplateColumns="@container (inline-size <= 560px) 1fr, max-content 1fr" gap="base">
              <s-box minInlineSize="140px">
                <s-choice-list label="Date range" labelAccessibilityVisibility="exclusive" values={[draft.title]} onInput={(e) => pickPreset(value(e).values?.[0] ?? "Custom")}>
                  {titles.map((title) => <s-choice key={title} value={title} selected={draft.title === title}>{title}</s-choice>)}
                </s-choice-list>
              </s-box>
              <s-stack gap="base">
                <s-grid gridTemplateColumns="1fr auto 1fr" gap="small-200" alignItems="end">
                  <s-text-field label="Since" value={draft.since} readOnly />
                  <s-box paddingBlockEnd="small-200"><s-icon type="arrow-right" tone="neutral" /></s-box>
                  <s-text-field label="Until" value={draft.until} readOnly />
                </s-grid>
                <s-date-picker type="range" visibleMonths="2" value={`${draft.since}--${draft.until}`} view={draft.since.slice(0, 7)}
                  disallow={`${daysAgo(-1)}--`} onInput={(e) => pickDates(value(e).value)} />
              </s-stack>
            </s-grid>
            <s-divider />
            <s-stack direction="inline" justifyContent="end" gap="small-200">
              <s-button commandFor={popoverId} command="--hide" onClick={() => setDraft(applied)}>Cancel</s-button>
              <s-button variant="primary" commandFor={popoverId} command="--hide" onClick={() => onDateRangeSelect(draft)}>Apply</s-button>
            </s-stack>
          </s-stack>
        </s-box>
      </s-popover>
    </>
  );
}
