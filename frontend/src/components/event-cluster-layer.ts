import { CompositeLayer } from '@deck.gl/core';
import type { PickingInfo, UpdateParameters } from '@deck.gl/core';
import { IconLayer, ScatterplotLayer, TextLayer } from '@deck.gl/layers';
import type { MapEvent } from '../lib/api';
import { createEventIndex, eventMarkers } from '../lib/event-clusters';
import type { EventClusterIndex, EventMarker } from '../lib/event-clusters';
import { markerRadius } from '../lib/explore';
import { pieIcon } from '../lib/pie-icon';

/** Pixel dimensions of the notebook pie images shared with the card colour legend. */
const PIE_SIZE = 96;

/** Route selection and cluster expansion callbacks owned by the surrounding map. */
interface EventClusterLayerProps {
  data: MapEvent[];
  selected: string | null;
  hovered: string | null;
  onSelectEvent: (event: MapEvent) => void;
  onSelectCluster: (marker: EventMarker, index: EventClusterIndex) => void;
}

/**
 * Render numbered clusters and individual notebook pies following deck.gl's IconClusterLayer example.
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
   * Draw notebook pies with selection rings, and numbered clusters with shared picking behavior.
   *
   * @returns Pie, outline, cluster-circle and count-label sublayers.
   */
  renderLayers() {
    const { markers } = this.state;
    const singles = markers
      .filter((marker) => marker.event !== null)
      .sort((left, right) => Number(left.highlighted) - Number(right.highlighted));
    const clusters = markers.filter((marker) => marker.clusterId !== null);

    return [
      new IconLayer<EventMarker>(this.getSubLayerProps({ id: 'pies' }), {
        data: singles,
        sizeUnits: 'pixels',
        /**
         * Place a notebook pie at its individual result's stored coordinates.
         *
         * @param marker - An individual result from the cluster index.
         * @returns Geographic longitude and latitude.
         */
        getPosition: (marker) => marker.position,
        /**
         * Reuse the base branch's notebook-coloured pies after a cluster separates.
         *
         * @param marker - An individual result with its matching notebook counts.
         * @returns Cached pie image and its pixel dimensions.
         */
        getIcon: (marker) => ({
          url: pieIcon(marker.event!.purposes ?? []),
          width: PIE_SIZE,
          height: PIE_SIZE,
          id: (marker.event!.purposes ?? [])
            .map(({ title, count }) => `${title}:${count}`)
            .join('|'),
        }),
        /**
         * Keep individual marker area proportional to analysis count and emphasize active results.
         *
         * @param marker - An individual result and its highlight state.
         * @returns Pie diameter in CSS pixels.
         */
        getSize: (marker) =>
          2 * (markerRadius(marker.analysisCount) + (marker.highlighted ? 2 : 0)),
      }),
      new ScatterplotLayer<EventMarker>(this.getSubLayerProps({ id: 'rings' }), {
        data: singles,
        pickable: false,
        filled: false,
        stroked: true,
        radiusUnits: 'pixels',
        lineWidthUnits: 'pixels',
        /**
         * Align each selection ring with its notebook pie.
         *
         * @param marker - An individual result from the cluster index.
         * @returns Geographic longitude and latitude.
         */
        getPosition: (marker) => marker.position,
        /**
         * Place highlighted rings outside the enlarged pie so they do not cover its slices.
         *
         * @param marker - An individual result and its highlight state.
         * @returns Ring radius in CSS pixels.
         */
        getRadius: (marker) => markerRadius(marker.analysisCount) + (marker.highlighted ? 4 : 0),
        getLineColor: [255, 255, 255, 235],
        /**
         * Make selection visible independently of notebook colour.
         *
         * @param marker - An individual result and its highlight state.
         * @returns Outline width in CSS pixels.
         */
        getLineWidth: (marker) => (marker.highlighted ? 4 : 1.5),
      }),
      new ScatterplotLayer<EventMarker>(this.getSubLayerProps({ id: 'circles' }), {
        data: clusters,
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
         * Size groups by result count, enlarging active markers.
         *
         * @param marker - Event or grouped marker being drawn.
         * @returns Circle radius in CSS pixels.
         */
        getRadius: (marker) =>
          Math.min(34, 19 + Math.log2(marker.resultCount) * 2) + (marker.highlighted ? 2 : 0),
        /**
         * Darken selected or hovered events and their containing group.
         *
         * @param marker - Event or grouped marker being drawn.
         * @returns Marker fill as RGBA channels.
         */
        getFillColor: (marker) => (marker.highlighted ? [58, 91, 199, 255] : [62, 99, 221, 235]),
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
        data: clusters,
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
