from app.events.extractor import extract_primary_event


def test_extract_generator_outage_event() -> None:
    event = extract_primary_event(
        "ERCOT generator outage removes 900 MW in North Hub",
        "A forced outage took a large thermal unit offline during the evening ramp.",
    )

    assert event is not None
    assert event.event_type == "generator_outage"
    assert event.severity == "high"
    assert event.price_direction == "bullish"
    assert event.zone == "ERCOT"
    assert event.node == "North Hub"
    assert event.magnitude_mw == 900
    # The article gives no times, so none are made up.
    assert event.start_time is None
    assert event.expected_end_time is None
    assert event.duration_hours_estimate is None
    assert event.analogue_event_ids == []
    assert event.classifier_version == "heuristic-v3"


def test_irrelevant_article_returns_none() -> None:
    event = extract_primary_event(
        "Company announces quarterly earnings",
        "The release discussed software subscriptions and had no grid operations details.",
    )
    assert event is None


def test_region_is_not_guessed_from_part_of_a_word() -> None:
    event = extract_primary_event(
        "Duke Energy reports a generator outage",
        "A forced outage hit a coal unit. Remaining capacity is adequate.",
    )
    assert event is not None
    assert event.affected_region == "Region not stated"
