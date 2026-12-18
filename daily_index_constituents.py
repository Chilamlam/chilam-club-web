"""每日批处理：刷新 6 大宽基指数成分股缓存（7 天 TTL，未过期则秒级跳过）。"""
from __future__ import annotations

import json
from api import index_resonance


def main() -> int:
    res = index_resonance.load_index_constituents(force_refresh=False, allow_network=True)
    counts = res.get("counts") or {}
    print(json.dumps({
        "ok": True,
        "updated_at": res.get("updated_at"),
        "union_count": res.get("union_count") or 0,
        "counts": counts,
    }, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
