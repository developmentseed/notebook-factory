import { pieSlices, purposeColor } from './explore';

/** Side of the square pie image in pixels; deck.gl scales it to each marker's size. */
const SIZE = 96;

/** Pie images already drawn, by their slices. */
const cache = new Map<string, string>();

/**
 * Read a Radix colour's solid step as a canvas-ready value, so map slices match the card dots.
 *
 * @param name - Radix colour name such as `teal`.
 * @returns The `-9` step's CSS colour, or a neutral grey when the theme does not define it.
 */
export function radixColor(name: string): string {
  const root = document.querySelector('.radix-themes') ?? document.body;

  return getComputedStyle(root).getPropertyValue(`--${name}-9`).trim() || '#64748b';
}

/**
 * Draw a marker as a pie with one slice per notebook, sized by its share of the event's analyses.
 * Images are drawn once per combination and reused.
 *
 * @param purposes - Notebooks behind the event, in a stable order.
 * @returns A PNG data URL of the pie, or an empty string when there is no canvas to draw on.
 */
export function pieIcon(purposes: { title: string; count: number }[]): string {
  const key = purposes.map(({ title, count }) => `${title}:${count}`).join('|');
  const cached = cache.get(key);

  if (cached !== undefined) return cached;

  const canvas = document.createElement('canvas');

  canvas.width = SIZE;
  canvas.height = SIZE;

  const context = canvas.getContext('2d');

  if (!context) return '';

  const centre = SIZE / 2;
  const slices = pieSlices(purposes.map(({ count }) => count));

  context.lineWidth = 3;
  context.strokeStyle = '#ffffff';

  purposes.forEach(({ title }, index) => {
    const [from, to] = slices[index];
    const start = from * 2 * Math.PI - Math.PI / 2;
    const end = to * 2 * Math.PI - Math.PI / 2;

    context.beginPath();
    context.fillStyle = radixColor(purposeColor(title));

    if (purposes.length > 1) context.moveTo(centre, centre);

    context.arc(centre, centre, centre - 1, start, end);
    context.closePath();
    context.fill();

    if (purposes.length > 1) context.stroke();
  });

  const url = canvas.toDataURL('image/png');

  cache.set(key, url);

  return url;
}
