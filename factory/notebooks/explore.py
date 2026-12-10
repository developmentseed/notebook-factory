"""Build Explore event groups and standalone analysis cards without live catalog requests."""

from collections import defaultdict
from datetime import UTC, datetime
from math import isfinite

from django.contrib.gis.db.models.functions import PointOnSurface
from django.db.models import Q
from django.urls import reverse

from factory.events import refs as event_refs
from factory.events.models import CatalogProfile, EventLinkOverride, LinkVerdict, StacItem
from factory.notebooks import parameters as run_parameters

# A tilde cannot occur in a catalog slug, so this cannot collide with a configured source.
UNCATALOGED = "~none"


def event_runs(queryset):
    """Keep viewable results; event membership is resolved from both item and run references."""
    return queryset.published().exclude(output_url="")


def _stored_events(catalog=None):
    """Index catalog-local connected references, including episode stems and explicit source links.

    Metadata comes from all stored members, independently of the current run filters. Only exact
    stored references are used: Explore does not perform geographic matching or contact a catalog.
    Staff SAME verdicts join stored items; DIFFERENT verdicts block both direct and transitive joins.
    """
    queryset = StacItem.objects.filter(catalog__is_active=True).filter(
        Q(catalog__profile=CatalogProfile.MONTANDON) | Q(roles__contains=["event"])
    )
    if catalog:
        queryset = queryset.filter(catalog__slug=catalog)
    items = list(
        queryset.annotate(map_point=PointOnSurface("geom"))
        .select_related("catalog")
        .only(
            "catalog_id",
            "catalog__slug",
            "catalog__profile",
            "collection",
            "item_id",
            "correlation_id",
            "title",
            "roles",
            "occurred_at",
            "event_refs",
            "bbox",
        )
        .order_by("pk")
    )
    parents = {item.pk: item.pk for item in items}
    references = defaultdict(set)
    item_refs = {}
    components = {item.pk: {item.pk} for item in items}
    blocked = defaultdict(set)

    def root(key):
        """Find a connected component, compressing paths for subsequent reference lookups."""
        while parents[key] != key:
            parents[key] = parents[parents[key]]
            key = parents[key]
        return key

    def join(left, right):
        """Merge components only when no staff DIFFERENT verdict separates any of their members."""
        left, right = root(left), root(right)
        if left == right:
            return
        small, large = sorted((components[left], components[right]), key=len)
        if any(blocked[pk] & large for pk in small):
            return
        parents[right] = left
        components[left].update(components.pop(right))

    for item in items:
        refs = set(item.event_refs)
        if item.catalog.profile == CatalogProfile.MONTANDON:
            refs.update(event_refs.corr_refs(item.correlation_id))
        refs.add(f"stac:{item.collection}/{item.item_id}")
        item_refs[item.pk] = refs
        for ref in sorted(refs):
            references[item.catalog_id, ref].add(item.pk)

    overrides = list(EventLinkOverride.objects.filter(catalog_id__in={i.catalog_id for i in items}))
    pairs = []
    for override in overrides:
        for left in references.get((override.catalog_id, override.disaster_ref), ()):
            for right in references.get((override.catalog_id, override.item_ref), ()):
                if left == right:
                    continue
                if override.verdict == LinkVerdict.DIFFERENT:
                    blocked[left].add(right)
                    blocked[right].add(left)
                else:
                    pairs.append((left, right))
    for left, right in pairs:
        join(left, right)
    for ids in references.values():
        representatives = []
        for pk in sorted(ids):
            for representative in representatives:
                join(representative, pk)
            if all(root(pk) != root(representative) for representative in representatives):
                representatives.append(pk)

    members = defaultdict(list)
    for item in items:
        members[root(item.pk)].append(item)
    by_item, by_ref, events = {}, defaultdict(set), {}
    identities = defaultdict(list)
    for component in members.values():
        stems = sorted(ref for i in component for ref in item_refs[i.pk] if ref.startswith("corrstem:"))
        identity = stems[0] if stems else f"item:{component[0].pk}"
        identities[component[0].catalog_id, identity].append(component)
    for (catalog_id, identity), siblings in identities.items():
        for component in siblings:
            item = next((i for i in component if "event" in i.roles), component[0])
            refs = set().union(*(item_refs[i.pk] for i in component))
            suffix = f":item:{component[0].pk}" if len(siblings) > 1 else ""
            key = f"{catalog_id}:{identity}{suffix}"
            events[key] = {
                "item": item,
                "kind": "event",
                "title": item.title or item.item_id,
                "catalog": item.catalog.slug,
                "date": item.occurred_at,
                "position": next(
                    (
                        position
                        for member in [item, *component]
                        if (position := event_position(member)) is not None
                    ),
                    None,
                ),
                "search_text": [text for i in component for text in (i.title, i.item_id, i.correlation_id)],
            }
            for member in component:
                by_item[member.pk] = key
            for ref in refs:
                by_ref[ref].add(key)
    return events, by_item, by_ref


def event_position(item):
    """Return an event's representative point from stored geometry or bounding box."""
    return stored_position(item.map_point, item.bbox)


def stored_position(point, bbox=None):
    """Prefer a valid representative point, falling back to a valid stored bounding box."""
    if point is not None and not point.empty:
        coordinates = list(point.coords)[:2]
        if (
            len(coordinates) == 2
            and all(isfinite(value) for value in coordinates)
            and -180 <= coordinates[0] <= 180
            and -90 <= coordinates[1] <= 90
        ):
            return coordinates
    if not bbox or len(bbox) not in (4, 6):
        return None
    bounds = bbox if len(bbox) == 4 else [bbox[index] for index in (0, 1, 3, 4)]
    if not all(isinstance(value, (int, float)) and isfinite(value) for value in bounds):
        return None
    west, south, east, north = bounds
    if not (-180 <= west <= 180 and -180 <= east <= 180 and -90 <= south <= north <= 90):
        return None
    east = east + 360 if east < west else east
    return [((west + east) / 2 + 180) % 360 - 180, (south + north) / 2]


def _locate_standalone_groups(runs, groups):
    """Fill locations in bulk only for standalone results that survived the search filters.

    Event-linked runs already use their event's location. Deferring these spatial operations
    avoids repeatedly processing their potentially large administrative-area geometries.
    """
    run_ids = [next(iter(group["run_ids"])) for group in groups.values() if group["kind"] == "analysis"]
    if not run_ids:
        return
    locations = (
        runs.filter(pk__in=run_ids)
        .prefetch_related(None)
        .order_by()
        .annotate(
            area_map_point=PointOnSurface("area__geom"), item_map_point=PointOnSurface("stac_item__geom")
        )
        .values("pk", "area_map_point", "item_map_point", "stac_item__bbox")
    )
    for run in locations:
        group = groups[f"analysis:{run['pk']}"]
        position = stored_position(run["area_map_point"])
        source = "analysis_area" if position is not None else None
        if position is None:
            position = stored_position(run["item_map_point"], run["stac_item__bbox"])
            source = "stac_item" if position is not None else None
        group["position"] = position
        group["position_source"] = source


def event_groups(runs, *, catalog=None, search_terms=(), search_fields=()):
    """Group event-linked runs and retain every other eligible published run as a standalone card.

    One run can explicitly reference several events. The overall analysis total counts it once,
    while each event's card includes it. Full run objects are loaded only for the requested page.
    Catalog scope is applied to event identities, including reference-only runs. Search terms must
    each match either a member's metadata or the same analysis's searchable fields.
    """
    events, by_item, by_ref = _stored_events(None if catalog == UNCATALOGED else catalog)
    groups = {}
    created_at = {}
    for run in (
        runs.prefetch_related(None)
        .order_by()
        .values(
            "pk",
            "stac_item_id",
            "stac_item__catalog_id",
            "event_refs",
            "created_at",
            "stac_item__catalog__slug",
            "stac_item__catalog__is_active",
            "display_title",
            "notebook__title",
            "area__name",
            "stac_item__title",
            "stac_item__item_id",
        )
        .distinct()
        .iterator(chunk_size=1000)
    ):
        created_at[run["pk"]] = run["created_at"]
        direct = by_item.get(run["stac_item_id"])
        keys = {direct} if direct else set()
        for ref in run["event_refs"]:
            for normalized in event_refs.parse(ref) or [ref]:
                matches = by_ref.get(normalized, set())
                if run["stac_item__catalog_id"] is not None:
                    matches = {
                        key
                        for key in matches
                        if events[key]["item"].catalog_id == run["stac_item__catalog_id"]
                    }
                keys.update({direct} if direct in matches else matches)
        if catalog == UNCATALOGED and (run["stac_item_id"] or keys):
            continue
        if not keys:
            has_catalog = run["stac_item__catalog_id"] is not None
            eligible = (
                has_catalog
                and run["stac_item__catalog__is_active"]
                and (not catalog or run["stac_item__catalog__slug"] == catalog)
            ) or (not has_catalog and catalog in (None, "", UNCATALOGED))
            if not eligible:
                continue
            title = run["display_title"] or run["notebook__title"] or "Uploaded notebook"
            target = run["area__name"] or run["stac_item__title"] or run["stac_item__item_id"]
            if not run["display_title"] and run["notebook__title"] and target:
                title = f"{title} / {target}"
            key = f"analysis:{run['pk']}"
            groups[key] = {
                "id": key,
                "kind": "analysis",
                "item": None,
                "title": title,
                "catalog": run["stac_item__catalog__slug"],
                "date": run["created_at"],
                "position": None,
                "position_source": None,
                "search_text": [],
                "run_ids": {run["pk"]},
                "latest_analysis": run["created_at"],
            }
        for key in keys:
            group = groups.setdefault(
                key, {"id": key, **events[key], "run_ids": set(), "latest_analysis": run["created_at"]}
            )
            group["run_ids"].add(run["pk"])
            group["latest_analysis"] = max(group["latest_analysis"], run["created_at"])
    for term in search_terms:
        query = Q()
        for field in search_fields:
            query |= Q(**{f"{field}__icontains": term})
        matching_runs = set(runs.filter(query).values_list("pk", flat=True))
        for group in groups.values():
            if not any(term.casefold() in text.casefold() for text in group["search_text"]):
                group["run_ids"].intersection_update(matching_runs)
    groups = {key: group for key, group in groups.items() if group["run_ids"]}
    _locate_standalone_groups(runs, groups)
    for group in groups.values():
        group["latest_analysis"] = max(created_at[pk] for pk in group["run_ids"])
    earliest = datetime.min.replace(tzinfo=UTC)
    return sorted(
        groups.values(),
        key=lambda group: (
            -(group["date"] or earliest).timestamp(),
            -group["latest_analysis"].timestamp(),
            group["id"],
        ),
    )


def event_cards(runs, groups):
    """Load the selected result page's runs and build a public, credential-free payload."""
    groups = list(groups)
    run_ids = set().union(*(group["run_ids"] for group in groups))
    page_runs = list(
        runs.filter(pk__in=run_ids)
        .defer("stac_item__raw", "stac_item__geom", "area__geom")
        .order_by("-created_at", "id")
    )
    cards = []
    for group in groups:
        analyses = [run for run in page_runs if run.pk in group["run_ids"]]
        purposes = sorted({run.notebook.title if run.notebook else "Uploaded analysis" for run in analyses})
        cards.append(
            {
                "id": group["id"],
                "kind": group["kind"],
                "title": group["title"],
                "catalog": group["catalog"],
                "date": group["date"],
                "purposes": purposes,
                "hazards": card_hazards(analyses),
                "analysis_count": len(analyses),
                "analyses": [analysis_row(run) for run in analyses],
            }
        )
    return cards


def card_hazards(runs):
    """Return the hazards tagged on these runs, once each, in the order staff gave the filter options.

    Relies on ``run_facets__option__facet`` being prefetched, as ``NotebookRun.objects.with_related()`` does.
    """
    options = {
        tag.option.pk: tag.option
        for run in runs
        for tag in run.run_facets.all()
        if tag.option.facet.key == "hazard"
    }
    return [
        {"key": option.key, "label": option.label}
        for option in sorted(options.values(), key=lambda option: (option.order, option.label))
    ]


def analysis_row(run):
    """Describe one published run, including what sets it apart from re-runs of the same notebook.

    Parameter titles come from the template version that ran, falling back to the template's current
    schema for runs made before versioning. Uploaded notebooks have neither.
    """
    source = run.template_version or run.notebook
    area = run.area
    return {
        "id": run.pk,
        "notebook": run.notebook.slug if run.notebook else None,
        "title": run.title,
        "purpose": run.notebook.title if run.notebook else "Uploaded analysis",
        "created_at": run.created_at,
        "viewer_url": reverse("web:run-view", args=[run.pk]),
        "area": {"id": area.pk, "name": area.name, "level": area.level, "level_label": area.display_level}
        if area
        else None,
        "template_version": run.template_version.number if run.template_version else None,
        "summary": run.summary,
        "parameters": run_parameters.display_values(
            source.parameter_schema if source else {}, run.parameters
        ),
    }


def map_events(groups, page_size, runs):
    """Return every matching result's marker, notebook counts and corresponding sidebar page.

    Notebook counts colour individual markers like the cards, including standalone analyses.
    """
    run_ids = set().union(*(group["run_ids"] for group in groups))
    titles = {
        pk: title or "Uploaded analysis"
        for pk, title in runs.filter(pk__in=run_ids).values_list("pk", "notebook__title")
    }
    markers = []
    for index, group in enumerate(groups):
        counts = defaultdict(int)
        for pk in group["run_ids"]:
            counts[titles[pk]] += 1
        markers.append(
            {
                "id": group["id"],
                "kind": group["kind"],
                "title": group["title"],
                "catalog": group["catalog"],
                "position_source": group.get(
                    "position_source", "event" if group["position"] is not None else None
                ),
                "position": group["position"],
                "analysis_count": len(group["run_ids"]),
                "purposes": [{"title": title, "count": counts[title]} for title in sorted(counts)],
                "page": index // page_size + 1 if page_size else 1,
            }
        )
    return markers
