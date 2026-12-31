from __future__ import annotations

import argparse

from sqlalchemy import select

from app.db.schema import require_database_schema
from app.db.session import SessionLocal, engine
from app.ingestion.real_data import backfill_market
from app.models import Market


def main() -> None:
    parser = argparse.ArgumentParser(description="Backfill historical market data.")
    parser.add_argument("--lookback-days", type=int, default=730)
    parser.add_argument("--market", action="append", dest="markets", help="Market code to backfill. Repeatable.")
    args = parser.parse_args()

    require_database_schema(engine)
    with SessionLocal() as db:
        if args.markets:
            market_codes = args.markets
        else:
            market_codes = list(db.scalars(select(Market.code).order_by(Market.code.asc())).all())

        for market_code in market_codes:
            summary = backfill_market(
                market_code,
                lookback_days=args.lookback_days,
                db=db,
            )
            db.commit()
            print(
                f"{summary['market']}: inserted={summary['inserted']} "
                f"price_points={summary['price_points_after']} "
                f"source={summary['source']}"
            )


if __name__ == "__main__":
    main()
