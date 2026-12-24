"""
Supabase REST 数据访问层 (纯标准库 urllib + hashlib 实现，零额外网络依赖，极速轻量)
替代 SQLite 实现持久化存储，适配 Streamlit Cloud
"""
import os
import json
import urllib.request
import urllib.parse
import urllib.error
import hashlib
import hmac
import base64
import time
import threading
from datetime import datetime, timedelta, timezone
from typing import Optional, List, Dict, Any, Collection
try:
    import requests as _requests
    from requests.adapters import HTTPAdapter as _HTTPAdapter
except ImportError:
    _requests = None
    _HTTPAdapter = None
try:
    import streamlit as st
except ImportError:
    st = None

_ORIG_URLOPEN = urllib.request.urlopen
_SB_SESSION_LOCK = threading.Lock()
_SB_SESSION = None


def _get_sb_session():
    global _SB_SESSION
    if _requests is None:
        return None
    if _SB_SESSION is not None:
        return _SB_SESSION
    with _SB_SESSION_LOCK:
        if _SB_SESSION is None:
            s = _requests.Session()
            adapter = _HTTPAdapter(pool_connections=16, pool_maxsize=32, max_retries=0)
            s.mount("https://", adapter)
            s.mount("http://", adapter)
            _SB_SESSION = s
    return _SB_SESSION

def _get_config():
    """获取 Supabase 配置 (优先 Streamlit Secrets，其次环境变量)"""
    url = ""
    key = ""
    
    try:
        if hasattr(st, "secrets") and "supabase" in st.secrets:
            url = st.secrets["supabase"].get("url", "")
            key = st.secrets["supabase"].get("service_key") or st.secrets["supabase"].get("key", "")
    except Exception:
        pass

    if not url:
        url = os.environ.get("SUPABASE_URL", "")
    if not key:
        key = os.environ.get("SUPABASE_KEY", "")
    
    return url.rstrip("/"), key

def _supabase_request(method: str, endpoint: str, params: dict = None, json_data: Any = None,
                      headers_extra: dict = None, return_error: bool = False,
                      retries: int = None, timeout: float = None) -> Any:
    """封装 Supabase PostgREST 请求。

    `retries` / `timeout` 供**非关键读取**收窄代价：默认 GET 重试 3 次、单次 10 秒，
    这是为「登录查用户被一次 TLS 抖动吞成查无此人」那个坑设的保险，关键路径需要它。
    但侧边栏的站点开关这类读失败也只是回落到默认值，让它连带卡 3×10 秒毫无意义
    ——调用方传 `retries=1, timeout=3` 即可（见 get_site_settings）。

    `return_error=True` 时返回 `(data, err)`，`err` 为 `None` 或
    `{"status": int, "code": str, "message": str, "detail": str}`。

    为什么需要这个开关：默认把所有 HTTPError 一律吞成 `None`，调用方只知道
    「没成功」，不知道为什么。于是提示文案只能猜一个最常见的原因写死——
    实际发生 409 唯一冲突（同一微信想绑第二个账号）时，用户会看到
    「管理员需执行 init_wxpusher_column.sql 补列」。**失败如实上报了，
    但归因是编的**，这比不报更糟：它把人推向一个完全无关的方向，
    管理员照着去执行迁移脚本，脚本幂等地成功，问题一点没变。
    """
    base_url, api_key = _get_config()
    parsed_url = urllib.parse.urlsplit(base_url)
    if (parsed_url.scheme not in ("http", "https")
            or not parsed_url.netloc or not api_key):
        err = {"status": 0, "code": "configuration_error",
               "message": "Supabase URL 或 API key 未配置或无效", "detail": ""}
        return (None, err) if return_error else None
    query_str = ""
    if params:
        query_str = "?" + "&".join([f"{k}={urllib.parse.quote(str(v))}" for k, v in params.items()])
        
    url = f"{base_url}/rest/v1/{endpoint.lstrip('/')}{query_str}"
    
    headers = {
        "apikey": api_key,
        "Authorization": f"Bearer {api_key}",
        "Content-Type": "application/json",
        "Prefer": "return=representation"
    }
    if headers_extra:
        headers.update(headers_extra)
        
    data_bytes = None
    if json_data is not None:
        data_bytes = json.dumps(json_data).encode("utf-8")
        
    req = urllib.request.Request(url, data=data_bytes, headers=headers, method=method)
    # GET 是幂等读：连接层抖动（本机与云端都实测会间歇发生）自动重试两次。
    # 此前一次 TLS 抖动就把「查询失败」吞成 None，与「查无此行」无法区分——
    # 2026-10-06 实测把注册用户判成「未找到该邮箱对应的账号」，
    # 幸有 curl 旁路核验才没把重置码发错方向。
    attempts = range(3 if retries is None else max(1, int(retries))) if method == "GET" else (0,)
    _timeout = 10 if timeout is None else float(timeout)
    # Use persistent HTTP Keep-Alive connection pool unless tests monkeypatched urllib.request.urlopen
    use_pooled = (_requests is not None) and (urllib.request.urlopen is _ORIG_URLOPEN)
    if use_pooled:
        sess = _get_sb_session()
        for attempt in attempts:
            try:
                resp = sess.request(
                    method=method,
                    url=url,
                    data=data_bytes,
                    headers=headers,
                    timeout=_timeout,
                )
                if resp.status_code >= 400:
                    err_body = resp.text
                    print(f"[Supabase HTTP Error] {method} {url} -> {resp.status_code}: {err_body}")
                    if not return_error:
                        return None
                    info = {}
                    try:
                        parsed = json.loads(err_body)
                        if isinstance(parsed, dict):
                            info = parsed
                    except Exception:
                        pass
                    return None, {
                        "status": resp.status_code,
                        "code": str(info.get("code") or ""),
                        "message": str(info.get("message") or ""),
                        "detail": str(info.get("details") or info.get("detail") or ""),
                    }
                body = resp.text
                data = json.loads(body) if body else True
                return (data, None) if return_error else data
            except Exception as e:
                has_next = attempt < attempts[-1]
                print(f"[Supabase Connection Error] {e}"
                      + ("；GET 幂等读，自动重试" if has_next else ""))
                if has_next:
                    time.sleep(1.5)
                    continue
                if not return_error:
                    return None
                return None, {"status": 0, "code": "", "message": str(e), "detail": ""}

    for attempt in attempts:
        try:
            with urllib.request.urlopen(req, timeout=_timeout) as resp:
                body = resp.read().decode("utf-8")
                data = json.loads(body) if body else True
                return (data, None) if return_error else data
        except urllib.error.HTTPError as e:
            # 服务端有明确应答（4xx/5xx）：不是抖动，重试不会变好
            err_body = e.read().decode("utf-8")
            print(f"[Supabase HTTP Error] {method} {url} -> {e.code}: {err_body}")
            if not return_error:
                return None
            info = {}
            try:
                parsed = json.loads(err_body)
                if isinstance(parsed, dict):
                    info = parsed
            except Exception:
                pass
            return None, {
                "status": e.code,
                "code": str(info.get("code") or ""),
                "message": str(info.get("message") or ""),
                "detail": str(info.get("details") or info.get("detail") or ""),
            }
        except Exception as e:
            has_next = attempt < attempts[-1]
            print(f"[Supabase Connection Error] {e}"
                  + ("；GET 幂等读，自动重试" if has_next else ""))
            if has_next:
                time.sleep(1.5)
                continue
            if not return_error:
                return None
            return None, {"status": 0, "code": "", "message": str(e), "detail": ""}

# ==================== 密码哈希 (PBKDF2-HMAC-SHA256 stdlib) ====================

def hash_password(password: str) -> str:
    """生成带 salt 的 pbkdf2 哈希字符串"""
    salt = os.urandom(16)
    dk = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, 100000)
    return f"pbkdf2_sha256$100000${salt.hex()}${dk.hex()}"

def verify_password(user: Dict[str, Any], password: str) -> bool:
    """验证用户密码"""
    if not user or "password_hash" not in user:
        return False
    pw_hash = user["password_hash"]
    
    # 兼容 pbkdf2_sha256
    if pw_hash.startswith("pbkdf2_sha256$"):
        parts = pw_hash.split("$")
        if len(parts) != 4:
            return False
        iterations = int(parts[1])
        salt = bytes.fromhex(parts[2])
        target_dk = parts[3]
        dk = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, iterations)
        return hmac.compare_digest(dk.hex(), target_dk)
    
    # 兼容历史 bcrypt 哈希（早期版本留下的）
    #
    # 这里**绝不能**再放「特定邮箱 + 特定明文口令直接返回 True」的兜底。
    # 原实现在 bcrypt 缺失时用 `email == "..." and password == "..."` 放行，
    # 三重问题叠加：①明文口令比对；②口令字面量必须写进源码，而本仓库是
    # public，等于把管理员口令公开；③它伪装成「依赖缺失时的容错」，
    # 让人以为只是兼容代码 —— 实际是一条后门。
    # 依赖缺失就如实失败：让人看见「装 bcrypt 或重置口令」，
    # 比悄悄放行一个已公开的口令安全得多。
    if pw_hash.startswith(("$2b$", "$2a$", "$2y$")):
        try:
            import bcrypt
        except ImportError:
            print("[Auth] 该账号是历史 bcrypt 哈希，但运行环境未安装 bcrypt，"
                  "无法校验口令。请在 requirements.txt 保留 bcrypt，"
                  "或让该用户走「重置口令」改成 pbkdf2。")
            return False
        try:
            return bcrypt.checkpw(password.encode("utf-8"), pw_hash.encode("utf-8"))
        except (ValueError, TypeError) as e:
            print(f"[Auth] bcrypt 校验失败（哈希格式异常）：{type(e).__name__}")
            return False

    return False


# ==================== 用户 CRUD ====================

def create_user(email: str, password: str, is_admin: bool = False) -> Optional[Dict[str, Any]]:
    """创建新用户"""
    password_hash = hash_password(password)
    data = {
        "email": email.strip().lower(),
        "password_hash": password_hash,
        "is_admin": is_admin
    }
    res = _supabase_request("POST", "users", json_data=data)
    if res and isinstance(res, list) and len(res) > 0:
        return res[0]
    return None

def get_user_by_email(email: str) -> Optional[Dict[str, Any]]:
    """通过邮箱查询用户。

    语义三态（2026-10-06 修正）：查到 → dict；确实不存在 → None；
    **查询失败 → 抛 RuntimeError**。此前失败与不存在都返回 None，
    一次 TLS 抖动就把注册用户判成「尚未注册/未找到」——调用方必须
    接住 RuntimeError 并给「请稍后重试」类提示，而不是误导用户。
    """
    res, err = _supabase_request(
        "GET", "users",
        params={"email": f"eq.{email.strip().lower()}", "select": "*"},
        return_error=True)
    if err is not None:
        raise RuntimeError(f"数据库查询失败：{err.get('message') or '未知错误'}")
    if isinstance(res, list) and res:
        return res[0]
    return None

def get_user_by_id(user_id: int) -> Optional[Dict[str, Any]]:
    """通过 ID 获取用户"""
    params = {"id": f"eq.{user_id}", "select": "*"}
    res = _supabase_request("GET", "users", params=params)
    if res and isinstance(res, list) and len(res) > 0:
        return res[0]
    return None


def get_user_by_id_checked(user_id: int) -> tuple:
    """Return `(user, err)` and keep missing rows distinct from DB failures."""
    try:
        user_id = int(user_id)
    except (TypeError, ValueError):
        return None, {"code": "INVALID_USER", "message": "账号标识无效"}
    rows, err = _supabase_request(
        "GET",
        "users",
        params={
            "id": f"eq.{user_id}",
            "select": "id,email,is_admin",
            "limit": "1",
        },
        return_error=True,
        retries=2,
        timeout=8,
    )
    if err:
        return None, err
    if isinstance(rows, list) and rows:
        return rows[0], None
    return None, {"code": "USER_NOT_FOUND", "message": "账号不存在"}

def get_all_users() -> List[Dict[str, Any]]:
    """获取所有用户列表"""
    params = {"select": "*", "order": "created_at.desc"}
    res = _supabase_request("GET", "users", params=params)
    return res if isinstance(res, list) else []


# ==================== 订阅 CRUD ====================

def create_subscription(user_id: int, plan_name: str, months: int) -> Optional[Dict[str, Any]]:
    """创建/更新 VIP 订阅"""
    now = datetime.utcnow()
    expires_at = now + timedelta(days=30 * months)
    
    data = {
        "user_id": user_id,
        "plan_name": plan_name,
        "status": "active",
        "start_at": now.isoformat() + "Z",
        "expires_at": expires_at.isoformat() + "Z"
    }
    res = _supabase_request("POST", "subscriptions", json_data=data)
    if res and isinstance(res, list) and len(res) > 0:
        return res[0]
    return None

def get_active_subscription(user_id: int) -> Optional[Dict[str, Any]]:
    """获取用户当前有效 VIP 订阅"""
    now_iso = datetime.utcnow().isoformat() + "Z"
    params = {
        "user_id": f"eq.{user_id}",
        "status": "eq.active",
        "expires_at": f"gt.{now_iso}",
        "order": "expires_at.desc",
        "limit": "1"
    }
    res = _supabase_request("GET", "subscriptions", params=params)
    if res and isinstance(res, list) and len(res) > 0:
        return res[0]
    return None

def get_user_subscriptions(user_id: int) -> List[Dict[str, Any]]:
    """获取指定用户所有订阅记录"""
    params = {
        "user_id": f"eq.{user_id}",
        "order": "created_at.desc"
    }
    res = _supabase_request("GET", "subscriptions", params=params)
    return res if isinstance(res, list) else []

def get_all_subscriptions() -> List[Dict[str, Any]]:
    """获取全站所有订阅记录（后台管理）"""
    params = {
        "select": "*",
        "order": "created_at.desc"
    }
    res = _supabase_request("GET", "subscriptions", params=params)
    return res if isinstance(res, list) else []

def is_vip_active(user_id: int) -> bool:
    """检查是否处于有效 VIP"""
    sub = get_active_subscription(user_id)
    return sub is not None

def manual_create_subscription(user_id: int, plan_name: str, months: int) -> Optional[Dict[str, Any]]:
    """管理员手动开通 VIP（兼容旧调用：默认走安全续期/调档逻辑）"""
    return grant_or_switch_subscription(user_id, plan_name, months, mode="auto")


def supersede_active_subscriptions(user_id: int) -> bool:
    """将用户当前所有 status=active 的订阅标记为 superseded（换档/重置时防串档）。"""
    res = _supabase_request(
        "PATCH",
        "subscriptions",
        params={"user_id": f"eq.{user_id}", "status": "eq.active"},
        json_data={"status": "superseded"},
    )
    return res is not None


def grant_or_switch_subscription(
    user_id: int,
    plan_name: str,
    months: int,
    mode: str = "auto",
) -> Optional[Dict[str, Any]]:
    """安全开通/续期/跨档切换 VIP。

    mode:
      - "auto": 同档位自动累加原到期日；跨档位先将旧 active 订阅标记 superseded 再按新档位生效（防旧长周期基础版盖住新 Pro）。
      - "extend_keep_expiry": 无论是否跨档，先 superseded 旧订阅，再从原到期日 + months*30 天（用于站长补差价升级保留天数）。
      - "replace": 先 superseded 旧订阅，从此刻起重新计算 months*30 天。
    """
    import auth as _auth_mod

    now = datetime.utcnow()
    cur = get_active_subscription(user_id)
    cur_expires = None
    cur_tier = None
    if cur:
        cur_tier = _auth_mod.get_plan_tier(str(cur.get("plan_name") or ""))
        try:
            exp_str = str(cur.get("expires_at") or "").replace("Z", "")
            cur_expires = datetime.fromisoformat(exp_str)
            if cur_expires.tzinfo is not None:
                cur_expires = cur_expires.replace(tzinfo=None)
        except Exception:
            cur_expires = None

    new_tier = _auth_mod.get_plan_tier(plan_name)
    same_tier = cur is not None and cur_tier == new_tier

    if mode == "replace":
        if cur:
            supersede_active_subscriptions(user_id)
        new_expires = now + timedelta(days=30 * months)
    elif mode == "extend_keep_expiry":
        if cur:
            supersede_active_subscriptions(user_id)
        base = cur_expires if (cur_expires and cur_expires > now) else now
        new_expires = base + timedelta(days=30 * months)
    else:  # "auto"
        if cur and same_tier:
            base = cur_expires if (cur_expires and cur_expires > now) else now
            new_expires = base + timedelta(days=30 * months)
        else:
            if cur:
                supersede_active_subscriptions(user_id)
            new_expires = now + timedelta(days=30 * months)

    data = {
        "user_id": user_id,
        "plan_name": plan_name,
        "status": "active",
        "start_at": now.isoformat() + "Z",
        "expires_at": new_expires.isoformat() + "Z",
    }
    res = _supabase_request("POST", "subscriptions", json_data=data)
    if res and isinstance(res, list) and len(res) > 0:
        return res[0]
    return None


# ==================== 用户自选股 Watchlist CRUD ====================

def get_user_account_fields(user_id: int) -> tuple[List[str], str]:
    """Single-query fetch for (watchlist, wxpusher_uid) to avoid duplicate GET users roundtrips."""
    rows = _supabase_request(
        "GET",
        "users",
        params={"id": f"eq.{int(user_id)}", "select": "watchlist,wxpusher_uid", "limit": "1"},
    )
    if not (isinstance(rows, list) and rows):
        return [], ""
    u = rows[0]
    raw_wl = u.get("watchlist")
    wl: List[str] = []
    if isinstance(raw_wl, list):
        wl = raw_wl
    elif isinstance(raw_wl, str) and raw_wl:
        try:
            parsed = json.loads(raw_wl)
            wl = parsed if isinstance(parsed, list) else [c.strip() for c in raw_wl.split(",") if c.strip()]
        except Exception:
            wl = [c.strip() for c in raw_wl.split(",") if c.strip()]
    wx_uid = str(u.get("wxpusher_uid") or "").strip()
    return wl, wx_uid


def get_user_watchlist(user_id: int) -> List[str]:
    """获取用户自选股代码列表 (从 Supabase users.watchlist 或独立表读取)"""
    user = get_user_by_id(user_id)
    if user and "watchlist" in user and user["watchlist"]:
        if isinstance(user["watchlist"], list):
            return user["watchlist"]
        if isinstance(user["watchlist"], str):
            try:
                return json.loads(user["watchlist"])
            except Exception:
                return [c.strip() for c in user["watchlist"].split(",") if c.strip()]
    return []

def update_user_watchlist(user_id: int, watchlist: List[str]) -> bool:
    """更新保存用户自选股。

    返回 False 表示**没有落库**（例如 users 表缺 watchlist 列，PostgREST 报
    PGRST204）。调用方必须把 False 当作失败提示给用户，不能显示成
    「已在本地更新」——自选股只存在 session_state 里，刷新即丢失，
    而个性化摘要靠它取数，静默失败会让付费推送退化成免费内容。
    缺列时执行 init_watchlist_column.sql 补上。
    """
    cleaned = list(dict.fromkeys([c.strip().upper() for c in watchlist if c.strip()]))
    res = _supabase_request("PATCH", f"users?id=eq.{user_id}",
                            json_data={"watchlist": cleaned})
    if res is None:
        return False
    # `Prefer: return=representation` 下零行命中返回 `[]` 而非 None，
    # 只判 None 会把「这个 user_id 在库里没有」当成保存成功 —— 与
    # bind_wxpusher_uid 同一类坑，两处都要堵。
    return not (isinstance(res, list) and len(res) == 0)


# ==================== 微信推送绑定 (WxPusher UID) ====================

def explain_uid_write_error(err: Optional[Dict[str, Any]]) -> str:
    """把 PostgREST 的写库错误翻译成「用户能照着做下一步」的话。

    不做这层翻译的后果不是提示不够友好，而是**提示把人指向错误的方向**：
    唯一冲突（同一微信绑第二个账号）曾被一律说成「管理员需补 wxpusher_uid 列」，
    管理员照着执行幂等的迁移脚本，脚本成功，问题分毫未动。
    归因错误的错误信息比「未知错误」更贵。
    """
    if not err:
        return "云端保存失败，原因未知。"
    status = int(err.get("status") or 0)
    code = str(err.get("code") or "")
    blob = f"{code} {err.get('message', '')} {err.get('detail', '')}".lower()

    # 23505 = unique_violation；PostgREST 以 409 透出
    if status == 409 or code == "23505" or "duplicate key" in blob or "uniq_users_wxpusher_uid" in blob:
        return ("这个微信已经绑定在另一个账号上了。"
                "一个微信只能绑一个账号（否则你会收到多份不同的摘要）。"
                "请先用那个账号登录并解除绑定，或换一个微信扫码。")
    # PGRST204 = 列不存在。括号显式写出：`a or b and c` 里 and 优先，
    # 不加括号虽然结果一样，但读起来像另一个意思，下次改动极易改错优先级。
    if code == "PGRST204" or ("wxpusher_uid" in blob and "column" in blob):
        return ("云端数据表还缺 wxpusher_uid 列，"
                "需要管理员在 Supabase 里执行一次 init_wxpusher_column.sql。")
    if status == 0:
        return f"连不上云端数据库：{err.get('message') or '网络异常'}。请稍后重试。"
    if status in (401, 403):
        return "云端拒绝了这次写入（凭据或权限问题），请联系管理员。"
    return f"云端保存失败（HTTP {status}{': ' + code if code else ''}），请稍后重试。"


def bind_wxpusher_uid(user_id: int, uid: Optional[str]) -> tuple:
    """写入/清空 UID，返回 `(是否成功, 失败原因文案)`。

    绑定是「主动触达」这一段的唯一入口，页面显示成功而库里没有，
    用户会以为自己已经订阅了推送，然后每天等一条永远不会来的消息。
    所以既要忠实返回失败，也要把失败的**真实**原因带出来。
    """
    res, err = _supabase_request("PATCH", f"users?id=eq.{user_id}",
                                 json_data={"wxpusher_uid": (uid or None)},
                                 return_error=True)
    if res is None:
        return False, explain_uid_write_error(err)
    # `Prefer: return=representation` 下零行命中返回 `[]`，而 `[] is not None` 为真
    # —— 只判 None 会把「账号根本不存在」当成绑定成功。
    if isinstance(res, list) and len(res) == 0:
        return False, "云端没有更新到任何一行（账号可能已不存在），请重新登录后再试。"
    return True, ""


def update_user_wxpusher_uid(user_id: int, uid: Optional[str]) -> bool:
    """布尔版（保留给不关心原因的调用方）。需要提示文案时用 bind_wxpusher_uid。"""
    res = _supabase_request("PATCH", f"users?id=eq.{user_id}",
                            json_data={"wxpusher_uid": (uid or None)})
    return res is not None


def get_user_wxpusher_uid(user_id: int) -> Optional[str]:
    u = get_user_by_id(user_id)
    return (u or {}).get("wxpusher_uid") or None


def get_admin_wxpusher_uids() -> Optional[List[str]]:
    """所有已绑微信的管理员 UID。None = 取数失败，[] = 确实没人绑。

    区分这两者的意义：告警通道自己坏了（凭据/网络）必须能被看出来，
    不能跟「站长还没扫码」混成同一个空列表——前者要修，后者要绑。
    """
    res = _supabase_request("GET", "users",
                            params={"select": "wxpusher_uid", "is_admin": "eq.true"})
    if res is None:
        return None
    out = []
    for r in (res or []):
        u = (r or {}).get("wxpusher_uid")
        if u and str(u).strip():
            out.append(str(u).strip())
    return out


def get_push_recipients() -> Optional[List[Dict[str, Any]]]:
    """返回有效订阅且已绑定微信的投递名单。

    返回 None 表示**取数本身失败**（凭据/网络/表结构问题），与「确实没人订阅」
    返回 [] 必须区分开——前者要报警，后者是正常状态。把两者都返回 []
    会让「配置坏了」长期伪装成「暂时没人付费」。

    到期列名是 expires_at（不是 end_date），此处曾写错导致有效订阅恒为 0。

    权限判定必须与 auth.is_vip() 一致：那边「管理员默认具备 VIP 权限」，
    如果这里只认订阅表，管理员就会出现「站内看得到会员功能、却永远收不到推送」
    的分裂状态——同一个「谁是会员」的问题不允许有两套答案。
    """
    subs = get_all_subscriptions()
    if subs is None:
        return None
    if subs and "expires_at" not in subs[0]:
        return None                       # 表结构不符：宁可报错也不静默返回空
    today = datetime.utcnow().date().isoformat()
    active_ids = set()
    for s in subs:
        if str(s.get("status") or "active") != "active":
            continue
        end = str(s.get("expires_at") or "")[:10]
        if end and end >= today:
            active_ids.add(s.get("user_id"))

    # 管理员与 auth.is_vip() 对齐：无需订阅记录即视为有效会员
    admins = _supabase_request("GET", "users", params={"select": "id", "is_admin": "eq.true"})
    if admins is None:
        return None                       # 名单不完整就不算成功，宁可报错
    for a in admins:
        if a.get("id") is not None:
            active_ids.add(a["id"])

    out = []
    for uid in active_ids:
        u = get_user_by_id(uid)
        if not u:
            continue
        # 付费不等于同意被打扰：optin 显式为 False 就跳过
        if u.get("digest_optin") is False:
            continue
        out.append({
            "user_id": uid,
            "email": u.get("email"),
            "wxpusher_uid": u.get("wxpusher_uid") or None,
            "watchlist": get_user_watchlist(uid) or [],
        })
    return out


def initialize():
    """兼容旧接口"""
    pass


# ==================== 订单 Payments CRUD ====================

def generate_order_no() -> str:
    """生成唯一订单号: CC + 年月日时分 + 6位随机"""
    now = datetime.utcnow()
    rand = os.urandom(3).hex().upper()
    return f"CC{now.strftime('%Y%m%d%H%M')}{rand}"

def create_payment(user_id: int, plan_name: str, months: int, amount: float,
                   payment_method: str = "wechat") -> Optional[Dict[str, Any]]:
    """创建待支付订单 (status=pending)"""
    order_no = generate_order_no()
    data = {
        "user_id": user_id,
        "order_no": order_no,
        "plan_name": plan_name,
        "months": months,
        "amount": amount,
        "currency": "CNY",
        "payment_method": payment_method,
        "status": "pending"
    }
    res = _supabase_request("POST", "payments", json_data=data)
    if res and isinstance(res, list) and len(res) > 0:
        return res[0]
    return None

def get_payment_by_id(payment_id: int) -> Optional[Dict[str, Any]]:
    """按 ID 获取订单"""
    params = {"id": f"eq.{payment_id}", "select": "*"}
    res = _supabase_request("GET", "payments", params=params)
    if res and isinstance(res, list) and len(res) > 0:
        return res[0]
    return None

def get_pending_payments() -> List[Dict[str, Any]]:
    """获取所有待处理订单 (管理员用)"""
    params = {
        "status": "eq.pending",
        "order": "created_at.asc",
        "select": "*"
    }
    res = _supabase_request("GET", "payments", params=params)
    return res if isinstance(res, list) else []

def get_expired_payments(days: int = 14, limit: int = 30) -> List[Dict[str, Any]]:
    """获取近 days 天内被系统自动作废的订单 (管理员用)。

    为什么必须单独列出来：自动作废只说明「超时未确认」，**不说明没付款**。
    若用户其实付了款、只是管理员确认晚了，这笔钱对应的权益必须还能找回来，
    所以后台必须看得见它们，否则等于要管理员凭记忆去补开。

    只认 status=expired（系统超时作废），不含用户自己取消的 cancelled——
    后者是用户主动撤回意向，混进「待核对」清单只会让管理员做无用功。
    """
    cutoff = (datetime.now(timezone.utc) - timedelta(days=days)).isoformat()
    params = {
        "status": "eq.expired",
        "created_at": f"gt.{cutoff}",
        "order": "created_at.desc",
        "limit": str(limit),
        "select": "*",
    }
    res = _supabase_request("GET", "payments", params=params)
    return res if isinstance(res, list) else []


def get_user_payments(user_id: int) -> List[Dict[str, Any]]:
    """获取用户订单历史"""
    params = {
        "user_id": f"eq.{user_id}",
        "order": "created_at.desc",
        "select": "*"
    }
    res = _supabase_request("GET", "payments", params=params)
    return res if isinstance(res, list) else []

def get_user_pending_payments(user_id: int) -> List[Dict[str, Any]]:
    """获取用户待处理订单"""
    params = {
        "user_id": f"eq.{user_id}",
        "status": "eq.pending",
        "order": "created_at.desc",
        "select": "*"
    }
    res = _supabase_request("GET", "payments", params=params)
    return res if isinstance(res, list) else []

def cancel_payment(payment_id: int) -> bool:
    """取消订单。

    返回 False 表示**没改到任何一行**。调用方必须据此提示，不能显示成已取消：
    订单仍在库里且状态不变，用户刷新后还会看到它等着付款。
    """
    res = _supabase_request("PATCH", f"payments?id=eq.{payment_id}",
                            json_data={"status": "cancelled"})
    if res is None:
        return False
    # 零行命中返回 []（不是 None），只判 None 会把「订单不存在」当成取消成功
    return not (isinstance(res, list) and len(res) == 0)


def restore_payment_to_pending(payment_id: int) -> tuple:
    """把被系统自动作废(expired)的订单退回 pending，返回 (ok, message)。

    为什么是「恢复」而不是「直接开通」：恢复后管理员仍在标准入口按一次
    「确认收款」，开通走库里那条事务型 RPC——比任何补开旁路都可靠，
    而且「已付款」这个判断始终由人来做，不被脚本代替。

    过滤条件里带 status=eq.expired 是**原子保护**，不可省：
    若只按 id 更新，一个已经 completed（VIP 已开通）的订单被退回 pending，
    管理员再点一次确认就会重复续期——收一笔钱发两次货。
    """
    res = _supabase_request(
        "PATCH", "payments",
        params={"id": f"eq.{payment_id}", "status": "eq.expired"},
        json_data={
            "status": "pending",
            "note": "管理员核对收款后恢复为待确认（原为超时自动作废），请走标准订单确认流程",
        },
        return_error=True)
    data, err = res if isinstance(res, tuple) else (res, None)
    if err:
        return False, f"恢复失败：{str(err.get('message', ''))[:80]}"
    if not isinstance(data, list) or len(data) == 0:
        # 零行命中 = 这笔订单当前不是 expired。可能是刚恢复过、或已被确认收款、
        # 或压根不存在——三种情况都不能当成成功，否则管理员会以为已退回待确认。
        return False, ("恢复未生效：该订单当前不是「已超时作废」状态"
                       "（可能已恢复过、或已确认收款）。请刷新后核对。")
    return True, "已恢复为待确认，请在上方待确认列表用「✅ 确认收款」开通 VIP"


def confirm_payment(payment_id: int, admin_id: int = None) -> Optional[Dict[str, Any]]:
    """
    确认收款 + 自动续期 VIP (累加逻辑)
    优先调用 Supabase RPC 存储过程 (事务安全)，失败则用 REST fallback
    """
    payment = get_payment_by_id(payment_id)
    if not payment:
        return {"ok": False, "error": "订单不存在"}
    if payment.get("status") != "pending":
        st_now = payment.get("status")
        if st_now == "expired":
            # 超时自动作废的单不能直接确认：先恢复为待确认再走标准流程，
            # 否则就会绕到 REST 兜底分支，那也是重复续期的入口。
            return {"ok": False,
                    "error": "该订单已超时自动作废，不能直接确认。若已核对到款，"
                             "请先在下方「⌛ 已超时作废的订单」里点「↩️ 恢复为待确认」，"
                             "再回到待确认列表点确认收款。"}
        return {"ok": False, "error": f"订单状态为 {st_now}，非 pending"}

    user_id = payment["user_id"]
    plan_name = payment["plan_name"]
    months = payment["months"]

    # 方案 1: 尝试调用 RPC 存储过程 (事务安全)
    rpc_params = {"p_payment_id": payment_id}
    if admin_id:
        rpc_params["p_admin_id"] = admin_id
    rpc_res = _supabase_request("POST", "rpc/confirm_payment_and_renew", json_data=rpc_params)
    if rpc_res is not None and isinstance(rpc_res, (dict, list)):
        result = rpc_res[0] if isinstance(rpc_res, list) and len(rpc_res) > 0 else rpc_res
        if isinstance(result, dict) and result.get("ok"):
            return result

    # 方案 2: REST fallback (非事务，但功能完整)
    now = datetime.utcnow()
    now_iso = now.isoformat() + "Z"

    # 查询当前有效订阅到期时间
    params = {
        "user_id": f"eq.{user_id}",
        "status": "eq.active",
        "expires_at": f"gt.{now_iso}",
        "order": "expires_at.desc",
        "limit": "1"
    }
    existing = _supabase_request("GET", "subscriptions", params=params)
    current_expires = None
    if existing and isinstance(existing, list) and len(existing) > 0:
        try:
            exp_str = str(existing[0]["expires_at"]).replace("Z", "+00:00")
            parsed_exp = datetime.fromisoformat(exp_str)
            if parsed_exp.tzinfo is not None:
                parsed_exp = parsed_exp.astimezone(timezone.utc).replace(tzinfo=None)
            current_expires = parsed_exp
        except Exception:
            current_expires = None

    # 计算新到期时间 (累加逻辑)
    if current_expires and current_expires > now:
        new_expires = current_expires + timedelta(days=30 * months)
    else:
        new_expires = now + timedelta(days=30 * months)

    # 创建新订阅记录
    sub_data = {
        "user_id": user_id,
        "plan_name": plan_name,
        "status": "active",
        "start_at": now_iso,
        "expires_at": new_expires.isoformat() + "Z"
    }
    sub_res = _supabase_request("POST", "subscriptions", json_data=sub_data)
    if not sub_res:
        return {"ok": False, "error": "创建订阅失败"}

    # 更新订单状态
    update_data = {
        "status": "completed",
        "confirmed_at": now_iso
    }
    if admin_id:
        update_data["confirmed_by"] = admin_id
    upd = _supabase_request("PATCH", f"payments?id=eq.{payment_id}", json_data=update_data)
    if upd is None or (isinstance(upd, list) and len(upd) == 0):
        # 走到这里订阅已经建好了，但订单还停在 pending。此刻绝不能返回 ok=True：
        # 管理员看到「确认成功」+ 库里仍是 pending，下次打开页面还会看到这笔订单，
        # 再点一次就会再续一次期 —— 收一笔钱发两次货。
        # 也不返回笼统的失败：必须说清**已经发生了什么**，否则管理员的第一反应
        # 就是重试，而重试正是这里最糟的操作。
        return {"ok": False,
                "error": f"订单状态更新失败：订阅已创建（到期 "
                         f"{new_expires.isoformat()}Z），但订单仍是 pending。"
                         "请先刷新核对，**不要重复确认**，否则会重复续期；"
                         "若确已收款，在 Supabase 里手动把该订单置为 completed。"}

    return {
        "ok": True,
        "expires_at": new_expires.isoformat() + "Z",
        "plan_name": plan_name
    }


def _remaining_days_from_sub(sub: Optional[Dict[str, Any]]) -> Optional[int]:
    if not sub:
        return None
    try:
        exp_str = str(sub["expires_at"]).replace("Z", "+00:00")
        exp_dt = datetime.fromisoformat(exp_str)
        if exp_dt.tzinfo is None:
            exp_dt = exp_dt.replace(tzinfo=timezone.utc)
        delta = exp_dt - datetime.now(timezone.utc)
        return max(delta.days + (1 if delta.seconds > 0 else 0), 0)
    except Exception:
        return None


def get_vip_remaining_days(user_id: int) -> Optional[int]:
    """获取 VIP 剩余天数 (None 表示无有效 VIP)"""
    return _remaining_days_from_sub(get_active_subscription(user_id))


def get_vip_status_detail(user_id: int) -> Dict[str, Any]:
    """获取 VIP 完整状态: is_active, plan_name, expires_at, remaining_days"""
    sub = get_active_subscription(user_id)
    if not sub:
        return {"is_active": False, "plan_name": None, "expires_at": None, "remaining_days": None}
    remaining = _remaining_days_from_sub(sub)
    return {
        "is_active": True,
        "plan_name": sub.get("plan_name", ""),
        "expires_at": sub.get("expires_at", ""),
        "remaining_days": remaining
    }


def check_payments_table() -> bool:
    """检测 payments 表是否已创建 (用于前端提示)"""
    params = {"id": "eq.0", "select": "id", "limit": "1"}
    res = _supabase_request("GET", "payments", params=params)
    return isinstance(res, list)


# ==================== 引导式复盘答卷 ====================


def get_user_review(user_id: int, trade_date: str) -> Optional[Dict[str, Any]]:
    """取用户某交易日的答卷（含未交卷的草稿）。trade_date 形如 20260909。"""
    params = {"user_id": f"eq.{user_id}", "trade_date": f"eq.{trade_date}",
              "select": "*", "limit": "1"}
    res = _supabase_request("GET", "review_answers", params=params)
    if isinstance(res, list) and res:
        return res[0]
    return None


def upsert_review_answer(user_id: int, trade_date: str, answers: Dict[str, Any],
                         plan_text: str = "") -> tuple:
    """创建或更新答卷草稿（不交卷）。返回 (行, err)。
    err 里带「已交卷不可改」的判定——交卷后答案锁定，只能看不能改，
    这是「先交卷后解锁 AI 答卷」门禁的数据侧另一半。"""
    existing = get_user_review(user_id, trade_date)
    if existing and existing.get("submitted"):
        return None, {"code": "LOCKED", "message": "该日答卷已交卷，锁定不可修改"}
    if existing:
        res, err = _supabase_request(
            "PATCH", f"review_answers?id=eq.{existing['id']}",
            json_data={"answers": answers, "plan_text": plan_text},
            return_error=True)
    else:
        res, err = _supabase_request(
            "POST", "review_answers", return_error=True,
            json_data={"user_id": user_id, "trade_date": trade_date,
                       "answers": answers, "plan_text": plan_text,
                       "submitted": False})
    if err:
        return None, err
    # upsert 冲突（两人并发首建）时 PostgREST 返 409——如实透出给调用方
    if isinstance(res, list) and res:
        return res[0], None
    return None, {"code": "UNKNOWN", "message": "答卷写入返回空"}


def submit_review(user_id: int, trade_date: str) -> tuple:
    """交卷：submitted=True 后答案锁定。返回 (行, err)。"""
    existing = get_user_review(user_id, trade_date)
    if not existing:
        return None, {"code": "NO_DRAFT", "message": "没有可交的答卷草稿"}
    if existing.get("submitted"):
        return existing, None  # 幂等：重复交卷不报错
    res, err = _supabase_request(
        "PATCH", f"review_answers?id=eq.{existing['id']}",
        json_data={"submitted": True,
                   "submitted_at": datetime.now(timezone.utc).isoformat()},
        return_error=True)
    if err:
        return None, err
    return (res[0] if isinstance(res, list) and res else existing), None


def get_ai_review(trade_date: str, user_id: int) -> tuple:
    """取 AI 答卷——**解锁门禁在后端**：用户当日未交卷时拒绝返回。
    返回 (答卷|None, err)。err.code 含义：
      NOT_SUBMITTED —— 用户还没交卷（前端据此显示「先交卷」）
      NO_AI —— 当日 AI 答卷尚未生成（跑批未跑或作废）
      TABLE_MISSING —— review 表未建（提示管理员执行 SQL）
    门禁必须在此层而不是页面层：页面藏起来的数据，开发者工具照样抓得到。"""
    own = get_user_review(user_id, trade_date)
    if not own or not own.get("submitted"):
        return None, {"code": "NOT_SUBMITTED",
                      "message": "先完成当日答卷，AI 答卷才对你解锁"}
    params = {"trade_date": f"eq.{trade_date}", "select": "*", "limit": "1"}
    res, err = _supabase_request("GET", "review_ai_answers", params=params,
                                 return_error=True)
    if err:
        if err.get("status") == 404:
            return None, {"code": "TABLE_MISSING",
                          "message": "review 表未创建（管理员执行 init_review_tables.sql）"}
        return None, err
    if isinstance(res, list) and res:
        return res[0], None
    return None, {"code": "NO_AI", "message": "当日 AI 答卷尚未生成"}


def get_user_scoring(user_id: int, trade_date: str) -> List[Dict[str, Any]]:
    """取用户某交易日的回验明细（次日跑批生成）。"""
    params = {"user_id": f"eq.{user_id}", "trade_date": f"eq.{trade_date}",
              "select": "*", "order": "question_id"}
    res = _supabase_request("GET", "review_scoring", params=params)
    return res if isinstance(res, list) else []


def get_scoring_stats(
    user_id: int,
    limit_days: int = 30,
    active_question_ids: Optional[Collection[str]] = None,
) -> Dict[str, Any]:
    """用户命中率统计（近 N 个交易日）。VIP 权益之一。

    历史表中可能保留已退役题目的旧回验行；展示层传入当前可回验题号后，
    这些旧行不会再进入命中率分母。
    """
    params = {"user_id": f"eq.{user_id}", "select": "trade_date,question_id,user_hit,ai_hit",
              "order": "trade_date.desc", "limit": str(limit_days * 15)}
    res = _supabase_request("GET", "review_scoring", params=params)
    if not isinstance(res, list) or not res:
        return {"days": 0, "user_hits": 0, "ai_hits": 0, "total": 0}
    by_date = {}
    for r in res:
        if (
            active_question_ids is not None
            and r.get("question_id") not in active_question_ids
        ):
            continue
        d = str(r.get("trade_date", ""))[:10].replace("-", "")
        by_date.setdefault(d, {"user": 0, "ai": 0, "n": 0})
        by_date[d]["n"] += 1
        if r.get("user_hit"):
            by_date[d]["user"] += 1
        if r.get("ai_hit"):
            by_date[d]["ai"] += 1
    total_n = sum(v["n"] for v in by_date.values())
    return {
        "days": len(by_date),
        "user_hits": sum(v["user"] for v in by_date.values()),
        "ai_hits": sum(v["ai"] for v in by_date.values()),
        "total": total_n,
    }


# ==================== 密码重置 / 修改密码 ====================
#
# 三张「出口」的纪律（本项目铁律）：每个取数函数都要能区分
#   有值 / 确实没有([]) / 取数失败(None)
# —— 把「取数失败」当成「没有」，就会出现「云端抖一下，用户被告知
#    他没提交过重置申请」这种凭空捏造的结论。下面每个函数都按这条写。

def update_user_password(user_id: int, new_password: str) -> tuple:
    """改写口令哈希。返回 (是否成功, err)。

    刻意**不**写 updated_at：本项目 users 表是手工建表（仓库里没有
    users 的建表脚本），该列是否存在无法从代码确认。带上一个不存在的列
    会让 PostgREST 直接 400，而症状是「改密码失败」——排查方向会被
    引到权限、RLS 上去，与真实原因（多发了一个字段）毫无关系。
    """
    res, err = _supabase_request(
        "PATCH", f"users?id=eq.{user_id}",
        json_data={"password_hash": hash_password(new_password)},
        return_error=True)
    if err:
        return False, err
    # PATCH 零行时 PostgREST 返回 []，而 `[] is not None` 为真——
    # 必须显式判空，否则「没改到任何一行」会被当成成功。
    if isinstance(res, list) and len(res) > 0:
        return True, None
    return False, {"code": "NO_ROW", "message": "没有更新到任何用户行"}


def invalidate_reset_codes(user_id: int) -> bool:
    """作废该用户所有未消费的重置码（发新码前 / 改密成功后调用）。

    为什么每次发新码都要先作废旧的：否则一个账号可以同时存在多枚有效码，
    「单次使用」就退化成「每种一枚」，攻击面随请求次数线性增长。
    """
    now_iso = datetime.now(timezone.utc).isoformat()
    _, err = _supabase_request(
        "PATCH", f"password_reset_codes?user_id=eq.{user_id}&consumed_at=is.null",
        json_data={"consumed_at": now_iso}, return_error=True)
    return not err


def count_reset_requests(user_id: int, minutes: int) -> int:
    """近 N 分钟内该用户发起过几次重置请求。

    返回 -1 表示**取数失败**（不是「0 次」）。调用方必须把 -1 与 0 分开处理：
    取数失败时应当放行（宁可少拦一次，也不要在云端抖动时把所有用户
    锁在密码重置外面），但要在提示里说明「限流未生效」。
    """
    since = (datetime.now(timezone.utc) - timedelta(minutes=minutes)).isoformat()
    params = {"user_id": f"eq.{user_id}", "created_at": f"gte.{since}",
              "select": "id"}
    res = _supabase_request("GET", "password_reset_codes", params=params)
    if not isinstance(res, list):
        return -1
    return len(res)


def create_password_reset_code(user_id: int, channel: str, code_salt: str,
                               code_hash: str, ttl_minutes: int,
                               note: str = "") -> tuple:
    """落一条重置码记录（**只存盐与哈希，绝不存明文码**）。返回 (行, err)。"""
    now = datetime.now(timezone.utc)
    data = {
        "user_id": user_id,
        "channel": channel,
        "code_salt": code_salt,
        "code_hash": code_hash,
        "expires_at": (now + timedelta(minutes=ttl_minutes)).isoformat(),
        "attempts": 0,
        "delivered": False,
        "note": note or "",
    }
    res, err = _supabase_request("POST", "password_reset_codes",
                                 json_data=data, return_error=True)
    if err:
        return None, err
    if isinstance(res, list) and res:
        return res[0], None
    return None, {"code": "UNKNOWN", "message": "重置码写入返回空"}


def get_active_reset_code(user_id: int) -> Optional[dict]:
    """取该用户最近一条未消费的重置码。无记录或取数失败都返回 None——
    调用方在 None 时统一按「没有有效码，请重新获取」处理，
    这条路径的两种原因对用户来说动作相同（重新获取），无需区分。
    """
    params = {"user_id": f"eq.{user_id}", "consumed_at": "is.null",
              "select": "*", "order": "created_at.desc", "limit": "1"}
    res = _supabase_request("GET", "password_reset_codes", params=params)
    if isinstance(res, list) and res:
        return res[0]
    return None


def bump_reset_attempts(code_id: int, new_attempts: int) -> bool:
    """记一次试错。写失败不影响本次判定——上限的作用是「多试几次就被拦」，
    而不是「每次都必须成功记账」，所以这里只返回结果供日志用。"""
    _, err = _supabase_request(
        "PATCH", f"password_reset_codes?id=eq.{code_id}",
        json_data={"attempts": new_attempts}, return_error=True)
    return not err


def consume_reset_code(code_id: int) -> bool:
    """标记已消费（单次使用的数据侧实现）。"""
    _, err = _supabase_request(
        "PATCH", f"password_reset_codes?id=eq.{code_id}",
        json_data={"consumed_at": datetime.now(timezone.utc).isoformat()},
        return_error=True)
    return not err


def update_reset_code_delivery(code_id: int, delivered: bool, note: str = "") -> bool:
    """回写投递结果与通道。`note` 只放失败原因摘要，**绝不放码本身**。"""
    _, err = _supabase_request(
        "PATCH", f"password_reset_codes?id=eq.{code_id}",
        json_data={"delivered": bool(delivered), "note": (note or "")[:300]},
        return_error=True)
    return not err


def check_password_reset_tables() -> bool:
    """重置相关表是否已建（供页面提示管理员执行建表 SQL）。"""
    params = {"id": "eq.0", "select": "id", "limit": "1"}
    res = _supabase_request("GET", "password_reset_codes", params=params)
    return isinstance(res, list)


def create_password_reset_request(user_id: int, note: str = "") -> tuple:
    """记一条「人工重置申请」——自助通道全部不可用时的兜底。

    必须落库而不是只推一条告警：推送可能失败、站长可能没看到，
    而用户已经被告知「已提交」。落库后后台有一份**可以反复查看**的待办，
    才不至于让申请凭空消失。
    """
    res, err = _supabase_request(
        "POST", "password_reset_requests",
        json_data={"user_id": user_id, "note": note or ""}, return_error=True)
    if err:
        return None, err
    if isinstance(res, list) and res:
        return res[0], None
    return None, {"code": "UNKNOWN", "message": "申请写入返回空"}


def get_pending_password_reset_requests() -> List[Dict[str, Any]]:
    """未处理的人工重置申请（新的在前），并附上用户邮箱。"""
    params = {"handled_at": "is.null", "select": "*",
              "order": "created_at.desc", "limit": "100"}
    res = _supabase_request("GET", "password_reset_requests", params=params)
    if not isinstance(res, list):
        return []
    out = []
    for r in res:
        u = get_user_by_id(r.get("user_id")) if r.get("user_id") else None
        item = dict(r)
        item["email"] = (u or {}).get("email", "—")
        out.append(item)
    return out


def mark_reset_request_handled(request_id: int) -> bool:
    """标记申请已处理。"""
    _, err = _supabase_request(
        "PATCH", f"password_reset_requests?id=eq.{request_id}",
        json_data={"handled_at": datetime.now(timezone.utc).isoformat()},
        return_error=True)
    return not err

def expire_stale_pending_payments(hours: int = 24) -> tuple:
    """把超过 hours 小时仍未确认的 pending 订单作废，返回 (作废条数, err)。

    为什么需要：本站支付是「用户扫码 → 管理员人工对账 → 后台确认」
    的半人工流程，订单在 pending 状态只代表「用户表达了购买意向」，
    不代表钱真的到了。没有这条清理，僵尸单会永久堆积在待确认列表里，
    每次巡检都要人工分辨「付了没确认」还是「压根没付」。

    作废是**可恢复**的，而且恢复路径必须是真能走通的：状态写 expired
    （不是 cancelled——那代表用户主动取消，两种语义不能混），后台
    「已超时作废订单」区会列出它们，管理员核对收款码账单后确认确实收到款，
    点「恢复为待确认」退回 pending，再走标准确认流程开通 VIP。
    若用户其实没付款，什么都不用做，它不会再回到待确认列表。
    """
    cutoff = (datetime.now(timezone.utc) - timedelta(hours=hours)).isoformat()
    res, err = _supabase_request(
        "PATCH", "payments",
        params={"status": "eq.pending", "created_at": f"lt.{cutoff}"},
        json_data={
            "status": "expired",
            "note": f"超过{hours}小时未确认收款，系统自动作废；"
                    f"如核对账单后确认已付款，请在后台「已超时作废的订单」里恢复为待确认",
        },
        return_error=True)
    if err:
        return 0, err
    return (len(res) if isinstance(res, list) else 0), None


# ==================== 站点运营设置（site_settings key/value） ====================
# 为什么要有这一层：运营侧开关（如「侧边栏店铺入口是否显示」）写死在代码常量里，
# 每切一次都要改代码 + 提交 + 等 Cloud 重新部署，而关店/开店是「今天就要生效」的事。
# 存表后管理员在后台点一下，对所有访客立即生效。
#
# 表结构见 init_site_settings.sql。该表**只授给 service_role**，RLS 下不给
# anon / authenticated 任何策略 —— 前端直连读不到，只能走本模块（服务端 key）。

SITE_SETTINGS_TABLE = "site_settings"

# 站点设置的读取超时（秒）。远小于全局默认的 10 秒：这条读跑在**侧边栏渲染路径**上，
# 而读失败有「按隐藏处理」的兜底，不值得为一个非关键开关拖慢整页。
SITE_SETTINGS_TIMEOUT = 3


def get_site_setting(key: str, default=None):
    """读一条设置，返回 `(value, err)`。

    **三条路径必须能区分开**，否则页面会把「网络抖动」和「管理员关掉了」
    显示成同一个样子：
      · 读到          → `(值, None)`
      · 明确没有这条  → `(default, None)`   ← 不是错误，只是没配过
      · 读失败        → `(default, err)`    ← 调用方应当**告警**而不是静默
    """
    rows, err = _supabase_request(
        "GET", SITE_SETTINGS_TABLE,
        params={"select": "value", "key": f"eq.{key}", "limit": "1"},
        return_error=True,
        # 非关键读取：读失败也只是回落默认值，不值得让访客等 3×10 秒
        retries=1, timeout=SITE_SETTINGS_TIMEOUT)
    if err:
        return default, err
    if not rows:
        return default, None
    return (rows[0] or {}).get("value"), None


def set_site_setting(key: str, value: str, updated_by: Optional[str] = None) -> tuple:
    """写入/覆盖一条设置，返回 `(ok, err)`。

    用 PostgREST 的 upsert（`on_conflict=key` + `resolution=merge-duplicates`）：
    先查再写会有竞态（两次点击 / 两个标签页），upsert 是原子的。
    `updated_at` 由应用层显式写当前时间 —— 表的 DEFAULT now() 只在 INSERT
    生效，UPDATE 不会自动刷新，否则「最后修改时间」会在改完之后不动。
    """
    payload = {
        "key": str(key),
        "value": str(value),
        "updated_at": datetime.now(timezone.utc).isoformat(),
    }
    if updated_by:
        payload["updated_by"] = str(updated_by)
    _data, err = _supabase_request(
        "POST", SITE_SETTINGS_TABLE,
        params={"on_conflict": "key"},
        json_data=[payload],
        headers_extra={"Prefer": "resolution=merge-duplicates,return=representation"},
        return_error=True)
    return (err is None), err


def get_site_settings(keys: List[str]) -> tuple:
    """批量读多条设置，返回 `({key: value}, err)`。

    为什么批量：前台的侧边栏每次渲染都要判断店铺入口，若一条一个请求，
    就是 3 个 HTTP 串行；合并成一次 `key=in.(...)` 只花一个往返。
    """
    if not keys:
        return {}, None
    rows, err = _supabase_request(
        "GET", SITE_SETTINGS_TABLE,
        params={"select": "key,value", "key": f"in.({','.join(str(k) for k in keys)})"},
        return_error=True,
        # 这条直接跑在**前台侧边栏的渲染路径**上：网络抖动时若按默认 3 次 × 10 秒重试，
        # 缓存过期后的第一个访客会白卡半分钟。读失败本来就有「隐藏」兜底，不值得。
        retries=1, timeout=SITE_SETTINGS_TIMEOUT)
    if err:
        return {}, err
    return {str((r or {}).get("key")): (r or {}).get("value") for r in (rows or [])}, None


def check_site_settings_table() -> bool:
    """`site_settings` 表是否已建（供后台页提示管理员执行建表 SQL）。

    判据是「GET 拿到 list」：表不存在时 PostgREST 回 404 → 走 HTTPError 分支
    返回 None，与本函数要区分的「表在但没数据」（返回 `[]`，仍是 list）不会混。

    注意：页面**不靠这个布尔值判断要不要显示建表 SQL** —— 它分不出
    「表没建」和「网络抖动」。后台页改用 `site_settings.read_shop_entry()`
    的 `err.code/status`，本函数只给探针与运维排查用。
    """
    res = _supabase_request("GET", SITE_SETTINGS_TABLE,
                            params={"select": "key", "limit": "1"},
                            retries=1, timeout=SITE_SETTINGS_TIMEOUT)
    return isinstance(res, list)


# ===== 产品反馈（site_feedback） =====
# 侧栏表单和后台反馈列表共用这一层。表只授给 service_role，RLS 下不给
# anon / authenticated 任何策略；游客能提交是因为请求由 Streamlit 服务端
# 使用 service key 发出，而不是浏览器直连 Supabase。

SITE_FEEDBACK_TABLE = "site_feedback"
SITE_FEEDBACK_CATEGORIES = (
    "看不懂",
    "找不到功能",
    "页面报错",
    "数据有误",
    "功能建议",
    "其他",
)
SITE_FEEDBACK_MIN_MESSAGE = 5
SITE_FEEDBACK_MAX_MESSAGE = 1200
SITE_FEEDBACK_RATE_ERRORS = (
    (
        "CHILAM_FEEDBACK_VISITOR_RATE_LIMIT_10M",
        "VISITOR_RATE_LIMIT_10M",
        "当前网络提交反馈过于频繁，请 10 分钟后再试。",
    ),
    (
        "CHILAM_FEEDBACK_VISITOR_RATE_LIMIT_24H",
        "VISITOR_RATE_LIMIT_24H",
        "当前网络今天提交的反馈过多，请 24 小时后再试。",
    ),
    (
        "CHILAM_FEEDBACK_USER_RATE_LIMIT_10M",
        "USER_RATE_LIMIT_10M",
        "当前账号提交反馈过于频繁，请 10 分钟后再试。",
    ),
    (
        "CHILAM_FEEDBACK_USER_RATE_LIMIT_24H",
        "USER_RATE_LIMIT_24H",
        "当前账号今天提交的反馈过多，请 24 小时后再试。",
    ),
    (
        "CHILAM_FEEDBACK_ANON_SITE_RATE_LIMIT_10M",
        "ANON_SITE_RATE_LIMIT_10M",
        "当前匿名反馈较多，请稍后再试。",
    ),
    (
        "CHILAM_FEEDBACK_IDENTITY_UNAVAILABLE",
        "RATE_IDENTITY_UNAVAILABLE",
        "暂时无法确认反馈访客身份。请登录后提交，或复制下方内容交给管理员。",
    ),
)


def _valid_feedback_visitor_key(value: str) -> bool:
    return (
        len(value) == 64
        and value == value.lower()
        and all(char in "0123456789abcdef" for char in value)
    )


def create_site_feedback(
    *,
    category: str,
    message: str,
    page: str,
    section: str = "",
    contact: str = "",
    user_id: Optional[int] = None,
    visitor_key: Optional[str] = None,
    session_key: str,
) -> tuple:
    """写入一条产品反馈，返回 `(行, err)`。

    输入在数据层再校验一次，避免绕过页面直接调用时写入空消息或超长内容。
    `session_key` 在 SQL 中有唯一索引：同一 Streamlit 会话即使因并发点击
    rerun，最多也只落一条反馈。游客只接收服务端生成的 HMAC 访客摘要，绝不
    接收原 IP；登录用户完全忽略 `visitor_key`，只按数据库 `user_id` 配额。
    """
    category = str(category or "").strip()
    message = str(message or "").strip()
    page = str(page or "").strip()[:160]
    section = str(section or "").strip()[:160]
    contact = str(contact or "").strip()[:200]
    session_key = str(session_key or "").strip()[:128]
    visitor_key = str(visitor_key or "").strip().lower()

    if category not in SITE_FEEDBACK_CATEGORIES:
        return None, {"code": "INVALID_CATEGORY", "message": "请选择有效的反馈分类"}
    if len(message) < SITE_FEEDBACK_MIN_MESSAGE:
        return None, {
            "code": "MESSAGE_TOO_SHORT",
            "message": f"反馈说明至少 {SITE_FEEDBACK_MIN_MESSAGE} 个字",
        }
    if len(message) > SITE_FEEDBACK_MAX_MESSAGE:
        return None, {
            "code": "MESSAGE_TOO_LONG",
            "message": f"反馈说明不能超过 {SITE_FEEDBACK_MAX_MESSAGE} 个字",
        }
    if not session_key:
        return None, {"code": "INVALID_SESSION", "message": "反馈会话标识缺失"}

    payload = {
        "category": category,
        "message": message,
        "page": page,
        "section": section,
        "contact": contact,
        "session_key": session_key,
    }
    if user_id not in (None, ""):
        try:
            parsed_user_id = int(user_id)
        except (TypeError, ValueError):
            return None, {"code": "INVALID_USER", "message": "账号标识无效"}
        if parsed_user_id <= 0:
            return None, {"code": "INVALID_USER", "message": "账号标识无效"}
        payload["user_id"] = parsed_user_id
        payload.pop("visitor_key", None)
    else:
        if not _valid_feedback_visitor_key(visitor_key):
            return None, {
                "code": "RATE_IDENTITY_UNAVAILABLE",
                "message": (
                    "暂时无法确认反馈访客身份。请登录后提交，"
                    "或复制下方内容交给管理员。"
                ),
            }
        payload["visitor_key"] = visitor_key

    res, err = _supabase_request(
        "POST",
        SITE_FEEDBACK_TABLE,
        json_data=payload,
        return_error=True,
    )
    if err:
        raw = " ".join(
            str(err.get(key) or "") for key in ("code", "message", "detail")
        ).upper()
        for marker, code, message in SITE_FEEDBACK_RATE_ERRORS:
            if marker in raw:
                return None, {"code": code, "message": message}
        if str(err.get("code") or "").upper() == "23505":
            return None, {
                "code": "23505",
                "message": "本次会话已经提交过反馈",
            }
        # PostgREST detail may contain table names, SQL or schema internals.
        # The public form gets a stable safe message; the full error remains in
        # the server log printed by _supabase_request.
        return None, {
            "code": "FEEDBACK_WRITE_FAILED",
            "message": "反馈服务暂时不可用，请复制下方内容交给管理员。",
        }
    if isinstance(res, list) and res:
        return res[0], None
    if isinstance(res, dict) and res:
        return res, None
    return None, {"code": "UNKNOWN", "message": "反馈写入返回空"}


def get_site_feedback(
    status: Optional[str] = None,
    limit: int = 30,
    offset: int = 0,
) -> tuple:
    """读取反馈，返回 `(行列表, err)`。

    `status` 为 `new` / `handled`；不传则返回全部。取数失败必须与“没有反馈”
    分开：前者返回 err，后台页面据此提示迁移或网络问题。
    """
    if status not in (None, "new", "handled"):
        return [], {"code": "INVALID_STATUS", "message": "反馈状态无效"}
    try:
        safe_limit = max(1, min(int(limit), 1000))
        safe_offset = max(0, int(offset))
    except (TypeError, ValueError):
        return [], {"code": "INVALID_PAGE", "message": "分页参数无效"}
    params = {
        "select": "*",
        "order": "created_at.desc",
        "limit": str(safe_limit),
        "offset": str(safe_offset),
    }
    if status in ("new", "handled"):
        params["status"] = f"eq.{status}"
    rows, err = _supabase_request(
        "GET",
        SITE_FEEDBACK_TABLE,
        params=params,
        return_error=True,
    )
    if err:
        return [], err
    if not isinstance(rows, list):
        return [], {
            "code": "INVALID_RESPONSE",
            "message": "反馈服务返回了无法识别的数据",
        }
    return rows, None


def mark_site_feedback_handled(
    feedback_id: int, handled_by: Optional[str] = None
) -> tuple:
    """把反馈标记为已处理，返回 `(ok, err)`。"""
    try:
        feedback_id = int(feedback_id)
    except (TypeError, ValueError):
        return False, {"code": "INVALID_ID", "message": "反馈编号无效"}
    data = {
        "status": "handled",
        "handled_at": datetime.now(timezone.utc).isoformat(),
        "handled_by": str(handled_by or "")[:200],
    }
    res, err = _supabase_request(
        "PATCH",
        f"{SITE_FEEDBACK_TABLE}?status=eq.new&id=eq.{feedback_id}",
        json_data=data,
        return_error=True,
    )
    if err:
        return False, err
    if isinstance(res, list) and res:
        return True, None
    # A concurrent click may already have changed the row to handled. Treat that
    # as an idempotent success, while still reporting rows that disappeared.
    rows, read_err = _supabase_request(
        "GET",
        SITE_FEEDBACK_TABLE,
        params={
            "id": f"eq.{feedback_id}",
            "select": "id,status",
            "limit": "1",
        },
        return_error=True,
        retries=1,
        timeout=8,
    )
    if read_err:
        return False, {"code": "STATE_UNKNOWN", "message": "无法确认反馈当前状态"}
    if isinstance(rows, list) and rows and rows[0].get("status") == "handled":
        return True, None
    return False, {"code": "NO_ROW", "message": "没有更新到任何反馈行"}
