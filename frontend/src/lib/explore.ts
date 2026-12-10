import type { EventAnalysis } from './api';

/**
 * Translate Explore URL filters to the existing run API vocabulary.
 * Expansion state stays in the browser URL and never triggers a data request.
 *
 * @param params - Current Explore query parameters, including repeated facet values.
 * @returns Backend filters, including custom facets, without UI state or renderer overrides.
 */
export function exploreEventsUrl(params: URLSearchParams): string {
  const query = new URLSearchParams();
  const aliases: Record<string, string> = {
    q: 'search',
    purpose: 'notebook',
    template: 'notebook',
  };
  const uiState = new Set(['selected', 'expanded', 'format']);

  for (const [key, value] of params) {
    const target = aliases[key] ?? key;

    if (!uiState.has(target) && value.trim()) query.append(target, value);
  }

  return `/api/runs/events/?${query}`;
}

/**
 * Build an Explore pagination link without losing filters or expanded-card state.
 *
 * @param params - Current browser query parameters.
 * @param page - One-based event page to display.
 * @returns A React route URL that loads the requested event page.
 */
export function explorePageUrl(params: URLSearchParams, page: number): string {
  const next = new URLSearchParams(params);

  if (page === 1) next.delete('page');
  else next.set('page', String(page));

  return `/explore${next.size ? `?${next}` : ''}`;
}

/** Radix colours for notebook dots; none is the indigo accent or a hazard's red or blue. */
const PURPOSE_COLORS = ['teal', 'amber', 'pink', 'grass', 'plum', 'orange', 'cyan', 'crimson'];

/**
 * Pick a stable Radix colour for a notebook, so the same title has the same dot on every card.
 * The colour only helps scanning: the title is always written next to it.
 *
 * @param title - Notebook title as the API returns it.
 * @returns A Radix colour name whose `-9` step is safe to use for a dot.
 */
export function purposeColor(title: string): string {
  let hash = 0;

  for (const char of title) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;

  return PURPOSE_COLORS[hash % PURPOSE_COLORS.length];
}

/**
 * Produce a DOM ID for a catalog-scoped event, including IDs containing spaces or slashes.
 *
 * @param id - Stable event identifier returned by the API.
 * @returns The event card's anchor, also usable by future marker-selection interactions.
 */
export function eventCardId(id: string): string {
  return `event-${encodeURIComponent(id)}`;
}

/**
 * Separate the location from Django's generated template-and-area titles.
 * Custom titles stay intact; only the known purpose prefix is split into two visual levels.
 *
 * @param analysis - Published analysis with its template purpose and existing display title.
 * @returns The primary result label and optional location displayed beneath it.
 */
export function analysisText(analysis: EventAnalysis): { title: string; location: string } {
  const prefix = `${analysis.purpose} \u00b7 `;

  return analysis.title.startsWith(prefix)
    ? { title: analysis.purpose, location: analysis.title.slice(prefix.length) }
    : { title: analysis.title, location: '' };
}

/** One analysis link's visible text inside an expanded event card. */
export interface AnalysisRow {
  id: string;
  href: string;
  /** The place the analysis covers, or the run date when every row covers the same place. */
  title: string;
  /** The notebook name, or the place when the title is the run date. Empty when nothing is left to add. */
  detail: string;
  /** Run date and time, empty when it is already the title. */
  run: string;
  /** Parameters and notebook version that differ from other runs of the same notebook. */
  differences: string;
  summary: string;
  /** Notebook title announced to screen readers when the visible title is the run date. */
  context: string;
  /** Notebook title, used to colour the row's dot like the card's notebook pills. */
  purpose: string;
}

/** Reuse UTC formatters so long event cards do not construct one formatter per run. */
const DATE_FORMATTER = new Intl.DateTimeFormat(undefined, {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  timeZone: 'UTC',
});
const TIME_FORMATTER = new Intl.DateTimeFormat(undefined, {
  hour: '2-digit',
  minute: '2-digit',
  timeZone: 'UTC',
});
const SECOND_FORMATTER = new Intl.DateTimeFormat(undefined, {
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  timeZone: 'UTC',
});

/**
 * Format a timestamp as a short calendar date in UTC, in the visitor's locale.
 *
 * @param value - ISO 8601 timestamp from the API.
 * @returns Day, abbreviated month and year.
 */
export function formatDate(value: string): string {
  return DATE_FORMATTER.format(new Date(value));
}

/**
 * Show a standalone run's creation date and UTC time, so reruns on one day remain distinguishable.
 *
 * @param value - Creation timestamp returned by Django.
 * @returns A locale-formatted date and time, including seconds and the UTC timezone label.
 */
export function formatRunDate(value: string): string {
  return `${formatDate(value)} / ${SECOND_FORMATTER.format(new Date(value))} UTC`;
}

/** Accumulated run settings for one notebook, without repeated scans of its peer runs. */
interface NotebookComparison {
  count: number;
  versions: Set<number | null>;
  parameters: Map<string, { count: number; values: Set<string> }>;
}

/**
 * Describe analysis links using stable notebook and area identities, leading with the place.
 * Compare parameters once per notebook, then reuse those comparisons for each row. Repeated
 * runs lead with their date and time and retain their area beneath it. Same-minute runs include
 * seconds; same-second runs receive an ordinal in the backend's stable display order.
 *
 * @param analyses - One event's published analyses, in display order.
 * @returns Distinguishable link labels and differing settings, keeping the given order.
 */
export function analysisRows(analyses: EventAnalysis[]): AnalysisRow[] {
  const comparisons = new Map<string, NotebookComparison>();
  const notebooksByTitle = new Map<string, Set<string>>();
  const minutes = new Map<string, number>();
  const seconds = new Map<string, number>();
  const ordinals = new Map<string, number>();
  const rows = analyses.map((analysis) => {
    const notebook = analysis.notebook ?? `upload:${analysis.id}`;
    const text = analysisText(analysis);
    const location = text.location || analysis.area?.name || '';
    const subject = JSON.stringify([
      analysis.notebook ?? 'uploaded',
      text.title,
      analysis.area?.id ?? location,
    ]);
    const timestamp = new Date(analysis.created_at).getTime();
    const day = formatDate(analysis.created_at);
    const minuteKey = JSON.stringify([subject, Math.floor(timestamp / 60000)]);
    const secondKey = JSON.stringify([subject, Math.floor(timestamp / 1000)]);
    const comparison = comparisons.get(notebook) ?? {
      count: 0,
      versions: new Set<number | null>(),
      parameters: new Map<string, { count: number; values: Set<string> }>(),
    };
    const titleNotebooks = notebooksByTitle.get(analysis.purpose) ?? new Set<string>();

    titleNotebooks.add(notebook);
    notebooksByTitle.set(analysis.purpose, titleNotebooks);
    comparison.count += 1;
    comparison.versions.add(analysis.template_version);

    for (const parameter of analysis.parameters) {
      const values = comparison.parameters.get(parameter.name) ?? {
        count: 0,
        values: new Set<string>(),
      };

      values.count += 1;
      values.values.add(parameter.value);
      comparison.parameters.set(parameter.name, values);
    }

    comparisons.set(notebook, comparison);
    minutes.set(minuteKey, (minutes.get(minuteKey) ?? 0) + 1);
    seconds.set(secondKey, (seconds.get(secondKey) ?? 0) + 1);

    return { analysis, notebook, text, location, subject, day, minuteKey, secondKey };
  });
  const repeated = rows.length > 1 && new Set(rows.map((row) => row.subject)).size === 1;
  const areas = new Set(analyses.map(({ area }) => area?.id ?? null));

  return rows.map(({ analysis, notebook, text, location, day, minuteKey, secondKey }) => {
    const sharesMinute = (minutes.get(minuteKey) ?? 0) > 1;
    const sharesSecond = (seconds.get(secondKey) ?? 0) > 1;
    const time = (sharesMinute ? SECOND_FORMATTER : TIME_FORMATTER).format(
      new Date(analysis.created_at),
    );
    const ordinal = (ordinals.get(secondKey) ?? 0) + 1;
    const run = `Run ${day}, ${time} UTC${sharesSecond ? ` #${ordinal}` : ''}`;
    const comparison = comparisons.get(notebook)!;
    const differences = analysis.parameters
      .filter((parameter) => {
        const values = comparison.parameters.get(parameter.name)!;

        return values.count < comparison.count || values.values.size > 1;
      })
      .map((parameter) => `${parameter.label}: ${parameter.value}`);

    ordinals.set(secondKey, ordinal);

    if (comparison.versions.size > 1 && analysis.template_version !== null)
      differences.push(`Version ${analysis.template_version}`);

    const level = areas.size > 1 ? analysis.area?.level_label : '';
    const duplicateNotebookTitle =
      analysis.notebook !== null && (notebooksByTitle.get(analysis.purpose)?.size ?? 0) > 1;
    const notebookLabel = duplicateNotebookTitle
      ? `${text.title} / Notebook: ${analysis.notebook}`
      : text.title;
    const place = [location, level].filter(Boolean).join(' / ');

    return {
      id: analysis.id,
      href: analysis.viewer_url,
      title: repeated ? run : place || text.title,
      detail: repeated
        ? place
        : place || duplicateNotebookTitle
          ? notebookLabel
          : text.title !== analysis.purpose
            ? analysis.purpose
            : '',
      run: repeated ? '' : run,
      differences: differences.join('; '),
      summary: analysis.summary,
      context: repeated ? text.title : '',
      purpose: analysis.purpose,
    };
  });
}

/**
 * Build the marker request with exactly the sidebar's filters, excluding its page number.
 *
 * @param params - Current Explore URL state with the selected catalog applied.
 * @returns An API URL for all matching event locations.
 */
export function exploreMapUrl(params: URLSearchParams): string {
  const url = new URL(exploreEventsUrl(params), 'http://localhost');

  url.searchParams.delete('page');

  return `/api/runs/event-map/?${url.searchParams}`;
}

/**
 * Change a filter without carrying a stale page or marker selection into the new results.
 *
 * @param params - Current route state.
 * @param key - Country, hazard, purpose, or event-search filter to change.
 * @param value - Selected value; an empty string clears this filter.
 * @returns The next URL state, retaining other filters and the catalog.
 */
export function changeExploreFilter(
  params: URLSearchParams,
  key: string,
  value: string,
): URLSearchParams {
  const next = new URLSearchParams(params);

  if (key === 'purpose') {
    next.delete('notebook');
    next.delete('template');
  }

  if (key === 'q') next.delete('search');

  if (value) next.set(key, value);
  else next.delete(key);

  for (const state of ['page', 'selected', 'expanded']) next.delete(state);

  return next;
}

/**
 * Select a map event and navigate to the sidebar page containing its card.
 *
 * @param params - Current filters and expanded cards.
 * @param event - Marker identity and one-based sidebar page returned by Django.
 * @param event.id - Catalog-scoped event key.
 * @param event.page - Sidebar page that contains this result.
 * @param event.kind - Standalone analysis cards need focus but no event expansion.
 * @returns URL state that expands and selects the marker's corresponding event card.
 */
export function selectMapEvent(
  params: URLSearchParams,
  event: { id: string; page: number; kind?: 'event' | 'analysis' },
): URLSearchParams {
  const next = new URLSearchParams(params);

  next.set('selected', event.id);
  if (event.kind !== 'analysis' && !next.getAll('expanded').includes(event.id))
    next.append('expanded', event.id);

  if (event.page === 1) next.delete('page');
  else next.set('page', String(event.page));

  return next;
}

/**
 * Scale circle area with the matching analysis count while retaining a usable click target.
 *
 * @param count - Number of matching analyses for an event.
 * @returns Marker radius in CSS pixels, bounded for readability at every zoom level.
 */
export function markerRadius(count: number): number {
  return Math.min(22, 6 + Math.sqrt(Math.max(0, count)) * 3);
}

/**
 * Split a full turn between notebooks in proportion to their analyses, for a marker's pie slices.
 *
 * @param counts - Analyses per notebook, in slice order.
 * @returns Start and end of each slice as fractions of the circle, clockwise from the top.
 */
export function pieSlices(counts: number[]): [number, number][] {
  const total = counts.reduce((sum, count) => sum + count, 0);
  let start = 0;

  return counts.map((count) => {
    const end = total ? start + count / total : start;
    const slice: [number, number] = [start, end];

    start = end;

    return slice;
  });
}

/**
 * List every notebook shown by the map's markers once, for the legend.
 *
 * @param events - Markers from the map endpoint.
 * @returns Notebook titles in alphabetical order.
 */
export function mapPurposes(events: { purposes?: { title: string }[] }[]): string[] {
  const titles = new Set(
    events.flatMap((event) => (event.purposes ?? []).map(({ title }) => title)),
  );

  return [...titles].sort((left, right) => left.localeCompare(right));
}
