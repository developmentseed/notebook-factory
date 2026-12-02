/** A page of records returned by Django REST Framework's list endpoints. */
export interface Paginated<T> {
  count: number;
  next: string | null;
  previous: string | null;
  results: T[];
}

/** Template fields used by the Build screen; execution settings stay in Django. */
export interface NotebookTemplate {
  slug: string;
  title: string;
  summary: string;
  requires_area: boolean;
  requires_stac_item: boolean;
}

/** Published run fields needed to display a result card and open its viewer. */
export interface NotebookRun {
  id: string;
  title: string;
  summary: string;
  subtitle: string;
  created_at: string;
}

/** A hazard tagged on at least one of an event card's analyses. */
export interface EventHazard {
  key: string;
  label: string;
}

/** The administrative area an analysis covers. */
export interface AnalysisArea {
  name: string;
  level: number;
  level_label: string;
}

/** One run parameter, titled and formatted for display by Django. */
export interface AnalysisParameter {
  name: string;
  label: string;
  value: string;
}

/** A published analysis belonging to a filtered Montandon event card. */
export interface EventAnalysis {
  id: string;
  title: string;
  purpose: string;
  /** Notebook slug, which is unique where titles are not; null for uploaded analyses. */
  notebook: string | null;
  created_at: string;
  viewer_url: string;
  area: AnalysisArea | null;
  template_version: number | null;
  summary: string;
  parameters: AnalysisParameter[];
}

/** Catalog-scoped event identity, metadata, and all matching published analyses. */
export interface ExploreEvent {
  id: string;
  title: string;
  catalog: string;
  date: string | null;
  purposes: string[];
  hazards: EventHazard[];
  analysis_count: number;
  analyses: EventAnalysis[];
}

/** An event page plus the total number of matching analyses across every page. */
export interface ExploreEventsPage extends Paginated<ExploreEvent> {
  analysis_count: number;
}

/**
 * Read JSON from a Django endpoint using the current browser session.
 *
 * @param url - Same-origin API path, including any query parameters.
 * @param signal - Cancels the request when its screen unmounts or inputs change.
 * @returns The decoded API response. Callers supply the expected response type.
 * @throws {Error} When the HTTP response is unsuccessful or JSON cannot be decoded.
 */
export async function getJson<T>(url: string, signal: AbortSignal): Promise<T> {
  const response = await fetch(url, {
    signal,
    credentials: 'same-origin',
    headers: { Accept: 'application/json' },
  });

  if (!response.ok) throw new Error(`Could not load data (${response.status}).`);

  return response.json() as Promise<T>;
}

/** Registered filter options and the single Montandon source used by Explore. */
export interface ExploreOptions {
  catalog: { slug: string; name: string } | null;
  countries: { iso3: string; name: string }[];
  hazards: { key: string; label: string }[];
  templates: { slug: string; title: string }[];
}

/** A matching event's optional map position and its sidebar page. */
export interface MapEvent {
  id: string;
  title: string;
  position: [number, number] | null;
  analysis_count: number;
  /** Notebooks behind the event's analyses, with how many analyses each produced. */
  purposes: { title: string; count: number }[];
  page: number;
}

/** All matching events across sidebar pages, including events without stored locations. */
export interface ExploreMapData {
  count: number;
  analysis_count: number;
  results: MapEvent[];
}
