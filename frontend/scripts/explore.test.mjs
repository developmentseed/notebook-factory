import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { createServer } from 'vite';

const server = await createServer({
  server: { middlewareMode: true, ws: false },
  appType: 'custom',
});
after(() => server.close());
const {
  exploreEventsUrl,
  explorePageUrl,
  eventCardId,
  analysisText,
  exploreMapUrl,
  changeExploreFilter,
  selectMapEvent,
  analysisRows,
  purposeColor,
  pieSlices,
  mapPurposes,
} = await server.ssrLoadModule('/src/lib/explore.ts');
const { EventCard } = await server.ssrLoadModule('/src/components/event-card.tsx');
const { EventSidebar } = await server.ssrLoadModule('/src/components/event-sidebar.tsx');
const { createEventIndex, eventMarkers, eventBounds, MAP_MAX_ZOOM } = await server.ssrLoadModule(
  '/src/lib/event-clusters.ts',
);
const { EventClusterLayer } = await server.ssrLoadModule('/src/components/event-cluster-layer.ts');
const { AnalysisCard } = await server.ssrLoadModule('/src/components/analysis-card.tsx');

const event = {
  id: '1:corr:nepal/flood',
  kind: 'event',
  title: 'Flood in Nepal 2026',
  catalog: 'montandon',
  date: '2026-08-25T00:00:00Z',
  purposes: ['Post-disaster impact'],
  hazards: [{ key: 'flood', label: 'Flood' }],
  analysis_count: 1,
  analyses: [
    {
      id: 'analysis-1',
      notebook: 'impact',
      title: 'Impact estimate',
      purpose: 'Post-disaster impact',
      created_at: '2026-08-26T00:00:00Z',
      viewer_url: '/runs/analysis-1/view/',
      area: null,
      template_version: 1,
      summary: '',
      parameters: [],
    },
  ],
};

test('maps URL filters to the event API and retains repeated hazards', () => {
  const params = new URLSearchParams(
    'country=NPL&hazard=flood&hazard=cyclone&purpose=impact&q=Nepal',
  );
  const query = new URL(exploreEventsUrl(params), 'http://localhost').searchParams;
  assert.equal(query.get('country'), 'NPL');
  assert.equal(query.get('notebook'), 'impact');
  assert.equal(query.get('search'), 'Nepal');
  assert.deepEqual(query.getAll('hazard'), ['flood', 'cyclone']);
});

test('expanding a card does not change the API request', () => {
  const before = new URLSearchParams('country=NPL');
  const after = new URLSearchParams(before);
  after.append('expanded', event.id);
  assert.equal(exploreEventsUrl(before), exploreEventsUrl(after));
});

test('pagination preserves filters and disclosure state', () => {
  const params = new URLSearchParams('country=NPL&expanded=event-a&page=2');
  const next = new URL(explorePageUrl(params, 3), 'http://localhost').searchParams;
  assert.equal(next.get('page'), '3');
  assert.equal(next.get('country'), 'NPL');
  assert.equal(next.get('expanded'), 'event-a');
  assert.equal(
    new URL(explorePageUrl(params, 1), 'http://localhost').searchParams.has('page'),
    false,
  );
});

test('event anchors safely encode catalog identifiers', () => {
  assert.equal(eventCardId('1:corr:nepal flood'), 'event-1%3Acorr%3Anepal%20flood');
});

test('expanded cards show event metadata and real viewer links', () => {
  const html = renderToStaticMarkup(
    React.createElement(EventCard, { event, open: true, onOpenChange: () => {} }),
  );
  assert.match(html, /Flood in Nepal 2026/);
  assert.match(html, /Post-disaster impact/);
  assert.match(html, /2026-08-25/);
  assert.match(html, /aria-expanded="true"/);
  assert.match(html, /href="\/runs\/analysis-1\/view\/"/);
  assert.match(html, /1 analysis/);
});

test('collapsed cards hide their analyses and expose disclosure state', () => {
  const html = renderToStaticMarkup(
    React.createElement(EventCard, { event, open: false, onOpenChange: () => {} }),
  );
  assert.match(html, /aria-expanded="false"/);
  assert.doesNotMatch(html, /href="\/runs\/analysis-1\/view\/"/);
});

test('refreshing results retains analysis links but prevents interaction with stale results', () => {
  const html = renderToStaticMarkup(
    React.createElement(
      MemoryRouter,
      null,
      React.createElement(EventSidebar, {
        data: {
          count: 1,
          analysis_count: 1,
          next: '/api/runs/events/?page=2',
          previous: null,
          results: [event],
        },
        params: new URLSearchParams({ expanded: event.id }),
        onToggle: () => {},
        loading: true,
      }),
    ),
  );
  assert.match(html, /Updating…/);
  assert.match(html, /href="\/runs\/analysis-1\/view\/"/);
  assert.match(html, /class="event-list" inert=""/);
  assert.match(html, /aria-label="Result pages" inert=""/);
});

test('missing event dates are explicit instead of displaying an invalid date', () => {
  const html = renderToStaticMarkup(
    React.createElement(EventCard, {
      event: { ...event, date: null },
      open: false,
      onOpenChange: () => {},
    }),
  );
  assert.match(html, /Date unavailable/);
  assert.doesNotMatch(html, /Invalid Date/);
});

test('filtered empty results offer a way to clear the filters', () => {
  const data = { count: 0, analysis_count: 0, next: null, previous: null, results: [] };
  const html = renderToStaticMarkup(
    React.createElement(
      MemoryRouter,
      null,
      React.createElement(EventSidebar, {
        data,
        params: new URLSearchParams('hazard=flood'),
        onToggle: () => {},
      }),
    ),
  );
  assert.match(html, /No matching analyses/);
  assert.match(html, /href="\/explore"/);
  assert.match(html, /Clear filters/);
});

test('an empty catalog explains event linking and keeps existing analyses discoverable', () => {
  const data = { count: 0, analysis_count: 0, next: null, previous: null, results: [] };
  const html = renderToStaticMarkup(
    React.createElement(
      MemoryRouter,
      null,
      React.createElement(EventSidebar, {
        data,
        params: new URLSearchParams(),
        onToggle: () => {},
      }),
    ),
  );
  assert.match(html, /No published analyses yet/);
  assert.match(html, /Browse all analyses/);
  assert.doesNotMatch(html, /Clear filters/);
});

test('generated analysis titles separate purpose from location', () => {
  assert.deepEqual(
    analysisText({ ...event.analyses[0], title: 'Post-disaster impact \u00b7 Central' }),
    {
      title: 'Post-disaster impact',
      location: 'Central',
    },
  );
});

test('custom analysis titles remain complete', () => {
  assert.deepEqual(analysisText({ ...event.analyses[0], title: 'Assessment for Central' }), {
    title: 'Assessment for Central',
    location: '',
  });
});

const rerun = (id, createdAt, title = 'Post-disaster impact \u00b7 Nepal', extra = {}) => ({
  id,
  title,
  purpose: 'Post-disaster impact',
  notebook: 'impact',
  created_at: createdAt,
  viewer_url: `/runs/${id}/view/`,
  area: {
    id: title.endsWith('Central') ? 2 : 1,
    name: title.split(' \u00b7 ')[1],
    level: 1,
    level_label: 'Admin 1',
  },
  template_version: 1,
  summary: '',
  parameters: [],
  ...extra,
});

test('re-runs of one notebook and area are led by their run date', () => {
  const rows = analysisRows([
    rerun('b', '2026-09-03T10:00:00Z'),
    rerun('a', '2026-09-02T10:00:00Z'),
  ]);
  assert.match(rows[0].title, /^Run .*3/);
  assert.notEqual(rows[0].title, rows[1].title);
  assert.equal(rows[0].detail, 'Nepal');
  assert.equal(rows[0].context, 'Post-disaster impact');
  assert.match(rows[0].title, /UTC$/);
});

test('re-runs on the same day are told apart by their time', () => {
  const rows = analysisRows([
    rerun('b', '2026-09-02T14:24:00Z'),
    rerun('a', '2026-09-02T14:21:00Z'),
  ]);
  assert.match(rows[0].title, /UTC$/);
  assert.notEqual(rows[0].title, rows[1].title);
});

test('same-minute and same-second runs retain distinct visible labels', () => {
  const rows = analysisRows([
    rerun('a', '2026-09-02T14:24:01Z'),
    rerun('b', '2026-09-02T14:24:45Z'),
    rerun('c', '2026-09-02T14:24:45.100Z'),
  ]);
  assert.equal(new Set(rows.map((row) => row.title)).size, 3);
  assert.match(rows[1].title, /#1$/);
  assert.match(rows[2].title, /#2$/);
});

test('repeated custom titles retain the area when the date becomes the visible title', () => {
  const area = { id: 1, name: 'Nepal', level: 0, level_label: 'Country' };
  const rows = analysisRows([
    rerun('a', '2026-09-02T14:24:01Z', 'Nepal baseline', { area }),
    rerun('b', '2026-09-03T14:24:45Z', 'Nepal baseline', { area }),
  ]);
  assert.match(rows[0].title, /^Run /);
  assert.equal(rows[0].detail, 'Nepal');
  assert.equal(rows[1].detail, 'Nepal');
});

test('matching notebook titles cannot merge different notebooks or their version comparisons', () => {
  const rows = analysisRows([
    rerun('a', '2026-09-02T14:24:01Z', undefined, { notebook: 'impact-a', template_version: 1 }),
    rerun('b', '2026-09-03T14:24:45Z', undefined, { notebook: 'impact-b', template_version: 4 }),
  ]);
  assert.equal(rows[0].title, 'Nepal');
  assert.equal(rows[0].differences, '');
  assert.equal(rows[1].differences, '');
  assert.match(rows[0].detail, /Notebook: impact-a/);
  assert.match(rows[1].detail, /Notebook: impact-b/);
});

test('different notebooks sharing a custom run title remain identified', () => {
  const rows = analysisRows([
    rerun('a', '2026-09-02T14:24:01Z', 'Baseline'),
    rerun('b', '2026-09-03T14:24:45Z', 'Baseline', { notebook: 'response', purpose: 'Response' }),
  ]);
  assert.equal(rows[0].title, 'Baseline');
  assert.equal(rows[1].title, 'Baseline');
  assert.match(rows[0].detail, /Post-disaster impact/);
  assert.match(rows[1].detail, /Response/);
});

test('re-runs within the same minute add seconds', () => {
  const rows = analysisRows([
    rerun('b', '2026-09-02T14:21:40Z'),
    rerun('a', '2026-09-02T14:21:05Z'),
    rerun('c', '2026-09-02T14:30:00Z'),
  ]);
  assert.match(rows[0].title, /:21:40.*UTC$/);
  assert.match(rows[1].title, /:21:05.*UTC$/);
  assert.notEqual(rows[0].title, rows[1].title);
  assert.doesNotMatch(rows[2].title, /:30:00/);
});

test('analyses of different areas lead with their place and name the notebook below', () => {
  const rows = analysisRows([
    rerun('b', '2026-09-02T14:24:00Z'),
    rerun('a', '2026-09-02T14:21:00Z', 'Post-disaster impact \u00b7 Central'),
  ]);
  assert.equal(rows[0].title, 'Nepal / Admin 1');
  assert.equal(rows[0].detail, 'Post-disaster impact');
  assert.match(rows[0].run, /^Run .*UTC$/);
  assert.equal(rows[0].context, '');
});

test('a row with no known place keeps the notebook as its title', () => {
  const rows = analysisRows([
    rerun('b', '2026-09-02T14:24:00Z', 'Uploaded analysis', {
      area: null,
      notebook: null,
      purpose: 'Uploaded analysis',
    }),
    rerun('a', '2026-09-02T14:21:00Z', 'Post-disaster impact \u00b7 Central'),
  ]);
  assert.equal(rows[0].title, 'Uploaded analysis');
  assert.equal(rows[0].detail, '');
  assert.match(rows[0].run, /^Run .*UTC$/);
});

test('rows show only the parameters and versions that differ between re-runs', () => {
  const settings = (steps) => [
    { name: 'source', label: 'Population data', value: 'WorldPop' },
    { name: 'steps', label: 'Time steps', value: steps },
  ];
  const rows = analysisRows([
    rerun('b', '2026-09-03T10:00:00Z', undefined, {
      parameters: settings('2'),
      template_version: 2,
      summary: 'Updated extent',
    }),
    rerun('a', '2026-09-02T10:00:00Z', undefined, { parameters: settings('3') }),
  ]);
  assert.equal(rows[0].differences, 'Time steps: 2; Version 2');
  assert.equal(rows[1].differences, 'Time steps: 3; Version 1');
  assert.equal(rows[0].summary, 'Updated extent');
});

test('different notebooks are not compared with each other', () => {
  const rows = analysisRows([
    rerun('b', '2026-09-03T10:00:00Z', undefined, {
      parameters: [{ name: 'top', label: 'Top areas', value: '10' }],
    }),
    rerun('a', '2026-09-02T10:00:00Z', undefined, {
      notebook: 'response',
      purpose: 'Response',
      template_version: 4,
    }),
  ]);
  assert.deepEqual(
    rows.map((row) => row.differences),
    ['', ''],
  );
});

test('notebooks that share a title are told apart by slug, not compared', () => {
  const rows = analysisRows([
    rerun('b', '2026-09-03T10:00:00Z', undefined, {
      parameters: [{ name: 'top', label: 'Top areas', value: '10' }],
    }),
    rerun('a', '2026-09-02T10:00:00Z', undefined, {
      notebook: 'impact-v2',
      template_version: 4,
      parameters: [{ name: 'top', label: 'Top areas', value: '5' }],
    }),
  ]);

  assert.deepEqual(
    rows.map((row) => row.differences),
    ['', ''],
  );
  assert.ok(rows.every((row) => row.run));
});

test('event cards name every hazard and show a neutral tile when none is tagged', () => {
  const render = (hazards) =>
    renderToStaticMarkup(
      React.createElement(EventCard, {
        event: { ...event, hazards },
        open: false,
        onOpenChange: () => {},
      }),
    );
  const tagged = render([
    { key: 'flood', label: 'Flood' },
    { key: 'custom', label: 'Dust storm' },
  ]);
  assert.match(tagged, /data-hazard="flood"/);
  assert.match(tagged, /Dust storm/);
  assert.match(render([]), /class="hazard-tiles" aria-hidden="true"/);
});

test('map uses sidebar filters without pagination or selection state', () => {
  const params = new URLSearchParams(
    'catalog=montandon&country=NPL&hazard=flood&purpose=impact&q=Nepal&page=3&selected=e&expanded=e',
  );
  const url = new URL(exploreMapUrl(params), 'http://localhost');
  assert.equal(url.pathname, '/api/runs/event-map/');
  assert.equal(url.searchParams.get('catalog'), 'montandon');
  assert.equal(url.searchParams.get('country'), 'NPL');
  assert.equal(url.searchParams.get('notebook'), 'impact');
  assert.equal(url.searchParams.get('search'), 'Nepal');
  for (const key of ['page', 'selected', 'expanded'])
    assert.equal(url.searchParams.has(key), false);
});

test('changing a filter resets page and selection but retains other filters', () => {
  const next = changeExploreFilter(
    new URLSearchParams('catalog=montandon&country=NPL&hazard=flood&page=3&selected=e&expanded=e'),
    'hazard',
    'earthquake',
  );
  assert.equal(next.get('hazard'), 'earthquake');
  assert.equal(next.get('country'), 'NPL');
  assert.equal(next.get('catalog'), 'montandon');
  for (const key of ['page', 'selected', 'expanded']) assert.equal(next.has(key), false);
});

test('changing purpose or search clears legacy aliases', () => {
  assert.equal(
    changeExploreFilter(new URLSearchParams('notebook=old&template=old'), 'purpose', 'impact').has(
      'notebook',
    ),
    false,
  );
  assert.equal(
    changeExploreFilter(new URLSearchParams('search=old'), 'q', '').has('search'),
    false,
  );
});

test('marker selection navigates pages and preserves independently expanded cards', () => {
  const selected = selectMapEvent(new URLSearchParams('country=NPL&expanded=first'), {
    id: 'other',
    page: 3,
  });
  assert.equal(selected.get('selected'), 'other');
  assert.equal(selected.get('page'), '3');
  assert.equal(selected.get('country'), 'NPL');
  assert.deepEqual(selected.getAll('expanded'), ['first', 'other']);
  const repeated = selectMapEvent(selected, { id: 'other', page: 1 });
  assert.equal(repeated.has('page'), false);
  assert.deepEqual(repeated.getAll('expanded'), ['first', 'other']);
});

test('nearby events cluster by zoom, with event counts separate from analysis totals', () => {
  const events = [
    { id: 'a', title: 'A', position: [0, 0], analysis_count: 7, page: 1 },
    { id: 'b', title: 'B', position: [0.1, 0.1], analysis_count: 3, page: 2 },
    { id: 'c', title: 'C', position: [100, 30], analysis_count: 1, page: 3 },
    { id: 'missing', title: 'No geometry', position: null, analysis_count: 8, page: 4 },
  ];
  const index = createEventIndex(events);
  const markers = eventMarkers(index, 0);
  const cluster = markers.find((marker) => marker.clusterId !== null);

  assert.equal(markers.length, 2);
  assert.equal(cluster.eventCount, 2);
  assert.equal(cluster.analysisCount, 10);
  assert.equal(cluster.event, null);
  assert.deepEqual(
    new Set(index.getLeaves(cluster.clusterId, Infinity).map((point) => point.properties.id)),
    new Set(['a', 'b']),
  );
  const expanded = eventMarkers(index, index.getClusterExpansionZoom(cluster.clusterId));
  assert.equal(expanded.length, 3);
  assert.deepEqual(new Set(expanded.map((marker) => marker.event.id)), new Set(['a', 'b', 'c']));
  assert.equal(expanded.find((marker) => marker.id === 'b').event.page, 2);
  assert.equal(events[0].analysis_count, 7);
});

test('fit bounds use the short interval across the date line and handle missing results', () => {
  const bounds = eventBounds([{ position: [179, -10] }, { position: [-179, 20] }]);
  assert.deepEqual(bounds, [
    [179, -10],
    [181, 20],
  ]);
  assert.deepEqual(eventBounds([{ position: [85, 28] }]), [
    [85, 28],
    [85, 28],
  ]);
  assert.equal(eventBounds([]), null);
});

test('large result sets fit without exceeding JavaScript argument limits', () => {
  const events = Array.from({ length: 150000 }, (_, index) => ({
    position: [84 + index / 150000, 28],
  }));
  const bounds = eventBounds(events);
  assert.equal(bounds[0][0], 84);
  assert.ok(bounds[1][0] < 85);
  assert.equal(bounds[0][1], 28);
});

test('sidebar hover and selection highlight the containing cluster without losing membership', () => {
  const events = [
    { id: 'a', title: 'A', position: [0, 0], analysis_count: 1, page: 1 },
    { id: 'b', title: 'B', position: [0.1, 0.1], analysis_count: 1, page: 1 },
  ];
  const index = createEventIndex(events);
  assert.equal(eventMarkers(index, 0)[0].highlighted, false);
  assert.equal(eventMarkers(index, 0, 'a')[0].highlighted, true);
  assert.equal(eventMarkers(index, 0, null, 'b')[0].highlighted, true);
  assert.equal(eventMarkers(index, 0)[0].eventCount, 2);
});

test('composite layer clicks dispatch clusters and individual events to the right handlers', () => {
  const events = [
    { id: 'a', title: 'A', catalog: 'first', position: [0, 0], analysis_count: 1, page: 1 },
    { id: 'b', title: 'B', catalog: 'second', position: [0.1, 0.1], analysis_count: 1, page: 2 },
  ];
  const index = createEventIndex(events);
  const [cluster] = eventMarkers(index, 0);
  const selections = [];
  const groups = [];
  const layer = new EventClusterLayer({
    id: 'test-events',
    data: events,
    pickable: true,
    selected: null,
    hovered: null,
    onSelectEvent: (event) => selections.push(event),
    onSelectCluster: (marker, source) => groups.push({ marker, source }),
  });
  layer.state = { index, markers: [cluster], zoom: 0 };
  assert.equal(layer.onClick({ object: cluster }), true);
  assert.equal(groups[0].marker, cluster);
  assert.equal(groups[0].source, index);
  assert.equal(selections.length, 0);
  const [single] = eventMarkers(index, MAP_MAX_ZOOM);
  assert.equal(layer.onClick({ object: single }), true);
  assert.equal(selections[0], single.event);
  assert.equal(layer.onClick({}), false);
});

test('cluster rendering keeps notebook pies and selection rings for individual results', () => {
  const events = [
    { id: 'a', kind: 'event', position: [0, 0], analysis_count: 7, page: 1 },
    { id: 'b', kind: 'event', position: [0.1, 0.1], analysis_count: 3, page: 1 },
    {
      id: 'upload',
      kind: 'analysis',
      position: [100, 30],
      analysis_count: 1,
      page: 2,
      purposes: [{ title: 'Uploaded analysis', count: 1 }],
    },
  ];
  const index = createEventIndex(events);
  const markers = eventMarkers(index, 0, 'upload');
  const layer = new EventClusterLayer({
    id: 'mixed-results',
    data: events,
    selected: 'upload',
    hovered: null,
  });
  layer.state = { index, markers, zoom: 0 };
  const [pies, rings, circles, counts] = layer.renderLayers();
  assert.equal(pies.constructor.layerName, 'IconLayer');
  assert.deepEqual(
    pies.props.data.map((marker) => marker.event.id),
    ['upload'],
  );
  assert.deepEqual(pies.props.data[0].event.purposes, events[2].purposes);
  assert.equal(rings.props.getLineWidth(rings.props.data[0]), 4);
  assert.equal(rings.props.pickable, false);
  assert.equal(circles.props.data[0].resultCount, 2);
  assert.equal(counts.props.getText(counts.props.data[0]), '2');
});

test('coincident events remain an expandable group at the maximum map zoom', () => {
  const events = ['a', 'b'].map((id) => ({
    id,
    title: id,
    position: [85, 28],
    analysis_count: 1,
    page: 1,
  }));
  const index = createEventIndex(events);
  const [marker] = eventMarkers(index, MAP_MAX_ZOOM);
  assert.equal(marker.eventCount, 2);
  assert.ok(index.getClusterExpansionZoom(marker.clusterId) > MAP_MAX_ZOOM);
  assert.deepEqual(
    new Set(index.getLeaves(marker.clusterId, 50).map((point) => point.properties.id)),
    new Set(['a', 'b']),
  );
  assert.deepEqual(eventMarkers(createEventIndex([]), 0), []);
});

test('switching catalogs clears the previous event selection and page', () => {
  const params = changeExploreFilter(
    new URLSearchParams('catalog=first&page=2&selected=e'),
    'catalog',
    'second',
  );
  assert.equal(params.get('catalog'), 'second');
  assert.equal(params.has('page'), false);
  assert.equal(params.has('selected'), false);
});

test('standalone uploads open the viewer directly without pretending to be events', () => {
  const upload = {
    ...event,
    id: 'analysis:upload-1',
    kind: 'analysis',
    catalog: null,
    title: 'Uploaded assessment',
    analyses: [
      {
        ...event.analyses[0],
        title: 'Uploaded assessment',
        notebook: null,
        summary: 'Independent upload',
      },
    ],
  };
  const html = renderToStaticMarkup(
    React.createElement(AnalysisCard, { result: upload, selected: true }),
  );
  assert.match(html, /No catalog/);
  assert.match(html, /Uploaded analysis/);
  assert.match(html, /Independent upload/);
  assert.match(html, /href="\/runs\/analysis-1\/view\/"/);
  assert.match(html, /data-selected="true"/);
  assert.doesNotMatch(html, /Expand|Collapse/);
});

test('mixed clusters count results without calling standalone analyses events', () => {
  const index = createEventIndex([
    { id: 'event', kind: 'event', position: [85, 28], analysis_count: 5, page: 1 },
    { id: 'analysis', kind: 'analysis', position: [85, 28], analysis_count: 1, page: 2 },
  ]);
  const [marker] = eventMarkers(index, 0);
  assert.equal(marker.resultCount, 2);
  assert.equal(marker.eventCount, 1);
  assert.equal(marker.analysisCount, 6);
});

test('standalone map selection focuses its card without adding event expansion state', () => {
  const next = selectMapEvent(new URLSearchParams('catalog=~none'), {
    id: 'analysis:a',
    page: 2,
    kind: 'analysis',
  });
  assert.equal(next.get('selected'), 'analysis:a');
  assert.equal(next.get('page'), '2');
  assert.equal(next.has('expanded'), false);
});

test('backend filters are retained while UI state and renderer overrides are excluded', () => {
  const url = new URL(
    exploreEventsUrl(
      new URLSearchParams(
        'trigger=upload&sector=health&status=published&selected=a&expanded=a&format=api',
      ),
    ),
    'http://localhost',
  );
  assert.equal(url.searchParams.get('trigger'), 'upload');
  assert.equal(url.searchParams.get('sector'), 'health');
  assert.equal(url.searchParams.get('status'), 'published');
  assert.equal(url.searchParams.has('selected'), false);
  assert.equal(url.searchParams.has('expanded'), false);
  assert.equal(url.searchParams.has('format'), false);
});

test('selected event cards are focusable and visibly identified', () => {
  const html = renderToStaticMarkup(
    React.createElement(EventCard, { event, open: true, selected: true, onOpenChange: () => {} }),
  );
  assert.match(html, /tabindex="-1"/);
  assert.match(html, /data-selected="true"/);
});

test('a notebook keeps the same dot colour on every card', () => {
  const title = 'Post-disaster impact estimation';

  assert.equal(purposeColor(title), purposeColor(title));
  assert.match(purposeColor(title), /^[a-z]+$/);
  assert.notEqual(purposeColor(title), 'indigo');
});

test("pie slices share the circle in proportion to each notebook's analyses", () => {
  assert.deepEqual(pieSlices([1]), [[0, 1]]);
  assert.deepEqual(pieSlices([2, 1, 1]), [
    [0, 0.5],
    [0.5, 0.75],
    [0.75, 1],
  ]);
  assert.deepEqual(pieSlices([]), []);
});

test('the map legend lists each notebook once, alphabetically', () => {
  const events = [
    { purposes: [{ title: 'Impact' }, { title: 'Exposure' }] },
    { purposes: [{ title: 'Exposure' }] },
    {},
  ];

  assert.deepEqual(mapPurposes(events), ['Exposure', 'Impact']);
});
