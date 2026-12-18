import { CloseButton, TextInput } from "@mantine/core";
import { Search } from "lucide-react";
import type { MeetingItem } from "../../meetings/types.ts";
import { ITEM_WINDOWS, companyChoices, filterItems, filterSummary, itemsByMeeting, parseWindow, type ItemWindow, windowCounts } from "../meetings-model.ts";

const WINDOW_KEY = "dave.meetings.window";
export const savedWindow = (): ItemWindow => { try { return parseWindow(window.localStorage.getItem(WINDOW_KEY)); } catch { return "week"; } };
/** UI preference only: the last chosen time window survives restarts. */
export const saveWindow = (value: ItemWindow): void => { try { window.localStorage.setItem(WINDOW_KEY, value); } catch { /* private mode */ } };

export type ItemFilter = { window: ItemWindow; search: string };

/** What a filtered list shows, plus what the toolbar needs to describe it. */
export function filteredView(items: readonly MeetingItem[], filter: ItemFilter, now: Date) {
  const shown = filterItems(items, filter, now);
  return { shown, meetings: itemsByMeeting(shown), counts: windowCounts(items, filter.search, now), companies: companyChoices(filterItems(items, { window: filter.window, search: "" }, now)) };
}

/** When (today, 7 days, 30 days, all time) and who (company, person or topic). Filters by when the meeting happened. */
export function MeetingFilters({ label, noun, filter, onChange, view }: {
  label: string; noun: [string, string]; filter: ItemFilter; onChange: (next: ItemFilter) => void;
  view: ReturnType<typeof filteredView>;
}) {
  const hidden = view.counts.all - view.shown.length;
  return <div className="mt-filters" role="search" aria-label={label}>
    <div className="mt-filter-row">
      <div className="mt-when" role="group" aria-label="Meetings from">
        {ITEM_WINDOWS.map(w => <button key={w.id} type="button" aria-pressed={filter.window === w.id} onClick={() => onChange({ ...filter, window: w.id })}>
          {w.label}<span className="mt-when-count">{view.counts[w.id]}</span>
        </button>)}
      </div>
      <TextInput className="mt-search" size="sm" aria-label="Company, person or topic" placeholder="Company, person or topic" value={filter.search}
        leftSection={<Search size={15} aria-hidden="true" />}
        rightSection={filter.search ? <CloseButton size="sm" aria-label="Clear search" onClick={() => onChange({ ...filter, search: "" })} /> : null}
        onChange={e => onChange({ ...filter, search: e.currentTarget.value })}
        onKeyDown={e => { if (e.key === "Escape" && filter.search) { e.preventDefault(); onChange({ ...filter, search: "" }); } }} />
    </div>
    {view.companies.length > 0 && <div className="mt-chips" role="group" aria-label="Filter by company or project">
      {view.companies.map(c => { const on = filter.search.trim().toLowerCase() === c.name.toLowerCase(); return <button key={c.name} type="button" className="mt-chip" aria-pressed={on} onClick={() => onChange({ ...filter, search: on ? "" : c.name })}>{c.name}<span className="mt-when-count">{c.count}</span></button>; })}
    </div>}
    <p className="mt-filter-summary" role="status">
      {filterSummary(view.shown.length, view.meetings.length, noun, filter.window, filter.search)}.
      {hidden > 0 && <> {hidden} older {hidden === 1 ? "isn't" : "aren't"} shown. <button type="button" className="mt-link" onClick={() => onChange({ ...filter, window: "all" })}>Show all time</button></>}
    </p>
  </div>;
}
