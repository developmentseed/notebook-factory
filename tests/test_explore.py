from datetime import UTC, datetime

import pytest
from rest_framework.pagination import PageNumberPagination

from factory.api.views import NotebookRunViewSet
from factory.events.models import EventLinkOverride, StacCatalog, StacItem
from factory.notebooks.models import (
    AnalysisNotebook,
    NotebookRun,
    RunFacet,
    RunStatus,
    TemplateVersion,
)

pytestmark = pytest.mark.django_db
URL = "/api/runs/events/"


@pytest.fixture
def event(montandon):
    return StacItem.objects.create(
        catalog=montandon,
        collection="reference-events",
        item_id="nepal-flood",
        correlation_id="nepal-flood-2026",
        title="Flood in Nepal 2026",
        roles=["event"],
        country_codes=["NPL"],
        occurred_at=datetime(2026, 8, 25, tzinfo=UTC),
    )


@pytest.fixture
def make_run(template, nepal):
    def create(event=None, status=RunStatus.PUBLISHED, notebook=None, **kwargs):
        return NotebookRun.objects.create(
            notebook=notebook or template,
            area=nepal["a1"],
            stac_item=event,
            status=status,
            output_url="/published/example/index.html",
            **kwargs,
        )

    return create


def test_event_card_contains_only_published_matching_analyses(client, event, make_run):
    first = make_run(event)
    second = make_run(event)
    make_run(event, status=RunStatus.FAILED)
    make_run()
    response = client.get(URL)
    assert response.status_code == 200
    data = response.json()
    assert data["count"] == 2 and data["analysis_count"] == 3
    card = next(row for row in data["results"] if row["kind"] == "event")
    assert card["title"] == "Flood in Nepal 2026"
    assert card["purposes"] == ["Exposure"]
    assert card["date"].startswith("2026-08-25")
    assert card["analysis_count"] == 2
    assert {row["id"] for row in card["analyses"]} == {str(first.pk), str(second.pk)}
    assert card["analyses"][0]["viewer_url"].endswith("/view/")
    assert "api_key" not in response.content.decode()


def test_shared_correlation_ids_group_only_within_one_catalog(client, event, montandon, make_run):
    make_run(event)
    related = StacItem.objects.create(
        catalog=montandon,
        collection="hazards",
        item_id="nepal-flood-extent",
        correlation_id=event.correlation_id,
    )
    make_run(related)
    other_catalog = StacCatalog.objects.create(name="Other Montandon", slug="other", profile="montandon")
    separate = StacItem.objects.create(
        catalog=other_catalog,
        collection="reference-events",
        item_id=event.item_id,
        correlation_id=event.correlation_id,
    )
    make_run(separate)
    data = client.get(URL).json()
    assert data["count"] == 2
    assert sorted(card["analysis_count"] for card in data["results"]) == [1, 2]


def test_empty_correlation_ids_do_not_merge_unrelated_items(client, event, montandon, make_run):
    event.correlation_id = ""
    event.save()
    another = StacItem.objects.create(catalog=montandon, collection="reference-events", item_id="another")
    make_run(event)
    make_run(another)
    assert client.get(URL).json()["count"] == 2


def test_filters_change_card_contents_counts_and_purposes(client, event, make_run, hazards):
    flood = make_run(event)
    other_template = AnalysisNotebook.objects.create(slug="impact", title="Impact estimation")
    earthquake = make_run(event, notebook=other_template)
    RunFacet.objects.create(run=flood, option=hazards["flood"], source="manual")
    RunFacet.objects.create(run=earthquake, option=hazards["earthquake"], source="manual")
    data = client.get(URL, {"hazard": "flood"}).json()
    assert data["analysis_count"] == 1
    assert data["results"][0]["analysis_count"] == 1
    assert data["results"][0]["purposes"] == ["Exposure"]
    assert client.get(URL, {"notebook": "impact"}).json()["results"][0]["purposes"] == ["Impact estimation"]
    assert client.get(URL, {"country": "VNM"}).json()["count"] == 0
    assert client.get(URL, {"country": "NPL"}).json()["count"] == 1
    assert client.get(URL, {"search": "nothing matches"}).json()["count"] == 0
    assert client.get(URL, {"status": "failed"}).json()["count"] == 0


def test_generic_catalogs_are_included_but_unviewable_runs_are_excluded(
    client, event, make_run, earth_search
):
    unpublished = make_run(event)
    unpublished.output_url = ""
    unpublished.save()
    generic = StacItem.objects.create(catalog=earth_search, collection="events", item_id="event")
    make_run(generic)
    data = client.get(URL).json()
    assert data["count"] == 1 and data["analysis_count"] == 1
    assert data["results"][0]["kind"] == "analysis"
    assert data["results"][0]["catalog"] == earth_search.slug


def test_repeated_hazard_matches_do_not_duplicate_analyses(client, event, make_run, hazards):
    run = make_run(event)
    for option in hazards.values():
        RunFacet.objects.create(run=run, option=option, source="manual")
    data = client.get(URL, {"hazard": ["flood", "earthquake"]}).json()
    assert data["analysis_count"] == 1
    assert data["results"][0]["analysis_count"] == 1
    assert len(data["results"][0]["analyses"]) == 1


def test_pagination_keeps_all_analyses_of_an_event_together(client, event, montandon, make_run, monkeypatch):
    class SmallPage(PageNumberPagination):
        page_size = 1

    monkeypatch.setattr(NotebookRunViewSet, "pagination_class", SmallPage)
    for _ in range(3):
        make_run(event)
    another = StacItem.objects.create(catalog=montandon, collection="reference-events", item_id="another")
    make_run(another)
    data = client.get(URL).json()
    assert data["count"] == 2 and data["analysis_count"] == 4 and data["next"]
    assert len(data["results"]) == 1 and data["results"][0]["analysis_count"] == 3
    assert len(data["results"][0]["analyses"]) == 3
    second = client.get(URL, {"page": 2}).json()
    assert second["previous"] and second["results"][0]["analysis_count"] == 1


def test_reference_linked_analyses_appear_once_in_event_cards(client, event, make_run):
    event.event_refs = ["glide:FL-2026-000001-NPL", "glide:FL-2026-000001"]
    event.save()
    linked = make_run(event_refs=["glide:FL-2026-000001-NPL", "glide:FL-2026-000001"])
    unmatched = make_run(event_refs=["glide:FL-2099-000099"])
    direct = make_run(event, event_refs=["glide:FL-2026-000001"])
    data = client.get(URL).json()
    assert data["count"] == 2 and data["analysis_count"] == 3
    assert {
        row["id"] for row in next(row for row in data["results"] if row["kind"] == "event")["analyses"]
    } == {str(linked.pk), str(direct.pk)}

    standalone = [row for row in data["results"] if row["kind"] == "analysis"]
    assert len(standalone) == 1 and standalone[0]["analyses"][0]["id"] == str(unmatched.pk)


def test_episode_stems_group_within_catalog_only(client, event, montandon, make_run):
    event.correlation_id = "20260825-NPL-FL-1-GCDB"
    event.save()
    make_run(event)
    for catalog in [montandon, StacCatalog.objects.create(name="Other", slug="other", profile="montandon")]:
        item = StacItem.objects.create(
            catalog=catalog,
            collection="gdacs-events",
            item_id="gdacs-event-100-2",
            correlation_id="20260825-NPL-FL-2-GCDB",
        )
        make_run(item)
    data = client.get(URL).json()
    assert data["count"] == 2 and data["analysis_count"] == 3
    assert sorted(card["analysis_count"] for card in data["results"]) == [1, 2]


def test_event_metadata_is_independent_of_matching_analyses(client, event, montandon, make_run):
    hazard = StacItem.objects.create(
        catalog=montandon,
        collection="hazards",
        item_id="flood-extent",
        correlation_id=event.correlation_id,
        title="Flood extent raster",
        roles=["hazard"],
        occurred_at=datetime(2026, 8, 26, tzinfo=UTC),
    )
    impact = AnalysisNotebook.objects.create(slug="impact", title="Impact estimation")
    make_run(hazard, notebook=impact)
    # The event item has no analysis, but still supplies the card's metadata.
    data = client.get(URL, {"notebook": "impact"}).json()
    card = data["results"][0]
    assert card["title"] == event.title
    assert card["date"].startswith("2026-08-25")
    make_run(event)
    filtered = client.get(URL, {"notebook": "impact"}).json()["results"][0]
    unfiltered = client.get(URL).json()["results"][0]
    assert (filtered["id"], filtered["title"], filtered["date"]) == (
        unfiltered["id"],
        unfiltered["title"],
        unfiltered["date"],
    )
    assert filtered["analysis_count"] == 1 and unfiltered["analysis_count"] == 2


def test_shared_source_refs_merge_transitively(client, event, montandon, make_run):
    event.event_refs = ["gdacs:100"]
    event.save()
    bridge = StacItem.objects.create(
        catalog=montandon,
        collection="cems-events",
        item_id="cems-event-EMSR1",
        event_refs=["gdacs:100", "cems:EMSR1"],
    )
    sibling = StacItem.objects.create(
        catalog=montandon,
        collection="other-events",
        item_id="other-event-1",
        event_refs=["cems:EMSR1"],
    )
    for item in [event, bridge, sibling]:
        make_run(item)
    data = client.get(URL).json()
    assert data["count"] == 1 and data["results"][0]["analysis_count"] == 3


def test_analysis_linked_to_multiple_events_counts_once_overall(client, event, montandon, make_run):
    event.event_refs = ["gdacs:100"]
    event.save()
    StacItem.objects.create(
        catalog=montandon, collection="other-events", item_id="other-event-2", event_refs=["gdacs:200"]
    )
    run = make_run(event_refs=["gdacs:100", "gdacs:200"])
    data = client.get(URL).json()
    assert data["count"] == 2 and data["analysis_count"] == 1
    assert all(
        card["analysis_count"] == 1 and card["analyses"][0]["id"] == str(run.pk) for card in data["results"]
    )


def test_catalog_filter_scopes_reference_matches_and_keeps_reference_only_runs(client, event, make_run):
    event.event_refs = ["gdacs:100"]
    event.save()
    other_catalog = StacCatalog.objects.create(name="Other", slug="other", profile="montandon")
    StacItem.objects.create(
        catalog=other_catalog,
        collection=event.collection,
        item_id=event.item_id,
        correlation_id=event.correlation_id,
        event_refs=event.event_refs,
    )
    direct = make_run(event, event_refs=["gdacs:100"])
    linked = make_run(event_refs=["gdacs:100"])
    data = client.get(URL, {"catalog": event.catalog.slug}).json()
    assert data["count"] == 1 and data["analysis_count"] == 2
    assert data["results"][0]["catalog"] == event.catalog.slug
    assert {r["id"] for r in data["results"][0]["analyses"]} == {str(direct.pk), str(linked.pk)}
    unfiltered = client.get(URL).json()
    other = next(card for card in unfiltered["results"] if card["catalog"] == "other")
    assert {r["id"] for r in other["analyses"]} == {str(linked.pk)}


def test_staff_different_verdict_splits_shared_references_without_duplicate_ids(
    client, event, montandon, make_run
):
    from factory.events.refs import corr_refs

    event.event_refs = corr_refs(event.correlation_id)
    event.save()
    another = StacItem.objects.create(
        catalog=montandon,
        collection=event.collection,
        item_id="another-event",
        correlation_id=event.correlation_id,
        event_refs=event.event_refs,
    )
    first = make_run(event, event_refs=event.event_refs)
    second = make_run(another, event_refs=another.event_refs)
    EventLinkOverride.objects.create(
        catalog=montandon,
        disaster_ref=f"stac:{event.collection}/{event.item_id}",
        item_ref=f"stac:{another.collection}/{another.item_id}",
        verdict="different",
    )
    data = client.get(URL).json()
    assert data["count"] == 2 and data["analysis_count"] == 2
    assert len({card["id"] for card in data["results"]}) == 2
    assert {tuple(row["id"] for row in card["analyses"]) for card in data["results"]} == {
        (str(first.pk),),
        (str(second.pk),),
    }


def test_staff_different_verdict_survives_transitive_shared_reference(client, event, montandon, make_run):
    event.event_refs = ["gdacs:100"]
    event.save()
    bridge = StacItem.objects.create(
        catalog=montandon,
        collection="events",
        item_id="bridge",
        event_refs=["gdacs:100", "cems:EMSR1"],
    )
    excluded = StacItem.objects.create(
        catalog=montandon,
        collection="events",
        item_id="excluded",
        event_refs=["cems:EMSR1"],
    )
    for item in [event, bridge, excluded]:
        make_run(item)
    EventLinkOverride.objects.create(
        catalog=montandon,
        disaster_ref=f"stac:{event.collection}/{event.item_id}",
        item_ref="stac:events/excluded",
        verdict="different",
    )
    data = client.get(URL).json()
    assert data["count"] == 2
    assert sorted(card["analysis_count"] for card in data["results"]) == [1, 2]


def test_staff_same_verdict_joins_unrelated_stored_items(client, event, montandon, make_run):
    other = StacItem.objects.create(catalog=montandon, collection="events", item_id="other")
    make_run(event)
    make_run(other)
    EventLinkOverride.objects.create(
        catalog=montandon,
        disaster_ref=f"stac:{event.collection}/{event.item_id}",
        item_ref="stac:events/other",
        verdict="same",
    )
    data = client.get(URL).json()
    assert data["count"] == 1 and data["results"][0]["analysis_count"] == 2


def test_search_finds_reference_linked_analysis_by_event_title(client, event, make_run):
    linked = make_run(event_refs=[f"stac:{event.collection}/{event.item_id}"])
    data = client.get(URL, {"search": '"Flood in Nepal"'}).json()
    assert data["count"] == 1 and data["analysis_count"] == 1
    assert data["results"][0]["analyses"][0]["id"] == str(linked.pk)
    assert client.get(URL, {"search": "Nonexistent"}).json()["count"] == 0


def test_search_combines_event_metadata_with_matching_analysis_fields(client, event, make_run):
    first = make_run(event, display_title="School assessment")
    make_run(event, display_title="Hospital assessment")
    data = client.get(URL, {"search": "Flood School"}).json()
    assert data["analysis_count"] == 1
    assert data["results"][0]["analyses"][0]["id"] == str(first.pk)
    assert client.get(URL, {"search": "School Hospital"}).json()["count"] == 0


MAP_URL = "/api/runs/event-map/"


def test_map_uses_valid_stored_coordinates_and_same_filter_counts(client, event, make_run, hazards):
    from django.contrib.gis.geos import Point

    event.geom = Point(85.3, 27.7, srid=4326)
    event.save()
    run = make_run(event)
    RunFacet.objects.create(run=run, option=hazards["flood"], source="manual")
    for query in [{}, {"hazard": "flood"}, {"hazard": "earthquake"}, {"search": "Flood"}, {"country": "VNM"}]:
        markers = client.get(MAP_URL, query).json()
        cards = client.get(URL, {**query, "catalog": event.catalog.slug}).json()
        assert (markers["count"], markers["analysis_count"]) == (cards["count"], cards["analysis_count"])
        assert {m["id"] for m in markers["results"]} == {c["id"] for c in cards["results"]}
    marker = client.get(MAP_URL).json()["results"][0]
    assert marker["position"] == [85.3, 27.7] and marker["page"] == 1


def test_analyses_carry_their_notebook_slug_and_uploads_have_none(client, event, make_run):
    make_run(event)
    upload = make_run(event)
    NotebookRun.objects.filter(pk=upload.pk).update(notebook=None, trigger="upload")
    slugs = sorted(row["notebook"] or "" for row in client.get(URL).json()["results"][0]["analyses"])
    assert slugs == ["", "exposure"]


def test_map_markers_count_analyses_per_notebook(client, event, make_run):
    impact = AnalysisNotebook.objects.create(slug="impact", title="Impact estimation")
    make_run(event)
    make_run(event)
    make_run(event, notebook=impact)
    marker = client.get(MAP_URL).json()["results"][0]
    assert marker["purposes"] == [
        {"title": "Exposure", "count": 2},
        {"title": "Impact estimation", "count": 1},
    ]
    assert client.get(MAP_URL, {"notebook": "impact"}).json()["results"][0]["purposes"] == [
        {"title": "Impact estimation", "count": 1}
    ]


def test_standalone_map_markers_keep_notebook_counts(client, make_run):
    """The merged map contract gives standalone runs and uploads the same notebook pie data."""
    analysis = make_run()
    upload = make_run()
    NotebookRun.objects.filter(pk=upload.pk).update(notebook=None, trigger="upload")
    markers = {marker["id"]: marker for marker in client.get(MAP_URL).json()["results"]}
    assert markers[f"analysis:{analysis.pk}"]["purposes"] == [{"title": "Exposure", "count": 1}]
    assert markers[f"analysis:{upload.pk}"]["purposes"] == [{"title": "Uploaded analysis", "count": 1}]
    assert all(marker["kind"] == "analysis" for marker in markers.values())


def test_map_returns_all_pages_and_correct_card_page(client, event, montandon, make_run, monkeypatch):
    class SmallPage(PageNumberPagination):
        page_size = 1

    monkeypatch.setattr(NotebookRunViewSet, "pagination_class", SmallPage)
    make_run(event)
    another = StacItem.objects.create(catalog=montandon, collection="events", item_id="another")
    make_run(another)
    markers = client.get(MAP_URL, {"page": 2}).json()["results"]
    assert len(markers) == 2 and [m["page"] for m in markers] == [1, 2]
    for marker in markers:
        cards = client.get(URL, {"page": marker["page"], "catalog": montandon.slug}).json()
        assert cards["results"][0]["id"] == marker["id"]


def test_map_retains_events_without_locations(client, event, make_run):
    make_run(event)
    data = client.get(MAP_URL).json()
    assert data["count"] == 1 and data["results"][0]["position"] is None


def test_map_location_stays_inside_a_concave_polygon(client, event, make_run):
    from django.contrib.gis.geos import Point, Polygon

    polygon = Polygon(((0, 0), (4, 0), (4, 4), (3, 4), (3, 1), (1, 1), (1, 4), (0, 4), (0, 0)), srid=4326)
    event.geom = polygon
    event.save()
    make_run(event)
    position = client.get(MAP_URL).json()["results"][0]["position"]
    assert polygon.covers(Point(*position))
    assert not polygon.covers(polygon.centroid)


def test_map_bbox_fallback_handles_antimeridian(client, event, make_run):
    event.bbox = [170, -10, -170, 10]
    event.save()
    make_run(event)
    assert client.get(MAP_URL).json()["results"][0]["position"] == [-180, 0]


def test_cards_and_map_use_all_active_montandon_sources_by_default(client, event, make_run):
    make_run(event)
    other_catalog = StacCatalog.objects.create(name="Other", slug="other", profile="montandon")
    other = StacItem.objects.create(catalog=other_catalog, collection="events", item_id="other")
    make_run(other)
    for endpoint in [URL, MAP_URL]:
        default = client.get(endpoint).json()
        assert default["count"] == 2
        assert {row["title"] for row in default["results"]} == {event.title, "other"}
        chosen = client.get(endpoint, {"catalog": "other"}).json()
        assert chosen["count"] == 1 and chosen["results"][0]["title"] == "other"
    other_catalog.is_active = False
    other_catalog.save()
    for endpoint in [URL, MAP_URL]:
        assert client.get(endpoint, {"catalog": "other"}).json()["count"] == 0
        assert client.get(endpoint, {"catalog": "missing"}).json()["count"] == 0
        assert client.get(endpoint).json()["count"] == 1


def test_explore_options_reuse_registered_choices_without_credentials(
    client, event, template, hazards, nepal
):
    event.catalog.api_key = "private-example-key"
    event.catalog.save()
    response = client.get("/api/runs/explore-options/")
    data = response.json()
    assert data["catalog"] is None
    assert data["catalogs"] == [{"slug": event.catalog.slug, "name": event.catalog.name}]
    chosen = client.get("/api/runs/explore-options/", {"catalog": event.catalog.slug}).json()
    assert chosen["catalog"] == data["catalogs"][0]
    assert {"iso3": "NPL", "name": "Nepal"} in data["countries"]
    assert {"key": "flood", "label": hazards["flood"].label} in data["hazards"]
    assert {"slug": template.slug, "title": template.title} in data["templates"]
    assert "private-example-key" not in response.content.decode()
    assert "api_key" not in response.content.decode()


def test_explore_options_and_map_are_empty_without_active_catalog(client, montandon):
    montandon.is_active = False
    montandon.save()
    assert client.get("/api/runs/explore-options/").json()["catalog"] is None
    assert client.get("/api/runs/explore-options/").json()["catalogs"] == []
    assert client.get(URL).json()["count"] == 0
    assert client.get(MAP_URL).json() == {"count": 0, "analysis_count": 0, "results": []}


def test_catalog_selection_does_not_reassign_other_catalogs_runs(client, event, make_run):
    other_catalog = StacCatalog.objects.create(name="Other", slug="other", profile="montandon")
    other = StacItem.objects.create(
        catalog=other_catalog,
        collection=event.collection,
        item_id=event.item_id,
        correlation_id=event.correlation_id,
    )
    refs = [f"corr:{event.correlation_id}"]
    first = make_run(event, event_refs=refs)
    second = make_run(other, event_refs=refs)
    reference_only = make_run(event_refs=refs)
    for catalog, own, excluded in [
        (event.catalog, first, second),
        (other_catalog, second, first),
    ]:
        query = {"catalog": catalog.slug}
        cards = client.get(URL, query).json()
        markers = client.get(MAP_URL, query).json()
        assert cards["count"] == markers["count"] == 1
        assert cards["analysis_count"] == markers["analysis_count"] == 2
        ids = {row["id"] for row in cards["results"][0]["analyses"]}
        assert ids == {str(own.pk), str(reference_only.pk)}
        assert str(excluded.pk) not in ids


def test_catalog_choices_include_every_active_profile(client, montandon, earth_search):
    StacCatalog.objects.create(name="Disabled", slug="disabled", profile="montandon", is_active=False)
    other = StacCatalog.objects.create(name="Other", slug="other", profile="montandon")
    choices = client.get("/api/runs/explore-options/").json()["catalogs"]
    assert {choice["slug"] for choice in choices} == {montandon.slug, other.slug, earth_search.slug}


def test_uploads_without_catalogs_or_locations_are_discoverable(client):
    upload = NotebookRun.objects.create(
        trigger="upload",
        status=RunStatus.PUBLISHED,
        display_title="Independent assessment",
        output_url="/published/upload/index.html",
        summary="Uploaded elsewhere",
    )
    cards = client.get(URL).json()
    markers = client.get(MAP_URL).json()
    assert cards["count"] == markers["count"] == 1
    assert cards["analysis_count"] == markers["analysis_count"] == 1
    card = cards["results"][0]
    assert card["kind"] == "analysis" and card["catalog"] is None
    assert card["title"] == upload.title
    assert card["analyses"][0]["notebook"] is None
    assert card["analyses"][0]["summary"] == "Uploaded elsewhere"
    assert markers["results"][0]["position"] is None
    assert markers["results"][0]["position_source"] is None
    assert client.get(URL, {"catalog": "~none"}).json()["count"] == 1
    assert client.get(URL, {"catalog": "missing"}).json()["count"] == 0


def test_standalone_analyses_use_their_analysis_area(client, make_run, nepal):
    from django.contrib.gis.geos import Point

    run = make_run(display_title="Regional risk assessment")
    marker = client.get(MAP_URL).json()["results"][0]
    assert marker["id"] == f"analysis:{run.pk}"
    assert marker["kind"] == "analysis" and marker["catalog"] is None
    assert marker["position_source"] == "analysis_area"
    assert nepal["a1"].geom.covers(Point(*marker["position"]))


def test_generic_item_without_event_role_is_not_an_invented_event(client, earth_search, template):
    from django.contrib.gis.geos import Point

    item = StacItem.objects.create(
        catalog=earth_search,
        collection="sentinel-2",
        item_id="scene",
        title="Satellite scene",
        geom=Point(85, 28, srid=4326),
    )
    run = NotebookRun.objects.create(
        notebook=template,
        stac_item=item,
        status=RunStatus.PUBLISHED,
        output_url="/published/scene/index.html",
    )
    cards = client.get(URL, {"catalog": earth_search.slug}).json()
    marker = client.get(MAP_URL, {"catalog": earth_search.slug}).json()["results"][0]
    assert cards["results"][0]["kind"] == "analysis"
    assert cards["results"][0]["analyses"][0]["id"] == str(run.pk)
    assert marker["position"] == [85, 28]
    assert marker["position_source"] == "stac_item"
    assert client.get(URL, {"catalog": "~none"}).json()["count"] == 0


def test_generic_catalog_can_explicitly_identify_events(client, earth_search, make_run):
    item = StacItem.objects.create(
        catalog=earth_search,
        collection="events",
        item_id="incident",
        title="Generic event",
        roles=["event"],
    )
    make_run(item)
    make_run(item)
    cards = client.get(URL).json()
    assert cards["count"] == 1 and cards["analysis_count"] == 2
    assert cards["results"][0]["kind"] == "event"
    assert cards["results"][0]["title"] == "Generic event"


def test_catalog_filter_excludes_unassigned_runs_and_keeps_reference_links(client, event, make_run):
    direct = make_run(event)
    linked = make_run(event_refs=[f"corr:{event.correlation_id}"])
    unassigned = make_run(display_title="Independent")
    cards = client.get(URL, {"catalog": event.catalog.slug}).json()
    ids = {row["id"] for card in cards["results"] for row in card["analyses"]}
    assert ids == {str(direct.pk), str(linked.pk)}
    unassigned_cards = client.get(URL, {"catalog": "~none"}).json()
    assert unassigned_cards["count"] == 1
    assert unassigned_cards["results"][0]["analyses"][0]["id"] == str(unassigned.pk)


def test_standalone_filters_search_and_map_use_the_same_results(client, make_run, hazards):
    keep = make_run(display_title="School assessment", trigger="upload")
    make_run(display_title="Hospital assessment")
    RunFacet.objects.create(run=keep, option=hazards["flood"], source="manual")
    for query in [{"search": "School"}, {"hazard": "flood"}, {"country": "NPL", "search": "School"}]:
        cards = client.get(URL, query).json()
        markers = client.get(MAP_URL, query).json()
        assert cards["count"] == markers["count"] == 1
        assert cards["analysis_count"] == markers["analysis_count"] == 1
        assert cards["results"][0]["analyses"][0]["id"] == str(keep.pk)
        assert cards["results"][0]["id"] == markers["results"][0]["id"]


def test_mixed_results_share_pagination_and_do_not_duplicate_event_runs(
    client, event, make_run, earth_search, monkeypatch
):
    class SmallPage(PageNumberPagination):
        page_size = 1

    monkeypatch.setattr(NotebookRunViewSet, "pagination_class", SmallPage)
    event_run = make_run(event)
    independent = make_run()
    item = StacItem.objects.create(catalog=earth_search, collection="scenes", item_id="scene")
    scene_run = make_run(item)
    markers = client.get(MAP_URL).json()
    assert markers["count"] == 3 and markers["analysis_count"] == 3
    ids = []
    for marker in markers["results"]:
        cards = client.get(URL, {"page": marker["page"]}).json()
        assert len(cards["results"]) == 1
        assert cards["results"][0]["id"] == marker["id"]
        ids.extend(row["id"] for row in cards["results"][0]["analyses"])
    assert len(ids) == len(set(ids)) == 3
    assert set(ids) == {str(event_run.pk), str(independent.pk), str(scene_run.pk)}


def test_inactive_generic_catalog_does_not_become_uncataloged(client, earth_search, make_run):
    item = StacItem.objects.create(catalog=earth_search, collection="scenes", item_id="scene")
    make_run(item)
    earth_search.is_active = False
    earth_search.save()
    for endpoint in [URL, MAP_URL]:
        for query in [{}, {"catalog": earth_search.slug}, {"catalog": "~none"}]:
            assert client.get(endpoint, query).json()["count"] == 0


def test_invalid_geometry_point_falls_back_to_a_valid_stac_bbox(client, earth_search, template):
    from django.contrib.gis.geos import Point

    item = StacItem.objects.create(
        catalog=earth_search,
        collection="scenes",
        item_id="scene",
        geom=Point(200, 28, srid=4326),
        bbox=[84, 27, 86, 29],
    )
    NotebookRun.objects.create(
        notebook=template,
        stac_item=item,
        status=RunStatus.PUBLISHED,
        output_url="/published/scene/index.html",
    )
    marker = client.get(MAP_URL).json()["results"][0]
    assert marker["position"] == [85, 28]
    assert marker["position_source"] == "stac_item"


def test_standalone_location_loading_does_not_add_queries_per_run(
    client, make_run, django_assert_max_num_queries
):
    make_run()
    with django_assert_max_num_queries(100) as small:
        client.get(URL)
    for _ in range(8):
        make_run()
    with django_assert_max_num_queries(len(small.captured_queries)):
        client.get(URL)


def test_cards_describe_each_analysis_so_reruns_can_be_told_apart(client, event, make_run, template, nepal):
    # The run's own version titles its parameters, not the template's newer schema.
    version = TemplateVersion.objects.create(
        notebook=template,
        number=3,
        notebook_path="exposure/notebook.ipynb",
        parameter_schema={"properties": {"threshold": {"type": "number", "title": "Cut-off"}}},
    )
    make_run(event, template_version=version, summary="Second pass", parameters={"threshold": 2})
    row = client.get(URL).json()["results"][0]["analyses"][0]
    area = nepal["a1"]
    assert row["area"] == {"id": area.pk, "name": area.name, "level": 1, "level_label": "Admin 1"}
    assert row["notebook"] == template.slug
    assert row["template_version"] == 3
    assert row["summary"] == "Second pass"
    assert row["parameters"] == [{"name": "threshold", "label": "Cut-off", "value": "2"}]


def test_runs_from_before_versioning_use_the_template_schema(client, event, make_run, template):
    make_run(event, parameters={"threshold": 0.5, "verbose": True})
    row = client.get(URL).json()["results"][0]["analyses"][0]
    assert row["template_version"] is None
    shown = [(row["label"], row["value"]) for row in row["parameters"]]
    assert shown == [("Threshold", "0.5"), ("Verbose", "Yes")]


def test_analyses_without_area_version_or_parameters_stay_explicit(client, event, template):
    NotebookRun.objects.create(
        notebook=template,
        stac_item=event,
        status=RunStatus.PUBLISHED,
        output_url="/published/example/index.html",
    )
    row = client.get(URL).json()["results"][0]["analyses"][0]
    assert row["area"] is None and row["template_version"] is None
    assert row["summary"] == "" and row["parameters"] == []


def test_card_hazards_follow_matching_analyses_in_option_order(client, event, make_run, hazards):
    flood, quake = make_run(event), make_run(event)
    RunFacet.objects.create(run=flood, option=hazards["flood"], source="manual")
    RunFacet.objects.create(run=quake, option=hazards["flood"], source="manual")
    RunFacet.objects.create(run=quake, option=hazards["earthquake"], source="manual")
    expected = [
        {"key": option.key, "label": option.label}
        for option in sorted(hazards.values(), key=lambda option: (option.order, option.label))
    ]
    assert client.get(URL).json()["results"][0]["hazards"] == expected
    filtered = client.get(URL, {"hazard": "earthquake"}).json()["results"][0]
    assert {hazard["key"] for hazard in filtered["hazards"]} == {"flood", "earthquake"}


def test_card_details_do_not_add_queries_per_analysis(
    client, event, make_run, hazards, django_assert_max_num_queries
):
    for _ in range(2):
        RunFacet.objects.create(run=make_run(event), option=hazards["flood"], source="manual")
    with django_assert_max_num_queries(100) as small:
        client.get(URL)
    for _ in range(8):
        RunFacet.objects.create(run=make_run(event), option=hazards["flood"], source="manual")
    with django_assert_max_num_queries(len(small.captured_queries)):
        client.get(URL)
