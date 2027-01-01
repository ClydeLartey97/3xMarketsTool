"""Figures measured from published data: hedges, wind, outages and the GB grid."""
from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.db.session import get_db
from app.ingestion.news_rss import ENERGY_RSS_FEEDS
from app.ingestion.provenance import real_articles
from app.measured import store
from app.models import Market, NewsArticle
from app.services.auth import current_user

router = APIRouter(dependencies=[Depends(current_user)])


def _stored(db: Session, name: str) -> dict[str, Any]:
    found = store.read(db, name)
    if found is None:
        raise HTTPException(status_code=404, detail="Not worked out yet. It is added with the next data update.")
    payload, computed_at = found
    return {"computed_at": computed_at, **payload}


@router.get("/measured/hedges", response_model=dict[str, Any])
def get_hedges(db: Session = Depends(get_db)) -> dict[str, Any]:
    """For each market, how well selling each other market cut its daily swings."""
    body = _stored(db, "hedges")
    names = dict(db.execute(select(Market.code, Market.name)).all())
    body["markets"] = {
        code: [{**item, "market_name": names.get(item["market_code"], item["market_code"])} for item in partners]
        for code, partners in body["markets"].items()
    }
    return body


@router.get("/measured/wind", response_model=dict[str, Any])
def get_wind_effect(db: Session = Depends(get_db)) -> dict[str, Any]:
    """What a change in wind has done to prices in Germany and Great Britain."""
    return _stored(db, "wind_effect")


@router.get("/measured/outages", response_model=dict[str, Any])
def get_outages(db: Session = Depends(get_db)) -> dict[str, Any]:
    """GB outages under way, past price changes, and how well return dates held."""
    return _stored(db, "gb_outages")


@router.get("/news/feeds", response_model=list[dict[str, Any]])
def get_news_feeds(db: Session = Depends(get_db)) -> list[dict[str, Any]]:
    """The news feeds the site reads, and how many articles it holds from each."""
    held = {
        name: (count, newest)
        for name, count, newest in db.execute(
            select(NewsArticle.source_name, func.count(), func.max(NewsArticle.published_at))
            .where(real_articles())
            .group_by(NewsArticle.source_name)
        )
    }
    return [
        {
            "name": feed["name"],
            "url": feed["url"],
            "kind": feed["kind"],
            "articles": held.get(feed["name"], (0, None))[0],
            "newest": held.get(feed["name"], (0, None))[1],
        }
        for feed in ENERGY_RSS_FEEDS
    ]


@router.get("/grid/gb", response_model=dict[str, Any])
def get_gb_grid(db: Session = Depends(get_db)) -> dict[str, Any]:
    """Flow and limit at each GB grid boundary, and the flow on each cable abroad."""
    from app.measured.gb_grid import current_grid

    found = current_grid(db)
    if found is None:
        raise HTTPException(status_code=503, detail="The grid operator's data could not be read.")
    payload, read_at = found
    return {"read_at": read_at, **payload}
