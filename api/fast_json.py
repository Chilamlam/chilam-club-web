"""Ultra-fast RFC 8259 JSON serialization powered by orjson (with stdlib fallback).

orjson natively serializes NaN/Inf floats to JSON ``null`` and numpy scalars/arrays
in Rust without allocating an intermediate sanitized Python object graph.
"""
from __future__ import annotations

import json
import math
from typing import Any

try:
    import orjson as _orjson
except ImportError:
    _orjson = None


def _default_handler(obj: Any) -> Any:
    if hasattr(obj, "item") and callable(obj.item):
        try:
            v = obj.item()
            if isinstance(v, float) and not math.isfinite(v):
                return None
            return v
        except Exception:
            return None
    if hasattr(obj, "isoformat") and callable(obj.isoformat):
        try:
            return obj.isoformat()
        except Exception:
            pass
    # Handle pandas NA / NaT cleanly
    if type(obj).__name__ in ("NAType", "NaTType"):
        return None
    return str(obj)


if _orjson is not None:
    _OPTS = _orjson.OPT_SERIALIZE_NUMPY | _orjson.OPT_NON_STR_KEYS

    def dumps_bytes(obj: Any) -> bytes:
        try:
            return _orjson.dumps(obj, option=_OPTS, default=_default_handler)
        except (TypeError, ValueError):
            from api.store import sanitize
            return _orjson.dumps(sanitize(obj), option=_OPTS, default=_default_handler)

    def dumps_str(obj: Any) -> str:
        return dumps_bytes(obj).decode("utf-8")

    def loads(raw: bytes | bytearray | memoryview | str) -> Any:
        return _orjson.loads(raw)
else:
    def dumps_bytes(obj: Any) -> bytes:
        from api.store import sanitize
        return json.dumps(
            sanitize(obj),
            ensure_ascii=False,
            separators=(",", ":"),
            allow_nan=False,
        ).encode("utf-8")

    def dumps_str(obj: Any) -> str:
        return dumps_bytes(obj).decode("utf-8")

    def loads(raw: bytes | bytearray | memoryview | str) -> Any:
        if isinstance(raw, (bytes, bytearray, memoryview)):
            raw = bytes(raw).decode("utf-8")
        return json.loads(raw)
