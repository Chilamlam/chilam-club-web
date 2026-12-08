"""Server-side transport for the QuantPlay Streamlit component.

No localhost iframe, extra listening port, or client-side API credentials.
Only allowlisted read endpoints can be requested by the component.
"""
import json
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

ROOT = Path(__file__).resolve().parent / "quantplay"
PARAMETERS = {"trade_date", "ts_code", "code", "concept_code", "concepts", "theme", "exchange", "underlying", "limit", "scenario_change", "index_change", "view"}


def allowed_paths():
    document = json.loads((ROOT / "server" / "endpoints.json").read_text(encoding="utf-8"))
    return {p for paths in document["modules"].values() for p in paths} | {"/api/ping"}


def dispatch(provider, request):
    if not isinstance(request, dict) or not isinstance(request.get("id"), str) or len(request["id"]) > 100:
        raise ValueError("无效组件请求")
    urls = request.get("requests")
    if not isinstance(urls, list) or not 1 <= len(urls) <= 8:
        raise ValueError("每批请求必须为 1–8 条")
    results = []
    paths = allowed_paths()
    for url in urls:
        try:
            if not isinstance(url, str) or len(url) > 2048:
                raise ValueError("无效路径")
            parsed = urlsplit(url)
            if parsed.scheme or parsed.netloc or parsed.fragment or parsed.path not in paths:
                raise ValueError("路径不在只读接口清单中")
            if parsed.path.endswith(("/send", "/start")):
                raise ValueError("不支持写操作")
            query = parse_qs(parsed.query, max_num_fields=16)
            if not set(query) <= PARAMETERS or any(len(v) != 1 or len(v[0]) > 200 for v in query.values()):
                raise ValueError("参数不受支持")
            results.append(provider.fetch(parsed.path, query))
        except (ValueError, TypeError):
            results.append({"success": False, "error": "请求参数或接口不受支持"})
    return {"id": request["id"], "results": results}
