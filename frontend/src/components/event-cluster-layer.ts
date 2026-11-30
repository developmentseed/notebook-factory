import { CompositeLayer } from '@deck.gl/core';
import type { PickingInfo, UpdateParameters } from '@deck.gl/core';
import { ScatterplotLayer, TextLayer } from '@deck.gl/layers';
import type { MapEvent } from '../lib/api';
import { createEventIndex, eventMarkers } from '../lib/event-clusters';
import type { EventClusterIndex, EventMarker } from '../lib/event-clusters';

/** Route selection and cluster expansion callbacks owned by the surrounding map. */
interface EventClusterLayerProps {
  data: MapEvent[];
  selected: string | null;
  hovered: string | null;
  onSelectEvent: (event: MapEvent) => void;
  onSelectCluster: (marker: EventMarker, index: EventClusterIndex) => void;
}

/**
 * Cluster events following deck.gl's IconClusterLayer example, rendering vector circles and text.
 * The immutable spatial index survives hover and camera changes. Only integer zoom changes alter
 * cluster membership; selection updates the highlight without rebuilding the index.
 */
export class EventClusterLayer extends CompositeLayer<EventClusterLayerProps> {
  static layerName = 'EventClusterLayer';

  declare state: {
    index: EventClusterIndex;
    markers: EventMarker[];
    zoom: number;
  };

  /**
   * Re-evaluate membership when the map viewport, filtered data or selection changes.
   *
   * @param parameters - Layer update metadata.
   * @param parameters.changeFlags - Signals changes in data, props or viewport.
   * @returns Whether deck.gl should run the update lifecycle.
   */
  shouldUpdateState({ changeFlags }: UpdateParameters<this>) {
    return Boolean(changeFlags.somethingChanged);
  }

  /**
   * Rebuild the spatial index for new results, then derive the visible zoom's markers.
   *
   * @param parameters - deck.gl's previous props and viewport/data change flags.
   * @param parameters.props - New filtered data and selection callbacks.
   * @param parameters.oldProps - Previously rendered selection.
   * @param parameters.changeFlags - Identifies data and viewport changes.
   */
  updateState({ props, oldProps, changeFlags }: UpdateParameters<this>) {
    const rebuild = Boolean(changeFlags.dataChanged) || !this.state.index;
    const zoom = Math.floor(this.context.viewport.zoom);
    const index = rebuild ? createEventIndex(props.data) : this.state.index;

    if (
      rebuild ||
      zoom !== this.state.zoom ||
      props.selected !== oldProps.selected ||
      props.hovered !== oldProps.hovered
    ) {
      this.setState({
        index,
        zoom,
        markers: eventMarkers(index, zoom, props.selected, props.hovered),
      });
    }
  }

  /**
   * Handle picking at the composite layer, where deck.gl bubbles sublayer click events.
   *
   * @param info - Marker resolved from either the circle or its numeric label.
   * @param info.object - Picked marker, absent when no event circle was hit.
   * @returns Whether a marker was handled, preventing further deck.gl click handling.
   */
  onClick({ object }: PickingInfo<EventMarker>): boolean {
    if (!object) return false;

    if (object.event) this.props.onSelectEvent(object.event);
    else this.props.onSelectCluster(object, this.state.index);

    return true;
  }

  /**
   * Draw single-event dots and numbered event clusters with shared picking behavior.
   *
   * @returns Circle and count-label sublayers with matching picking behavior.
   */
  renderLayers() {
    const { markers } = this.state;

    return [
      new ScatterplotLayer<EventMarker>(this.getSubLayerProps({ id: 'circles' }), {
        data: markers,
        stroked: true,
        radiusUnits: 'pixels',
        lineWidthUnits: 'pixels',
        /**
         * Locate both circles and their count labels at the indexed coordinates.
         *
         * @param marker - Event or grouped marker being drawn.
         * @returns Geographic longitude and latitude.
         */
        getPosition: (marker) => marker.position,
        /**
         * Keep single dots uniform and size groups by event count, enlarging active markers.
         *
         * @param marker - Event or grouped marker being drawn.
         * @returns Circle radius in CSS pixels.
         */
        getRadius: (marker) =>
          (marker.event ? 10 : Math.min(34, 19 + Math.log2(marker.resultCount) * 2)) +
          (marker.highlighted ? 2 : 0),
        /**
         * Darken selected or hovered events and their containing group.
         *
         * @param marker - Event or grouped marker being drawn.
         * @returns Marker fill as RGBA channels.
         */
        getFillColor: (marker) => (marker.highlighted ? [119, 43, 19, 255] : [184, 72, 29, 235]),
        getLineColor: [255, 255, 255, 230],
        /**
         * Reinforce active markers with a thicker contrasting outline.
         *
         * @param marker - Event or grouped marker being drawn.
         * @returns Outline width in CSS pixels.
         */
        getLineWidth: (marker) => (marker.highlighted ? 3 : 1.5),
      }),
      new TextLayer<EventMarker>(this.getSubLayerProps({ id: 'counts' }), {
        data: markers.filter((marker) => marker.clusterId !== null),
        /**
         * Locate both circles and their count labels at the indexed coordinates.
         *
         * @param marker - Event or grouped marker being drawn.
         * @returns Geographic longitude and latitude.
         */
        getPosition: (marker) => marker.position,
        /**
         * Label groups with their number of events, independently of analysis totals.
         *
         * @param marker - Event or grouped marker being drawn.
         * @returns The complete event count.
         */
        getText: (marker) => String(marker.resultCount),
        getColor: [255, 255, 255, 255],
        getSize: 14,
        fontFamily: 'system-ui, sans-serif',
        fontWeight: 700,
        getTextAnchor: 'middle',
        getAlignmentBaseline: 'center',
        billboard: true,
        parameters: { depthCompare: 'always' },
      }),
    ];
  }
}
