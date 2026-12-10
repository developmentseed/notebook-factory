import { EnterFullScreenIcon, MinusIcon, PlusIcon } from '@radix-ui/react-icons';
import { IconButton, Tooltip } from '@radix-ui/themes';

/** Camera actions and availability supplied by the map that owns its viewport. */
interface MapControlsProps {
  canZoomIn: boolean;
  canZoomOut: boolean;
  canFit: boolean;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onFit: () => void;
}

/**
 * Keep zoom and fit actions in one opaque, consistently sized group above the basemap.
 * All actions have keyboard focus, accessible names and the same 44-pixel touch target.
 *
 * @param props - Camera actions and whether each action is available.
 * @param props.canZoomIn - Whether the map is ready and below its maximum zoom.
 * @param props.canZoomOut - Whether the map is ready and above its minimum zoom.
 * @param props.canFit - Whether current results have at least one known location.
 * @param props.onZoomIn - Increases zoom while respecting reduced motion.
 * @param props.onZoomOut - Decreases zoom while respecting reduced motion.
 * @param props.onFit - Fits the current event locations into the map viewport.
 * @returns A labelled camera-control group with matching icon buttons.
 */
export function MapControls({
  canZoomIn,
  canZoomOut,
  canFit,
  onZoomIn,
  onZoomOut,
  onFit,
}: MapControlsProps) {
  return (
    <div className='map-controls' role='group' aria-label='Map controls'>
      <Tooltip content='Zoom in' side='left'>
        <IconButton
          className='map-control-button'
          aria-label='Zoom in'
          disabled={!canZoomIn}
          onClick={onZoomIn}
        >
          <PlusIcon width='18' height='18' aria-hidden='true' />
        </IconButton>
      </Tooltip>
      <Tooltip content='Zoom out' side='left'>
        <IconButton
          className='map-control-button'
          aria-label='Zoom out'
          disabled={!canZoomOut}
          onClick={onZoomOut}
        >
          <MinusIcon width='18' height='18' aria-hidden='true' />
        </IconButton>
      </Tooltip>
      <Tooltip content='Fit to results' side='left'>
        <IconButton
          className='map-control-button'
          aria-label='Fit to results'
          disabled={!canFit}
          onClick={onFit}
        >
          <EnterFullScreenIcon width='18' height='18' aria-hidden='true' />
        </IconButton>
      </Tooltip>
    </div>
  );
}
