import { Badge, Heading, Link, Text } from '@radix-ui/themes';
import type { StandaloneAnalysis } from '../lib/api';
import { eventCardId, formatRunDate } from '../lib/explore';
import { HazardTiles } from './hazard-tiles';

/** Selection and hover handlers shared with the event cards and result map. */
interface AnalysisCardProps {
  result: StandaloneAnalysis;
  selected: boolean;
  onHover?: (id: string | null) => void;
}

/**
 * Show a published standalone analysis or upload without inventing an event or catalog.
 * The title opens the existing notebook viewer; map selection focuses this same card.
 *
 * @param props - Standalone result and map interaction state.
 * @param props.result - One published analysis, with its genuine optional catalog.
 * @param props.selected - Whether the map selected this analysis.
 * @param props.onHover - Highlights this result's marker on pointer hover or keyboard focus.
 * @returns A direct analysis card with notebook, area, summary and source details.
 */
export function AnalysisCard({ result, selected, onHover }: AnalysisCardProps) {
  const analysis = result.analyses[0];

  return (
    <article
      className='event-card standalone-analysis-card'
      id={eventCardId(result.id)}
      tabIndex={-1}
      data-selected={selected}
      onPointerEnter={(event) => {
        if (event.pointerType !== 'touch') onHover?.(result.id);
      }}
      onPointerLeave={() => onHover?.(null)}
      onFocusCapture={() => onHover?.(result.id)}
      onBlurCapture={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) onHover?.(null);
      }}
    >
      <div className='event-header'>
        <HazardTiles hazards={result.hazards} />
        <div className='event-heading'>
          <Text as='p' size='2' color='gray' className='event-date'>
            <time dateTime={analysis.created_at}>{formatRunDate(analysis.created_at)}</time>
          </Text>
          <Heading as='h3' size='5' weight='medium' className='event-title'>
            <Link href={analysis.viewer_url} highContrast underline='hover'>
              {result.title}
            </Link>
          </Heading>
          <Text as='p' size='1' color='gray' className='event-catalog'>
            {result.catalog ? `Catalog: ${result.catalog}` : 'No catalog'}
          </Text>
          <div className='analysis-card-details'>
            <Badge color='gray' variant='soft' radius='full'>
              {analysis.notebook ? 'Analysis' : 'Uploaded analysis'}
            </Badge>
            {analysis.notebook ? (
              <Text as='p' size='2'>
                {analysis.purpose}
              </Text>
            ) : null}
            {analysis.area ? (
              <Text as='p' size='2' color='gray'>
                {analysis.area.name} / {analysis.area.level_label}
              </Text>
            ) : null}
            {analysis.summary ? (
              <Text as='p' size='2'>
                {analysis.summary}
              </Text>
            ) : null}
          </div>
        </div>
      </div>
    </article>
  );
}
