"""Start-up set-up: the market list and the demo login. No market data.

Prices and the rest come from `real_data.py`. This module used to write
generated prices, articles, alerts and forecasts; do not bring that back.
"""
from __future__ import annotations

import logging

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.ingestion.provenance import curve_source
from app.ingestion.real_data import latest_real_price_at, market_data_status
from app.models import Market, User, UserWatchlist

logger = logging.getLogger(__name__)


MARKET_DEFINITIONS = [
    {
        "name": "ERCOT North Hub",
        "code": "ERCOT_NORTH",
        "commodity_type": "power",
        "region": "Texas",
        "timezone": "America/Chicago",
        "metadata_json": {
            "nodes": ["HB_NORTH"],
            "market_type": "day_ahead_and_real_time",
            "launch_tier": "core",
        },
    },
    {
        "name": "ERCOT Houston Hub",
        "code": "ERCOT_HOUSTON",
        "commodity_type": "power",
        "region": "Texas",
        "timezone": "America/Chicago",
        "metadata_json": {
            "nodes": ["HB_HOUSTON"],
            "market_type": "day_ahead_and_real_time",
            "launch_tier": "core",
        },
    },
    {
        "name": "PJM Western Hub",
        "code": "PJM_WESTERN_HUB",
        "commodity_type": "power",
        "region": "U.S. East Coast",
        "timezone": "America/New_York",
        "metadata_json": {
            "nodes": ["PJM_WEST"],
            "market_type": "day_ahead_and_real_time",
            "launch_tier": "expansion",
            "market_family": "PJM",
        },
    },
    {
        "name": "NYISO Zone J",
        "code": "NYISO_ZONE_J",
        "commodity_type": "power",
        "region": "U.S. East Coast",
        "timezone": "America/New_York",
        "metadata_json": {
            "nodes": ["ZONE_J"],
            "market_type": "day_ahead_and_real_time",
            "launch_tier": "expansion",
            "market_family": "NYISO",
        },
    },
    {
        "name": "ISO-NE Mass Hub",
        "code": "ISONE_MASS_HUB",
        "commodity_type": "power",
        "region": "U.S. East Coast",
        "timezone": "America/New_York",
        "metadata_json": {
            "nodes": ["MASS_HUB"],
            "market_type": "day_ahead_and_real_time",
            "launch_tier": "expansion",
            "market_family": "ISO-NE",
        },
    },
    {
        "name": "Great Britain Power Market",
        "code": "GB_POWER",
        "commodity_type": "power",
        "region": "United Kingdom",
        "timezone": "Europe/London",
        "metadata_json": {
            "nodes": ["GB_DA"],
            "market_type": "day_ahead",
            "launch_tier": "expansion",
            "market_family": "GB",
        },
    },
    {
        "name": "EPEX Germany Day-Ahead",
        "code": "EPEX_DE",
        "commodity_type": "power",
        "region": "Germany",
        "timezone": "Europe/Berlin",
        "metadata_json": {
            "nodes": ["EPEX_DE_LU"],
            "market_type": "day_ahead",
            "launch_tier": "expansion",
            "market_family": "EPEX",
        },
    },
    {
        "name": "EPEX France Day-Ahead",
        "code": "EPEX_FR",
        "commodity_type": "power",
        "region": "France",
        "timezone": "Europe/Paris",
        "metadata_json": {
            "nodes": ["EPEX_FR"],
            "market_type": "day_ahead",
            "launch_tier": "expansion",
            "market_family": "EPEX",
        },
    },
    {
        "name": "Nord Pool SE3",
        "code": "NORDPOOL_SE3",
        "commodity_type": "power",
        "region": "Nordics",
        "timezone": "Europe/Stockholm",
        "metadata_json": {
            "nodes": ["SE3"],
            "market_type": "day_ahead",
            "launch_tier": "expansion",
            "market_family": "Nord Pool",
        },
    },
]


def seed_database(db: Session) -> None:
    """Create any missing markets and the demo user. Makes no network calls."""
    markets = {market.code: market for market in db.scalars(select(Market)).all()}
    for definition in MARKET_DEFINITIONS:
        code = definition["code"]
        market = markets.get(code)
        if market is None:
            market = Market(
                name=definition["name"],
                code=code,
                commodity_type=definition["commodity_type"],
                region=definition["region"],
                timezone=definition["timezone"],
                metadata_json={},
            )
            db.add(market)
            db.flush()
            markets[code] = market
        metadata = {**(market.metadata_json or {}), **definition["metadata_json"]}
        metadata.pop("profile", None)  # shape settings of the removed generator
        metadata["curve_source"] = curve_source(code)
        metadata["data_status"] = market_data_status(code, latest_real_price_at(db, market.id))
        if market.metadata_json != metadata:
            market.metadata_json = metadata

    _sync_demo_user(db, markets["GB_POWER"])
    db.commit()


def _sync_demo_user(db: Session, watched: Market) -> None:
    from app.services.auth import hash_password, verify_password

    settings = get_settings()
    demo_email = settings.demo_user_email.lower()
    demo_user = db.scalar(select(User).where(User.email == demo_email))
    if demo_user:
        # Keep the demo login in step with DEMO_USER_PASSWORD. Without this,
        # changing the env var after first seed leaves the old hash in place
        # and the frontend proxy's auto-login is rejected forever.
        if not verify_password(settings.demo_user_password, demo_user.password_hash):
            demo_user.password_hash = hash_password(settings.demo_user_password)
        return
    demo_user = User(
        email=demo_email,
        password_hash=hash_password(settings.demo_user_password),
        organisation="3x Demo",
        role="analyst",
    )
    db.add(demo_user)
    db.flush()
    db.add(
        UserWatchlist(
            user_id=demo_user.id,
            market_id=watched.id,
            configuration_json={"alert_preferences": ["spike_risk", "outage", "policy"]},
        )
    )
