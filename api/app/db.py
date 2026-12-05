"""One shared Postgres connection pool for the whole api process."""

from psycopg_pool import *

from app.config import *

__all__ = ["pool", "open_db", "close_db"]

# autocommit: each log write is committed immediately, so rows show up in SQL
# while a build is still running, and a crash never loses earlier rows.
pool = AsyncConnectionPool(settings.database_url, open=False, kwargs={"autocommit": True})


async def open_db() -> None:
    await pool.open(wait=True)


async def close_db() -> None:
    await pool.close()
