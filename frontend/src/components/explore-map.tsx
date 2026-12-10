import { Button, Text } from '@radix-ui/themes';
import { InfoCircledIcon } from '@radix-ui/react-icons';
import { MapControls } from './map-controls';
import type { MapLibreOverlay } from '@deck.gl/maplibre';
import type { Map as MapLibreMap } from 'maplibre-gl';
import mapWorkerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { MapEvent } from '../lib/api';
import { EventClusterLayer } from './event-cluster-layer';
import { eventBounds, MAP_MAX_ZOOM } from '../lib/event-clusters';
import type { EventClusterIndex, EventMarker, LocatedEvent } from '../lib/event-clusters';
import { mapPurposes, purposeColor } from '../lib/explore';
import 'maplibre-gl/dist/maplibre-gl.css';

/** OpenStreetMap geography with warm land, blue water, and readable place labels. */
const BASEMAP_STYLE = 'https://tiles.openfreemap.org/styles/bright';

/** A picked group whose members could not be separated within the allowed zoom range. */
interface CoincidentEvents {
  source: MapEvent[];
  index: EventClusterIndex;
  marker: EventMarker;
  page: number;
}

/** Matching marker data and the route-owned selection callback. */
interface ExploreMapProps {
  events: MapEvent[];
  selected: string | null;
  hovered?: string | null;
  loading: boolean;
  onSelect: (event: MapEvent) => void;
}

/**
 * Render MapLibre's world basemap with numbered clusters, notebook pies and result tooltips.
 * The map survives filter changes; data updates only replace the deck layer. Cleanup releases
 * the observer, map, worker resources and overlay when the Explore route unmounts.
 *
 * @param props - Matching events and selection state from the shared Explore URL.
 * @param props.events - Every matching event group or standalone analysis, across all sidebar pages.
 * @param props.selected - Event whose circle and sidebar card should be emphasized.
 * @param props.hovered - Sidebar event temporarily emphasized without changing URL selection.
 * @param props.loading - Whether a new filter result is being requested.
 * @param props.onSelect - Opens the matching sidebar card when a marker is clicked.
 * @returns An interactive map, zoom-to-results control and picker for coincident events.
 */
export function ExploreMap({
  events,
  selected,
  hovered = null,
  loading,
  onSelect,
}: ExploreMapProps) {
  const container = useRef<HTMLDivElement>(null);
  const map = useRef<MapLibreMap | null>(null);
  const overlay = useRef<MapLibreOverlay | null>(null);
  const eventPicker = useRef<HTMLElement>(null);
  const [error, setError] = useState('');
  const [ready, setReady] = useState(false);
  const [zoom, setZoom] = useState(0.65);
  const [coincident, setCoincident] = useState<CoincidentEvents | null>(null);
  const located = useMemo(
    () => events.filter((event): event is LocatedEvent => event.position !== null),
    [events],
  );
  const purposes = useMemo(() => mapPurposes(located), [located]);

  const currentLayers = useRef<EventClusterLayer[]>([]);

  useEffect(() => {
    let disposed = false;
    let observer: ResizeObserver | undefined;

    void Promise.all([import('maplibre-gl'), import('@deck.gl/maplibre')])
      .then(([maplibre, deckModule]) => {
        if (disposed || !container.current) return;

        maplibre.setWorkerUrl(mapWorkerUrl);

        const instance = new maplibre.Map({
          container: container.current,
          style: BASEMAP_STYLE,
          center: [10, 20],
          zoom: 0.65,
          minZoom: 0,
          maxZoom: MAP_MAX_ZOOM,
          renderWorldCopies: true,
          dragRotate: false,
          attributionControl: { compact: true },
        });

        map.current = instance;

        const deck = new deckModule.MapLibreOverlay({
          interleaved: true,
          layers: currentLayers.current,
          /**
           * Provide plain-text event details without injecting HTML into map overlays.
           *
           * @param info - Current hovered object from deck.gl.
           * @returns Event title and matching count, or no tooltip for empty space.
           */
          getTooltip: (info) => {
            const marker = info.object as EventMarker | undefined;

            if (!marker) return null;

            const count = marker.event
              ? `${marker.analysisCount} ${marker.analysisCount === 1 ? 'analysis' : 'analyses'}`
              : marker.eventCount === marker.resultCount
                ? `${marker.resultCount} events`
                : marker.eventCount === 0
                  ? `${marker.resultCount} analyses`
                  : `${marker.resultCount} results\n${marker.eventCount} events and ${marker.resultCount - marker.eventCount} standalone analyses`;
            const action = marker.event
              ? marker.event.kind === 'analysis'
                ? 'Select to view analysis'
                : 'Select to view analyses'
              : (marker.expansionZoom ?? 0) > MAP_MAX_ZOOM
                ? 'Select to choose a result'
                : 'Select to zoom in';

            return {
              text: marker.event
                ? `${marker.event.title}\n${count}\nCatalog: ${marker.event.catalog ?? 'No catalog'}\n${marker.event.position_source === 'analysis_area' ? 'Analysis area (approximate)\n' : ''}${action}`
                : `${count}\n${action}`,
              style: {
                maxWidth: '260px',
                padding: '10px 12px',
                borderRadius: '6px',
                backgroundColor: '#20252a',
                color: '#fff',
                fontSize: '13px',
                lineHeight: '1.5',
              },
            };
          },
          /** Report renderer failures while keeping the independently loaded event list usable. */
          onError: () => {
            setError(
              'Event markers could not be drawn. All results are available in the result list.',
            );
          },
        });

        overlay.current = deck;

        instance.once('load', () => {
          if (disposed) return;

          instance.addControl(deck);
          setReady(true);
        });

        instance.on('error', () =>
          setError('The basemap could not load. You can still browse the result list.'),
        );

        instance.on('zoomend', () => {
          if (!disposed) setZoom(instance.getZoom());
        });

        instance
          .getCanvas()
          .setAttribute(
            'aria-label',
            'World map of published analysis results. Use the result list for keyboard access.',
          );

        observer = new ResizeObserver(() => instance.resize());
        observer.observe(container.current);
      })
      .catch(() => {
        if (!disposed)
          setError(
            'The map is unavailable in this browser. All results are available in the result list.',
          );
      });

    return () => {
      disposed = true;
      observer?.disconnect();
      map.current?.remove();
      map.current = null;
      overlay.current = null;
    };
  }, []);

  useEffect(() => {
    /**
     * Zoom into a picked group; keep coincident events individually accessible at maximum zoom.
     *
     * @param marker - Group circle picked on the map.
     * @param index - Spatial index that produced the circle and its stable cluster identifier.
     */
    function expandCluster(marker: EventMarker, index: EventClusterIndex) {
      if (!map.current || marker.clusterId === null) return;

      const zoom = index.getClusterExpansionZoom(marker.clusterId);

      if (zoom <= MAP_MAX_ZOOM) {
        setCoincident(null);

        map.current.easeTo({
          center: marker.position,
          zoom,
          duration: matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 500,
        });
      } else {
        setCoincident({
          source: events,
          index,
          marker,
          page: 0,
        });
      }
    }

    const layers = [
      new EventClusterLayer({
        id: 'explore-events',
        pickable: !loading,
        data: events,
        selected,
        hovered,
        onSelectEvent: onSelect,
        onSelectCluster: expandCluster,
      }),
    ];

    currentLayers.current = layers;
    overlay.current?.setProps({ layers });
  }, [events, selected, hovered, onSelect, loading]);

  /** Fit all matching result locations without changing filters or the selected card. */
  function fitEvents() {
    const bounds = eventBounds(located);
    const instance = map.current;

    if (!instance || !bounds || loading) return;

    const { clientWidth: width, clientHeight: height } = instance.getContainer();

    instance.fitBounds(bounds, {
      padding: {
        top: Math.min(56, height / 5),
        bottom: Math.min(56, height / 5),
        left: Math.min(56, width / 5),
        right: Math.min(96, width / 3),
      },
      maxZoom: 7,
      duration: matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 500,
    });
  }

  /** Close an overlapping-event picker and return keyboard focus to the map. */
  function closePicker() {
    setCoincident(null);
    map.current?.getCanvas().focus();
  }

  const unlocated = events.length - located.length;
  const pickedGroup = !loading && coincident?.source === events ? coincident : null;

  const pickedGroupId = pickedGroup?.marker.id;
  const pickedGroupPage = pickedGroup?.page;
  const pickerEvents = pickedGroup
    ? pickedGroup.index
        .getLeaves(pickedGroup.marker.clusterId!, 20, pickedGroup.page * 20)
        .map((feature) => feature.properties)
    : [];

  useEffect(() => {
    if (!pickedGroupId) return;

    if (pickedGroupPage)
      eventPicker.current
        ?.querySelector<HTMLButtonElement>('ul button')
        ?.focus({ preventScroll: true });
    else eventPicker.current?.focus({ preventScroll: true });
  }, [pickedGroupId, pickedGroupPage]);

  return (
    <div
      className='explore-map'
      aria-label='Analysis map'
      aria-busy={loading || (!ready && !error)}
    >
      <div className='explore-map-viewport'>
        <div ref={container} className='explore-map-canvas' />
        <MapControls
          canZoomIn={ready && zoom < MAP_MAX_ZOOM}
          canZoomOut={ready && zoom > 0}
          canFit={ready && !loading && located.length > 0}
          onZoomIn={() =>
            map.current?.zoomIn({
              duration: matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 250,
            })
          }
          onZoomOut={() =>
            map.current?.zoomOut({
              duration: matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 250,
            })
          }
          onFit={fitEvents}
        />
        {!ready && !error ? (
          <Text as='p' role='status' className='map-loading' size='2'>
            Loading map…
          </Text>
        ) : null}
        {error ? (
          <Text as='p' role='status' className='map-notice' size='2'>
            {error}
          </Text>
        ) : null}
        <section className='map-legend' aria-label='Map legend'>
          <Text as='p' size='2' weight='medium'>
            Analyses per result
          </Text>
          <div className='map-legend-sizes' aria-hidden='true'>
            <span>
              <i className='legend-dot legend-dot-one' />1
            </span>
            <span>
              <i className='legend-dot legend-dot-five' />5
            </span>
            <span>
              <i className='legend-dot legend-dot-ten' />
              10+
            </span>
          </div>
          {purposes.length ? (
            <>
              <Text as='p' size='2' weight='medium' className='map-legend-heading'>
                Notebooks
              </Text>
              <ul className='map-legend-purposes'>
                {purposes.map((title) => (
                  <li key={title}>
                    <i
                      className='legend-purpose-dot'
                      style={{ background: `var(--${purposeColor(title)}-9)` }}
                      aria-hidden='true'
                    />
                    {title}
                  </li>
                ))}
              </ul>
            </>
          ) : null}
          <Text as='p' size='1' color='gray'>
            Numbered circles group nearby results. Select one to zoom in.
          </Text>
          <Text as='p' size='1' color='gray' className='explore-sr-only'>
            Individual circle size shows analysis count and slices show each notebook's share.
            Select a result to open its card.
          </Text>
        </section>
        {pickedGroup ? (
          <section
            ref={eventPicker}
            tabIndex={-1}
            className='map-event-picker'
            aria-label='Results at this location'
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                event.preventDefault();
                event.stopPropagation();
                closePicker();
              }
            }}
          >
            <div className='map-event-picker-heading'>
              <Text as='p' size='2' weight='medium'>
                {pickedGroup.marker.resultCount} overlapping results
              </Text>
              <Button size='1' variant='ghost' onClick={closePicker}>
                Close
              </Button>
            </div>
            <ul>
              {pickerEvents.map((event) => (
                <li key={event.id}>
                  <Button
                    variant='ghost'
                    size='2'
                    onClick={() => {
                      onSelect(event);
                      setCoincident(null);
                    }}
                  >
                    <span>{event.title}</span>
                    <Text as='span' size='1' color='gray'>
                      {event.catalog ? `Catalog: ${event.catalog}` : 'No catalog'}
                    </Text>
                  </Button>
                </li>
              ))}
            </ul>
            {pickedGroup.marker.resultCount > 20 ? (
              <nav className='map-event-picker-pagination' aria-label='Overlapping result pages'>
                <Button
                  size='1'
                  variant='soft'
                  disabled={pickedGroup.page === 0}
                  onClick={() => setCoincident({ ...pickedGroup, page: pickedGroup.page - 1 })}
                >
                  Previous
                </Button>
                <Text size='1' color='gray' role='status'>
                  {pickedGroup.page * 20 + 1}–{pickedGroup.page * 20 + pickerEvents.length} of{' '}
                  {pickedGroup.marker.resultCount}
                </Text>
                <Button
                  size='1'
                  variant='soft'
                  disabled={(pickedGroup.page + 1) * 20 >= pickedGroup.marker.resultCount}
                  onClick={() => setCoincident({ ...pickedGroup, page: pickedGroup.page + 1 })}
                >
                  Next
                </Button>
              </nav>
            ) : null}
          </section>
        ) : null}
      </div>
      <div className='map-footer'>
        <InfoCircledIcon width='14' height='14' aria-hidden='true' />
        <Text as='p' size='1' className='map-location-note'>
          Locations may be approximate.
          {unlocated
            ? ` ${unlocated} ${unlocated === 1 ? 'result has' : 'results have'} no map location.`
            : ''}
        </Text>
      </div>
    </div>
  );
}
