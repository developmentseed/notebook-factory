import Supercluster from 'supercluster';
import type { MapEvent } from './api';

/** An Explore result with stored coordinates that can be included in the spatial index. */
export interface LocatedEvent extends MapEvent {
  position: [number, number];
}

/** Totals accumulated independently of the event count supplied by Supercluster. */
interface ClusterTotals {
  analysis_count: number;
  event_count: number;
}

/** A spatial index rebuilt only when the filtered event data changes. */
export type EventClusterIndex = Supercluster<LocatedEvent, ClusterTotals>;

/** One rendered circle, representing one result or a zoom-dependent group. */
export interface EventMarker {
  id: string;
  position: [number, number];
  event: LocatedEvent | null;
  clusterId: number | null;
  expansionZoom: number | null;
  resultCount: number;
  eventCount: number;
  analysisCount: number;
  highlighted: boolean;
}

/** Keep clusters available at the map's maximum zoom so coincident events remain pickable. */
export const MAP_MAX_ZOOM = 12;

/**
 * Fit locations into the smallest longitude interval, including events across the date line.
 * Longitude bounds may exceed 180 degrees so MapLibre can frame the short, unwrapped interval.
 * Iterating latitudes avoids argument limits from spreading large result sets into Math.min/max.
 *
 * @param events - Located events from every matching sidebar page.
 * @returns Southwest and northeast corners, or null when there are no locations.
 */
export function eventBounds(events: LocatedEvent[]): [[number, number], [number, number]] | null {
  if (!events.length) return null;

  const longitudes = events.map((event) => event.position[0]).sort((left, right) => left - right);
  let south = 90;
  let north = -90;
  let largestGap = -1;
  let start = 0;

  for (const event of events) {
    south = Math.min(south, event.position[1]);
    north = Math.max(north, event.position[1]);
  }

  for (let index = 0; index < longitudes.length; index++) {
    const next = (index + 1) % longitudes.length;
    const gap = longitudes[next] + (next === 0 ? 360 : 0) - longitudes[index];

    if (gap > largestGap) {
      largestGap = gap;
      start = next;
    }
  }

  const west = longitudes[start];
  const end = (start + longitudes.length - 1) % longitudes.length;
  const east = longitudes[end] + (end < start ? 360 : 0);

  return [
    [west, south],
    [east, north],
  ];
}

/**
 * Index all located events, summing analysis counts separately from the number of events.
 * Missing locations remain in the sidebar and are excluded only from this index.
 *
 * @param events - All matching events across every sidebar page and selected catalog.
 * @returns An immutable index with a 48-pixel clustering radius.
 */
export function createEventIndex(events: MapEvent[]): EventClusterIndex {
  const index = new Supercluster<LocatedEvent, ClusterTotals>({
    radius: 48,
    maxZoom: MAP_MAX_ZOOM,
    /**
     * Start each group with the individual event's analysis count.
     *
     * @param event - Event supplied by the backend.
     * @returns A fresh accumulator, so aggregation cannot mutate source events.
     */
    map: (event) => ({
      analysis_count: event.analysis_count,
      event_count: event.kind === 'analysis' ? 0 : 1,
    }),
    /**
     * Sum analysis links across member events. A shared analysis can belong to several events.
     *
     * @param total - Accumulator owned by this group.
     * @param other - Another group or single event being merged.
     */
    reduce: (total, other) => {
      total.analysis_count += other.analysis_count;
      total.event_count += other.event_count;
    },
  });

  return index.load(
    events
      .filter((event): event is LocatedEvent => event.position !== null)
      .map((event) => ({
        type: 'Feature',
        geometry: { type: 'Point', coordinates: event.position },
        properties: event,
      })),
  );
}

/**
 * Resolve the circles for one zoom, retaining selection even when an event is inside a cluster.
 *
 * @param index - Index belonging to the current filtered result set.
 * @param zoom - Map zoom, rounded down to Supercluster's integer levels.
 * @param selected - Selected sidebar event.
 * @param hovered - Sidebar event under the pointer or keyboard focus.
 * @returns Singles and clusters, with highlighted circles drawn last.
 */
export function eventMarkers(
  index: EventClusterIndex,
  zoom: number,
  selected: string | null = null,
  hovered: string | null = null,
): EventMarker[] {
  return index
    .getClusters([-180, -90, 180, 90], Math.floor(zoom))
    .map((feature): EventMarker => {
      const position = feature.geometry.coordinates as [number, number];
      const properties = feature.properties;

      if ('cluster' in properties && properties.cluster) {
        const highlighted = Boolean(
          (selected || hovered) &&
          index
            .getLeaves(properties.cluster_id, Infinity)
            .some(({ properties: event }) => event.id === selected || event.id === hovered),
        );

        return {
          id: `cluster-${properties.cluster_id}`,
          position,
          clusterId: properties.cluster_id,
          expansionZoom: index.getClusterExpansionZoom(properties.cluster_id),
          event: null,
          resultCount: properties.point_count,
          eventCount: properties.event_count,
          analysisCount: properties.analysis_count,
          highlighted,
        };
      }

      const event = properties as LocatedEvent;

      return {
        id: event.id,
        position,
        clusterId: null,
        expansionZoom: null,
        event,
        resultCount: 1,
        eventCount: event.kind === 'analysis' ? 0 : 1,
        analysisCount: event.analysis_count,
        highlighted: event.id === selected || event.id === hovered,
      };
    })
    .sort((left, right) => Number(left.highlighted) - Number(right.highlighted));
}
