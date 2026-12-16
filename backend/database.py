import os
import time
import threading
import psycopg2
from psycopg2 import pool
from dotenv import load_dotenv

load_dotenv()

DATABASE_URL = os.getenv("DATABASE_URL")

_pool_lock = threading.Lock()
_db_pool = None
_conn_last_used = {}


def _get_pool():
    global _db_pool
    if _db_pool is None:
        with _pool_lock:
            if _db_pool is None:
                _db_pool = pool.ThreadedConnectionPool(
                    minconn=1,
                    maxconn=15,
                    dsn=DATABASE_URL,
                    keepalives=1,
                    keepalives_idle=20,
                    keepalives_interval=10,
                    keepalives_count=3,
                )
    return _db_pool


class _PooledConnection:
    def __init__(self, db_pool, conn):
        self._pool = db_pool
        self._conn = conn
        self._returned = False

    def cursor(self, *args, **kwargs):
        return self._conn.cursor(*args, **kwargs)

    def commit(self):
        return self._conn.commit()

    def rollback(self):
        return self._conn.rollback()

    def close(self):
        if self._returned:
            return
        self._returned = True
        try:
            if self._conn.closed:
                _conn_last_used.pop(id(self._conn), None)
                self._pool.putconn(self._conn, close=True)
            else:
                try:
                    self._conn.rollback()
                except Exception:
                    _conn_last_used.pop(id(self._conn), None)
                    self._pool.putconn(self._conn, close=True)
                    return
                _conn_last_used[id(self._conn)] = time.time()
                self._pool.putconn(self._conn)
        except Exception:
            try:
                self._conn.close()
            except Exception:
                pass

    def __getattr__(self, name):
        return getattr(self._conn, name)


def get_db_connection():
    """
    Returns a pooled PostgreSQL connection wrapper that validates connections
    if idle > 20s and safely returns them to the pool on .close().
    """
    db_pool = _get_pool()
    now = time.time()
    for _ in range(4):
        conn = db_pool.getconn()
        if conn.closed:
            _conn_last_used.pop(id(conn), None)
            db_pool.putconn(conn, close=True)
            continue
        last_used = _conn_last_used.get(id(conn), 0.0)
        if (now - last_used) > 20.0:
            try:
                cur = conn.cursor()
                cur.execute("SELECT 1;")
                cur.close()
                conn.rollback()
            except Exception:
                _conn_last_used.pop(id(conn), None)
                db_pool.putconn(conn, close=True)
                continue
        _conn_last_used[id(conn)] = now
        return _PooledConnection(db_pool, conn)

    raw = psycopg2.connect(DATABASE_URL)
    return raw
