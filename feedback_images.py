"""One validated screenshot per feedback, stored in a private Supabase bucket."""
from __future__ import annotations

import hashlib
import io
import re
import warnings

from PIL import Image, ImageOps, UnidentifiedImageError
import requests

import database

BUCKET = 'site-feedback'
MAX_BYTES = 5 * 1024 * 1024
MAX_PIXELS = 16_000_000


def prepare(raw: bytes) -> bytes:
    """Decode a real image and store only its pixels, without original metadata."""
    if not raw or len(raw) > MAX_BYTES:
        raise ValueError('截图不能为空，且不能超过 5 MB。')
    try:
        with warnings.catch_warnings():
            warnings.simplefilter('error', Image.DecompressionBombWarning)
            with Image.open(io.BytesIO(raw)) as image:
                if image.format not in ('PNG', 'JPEG', 'WEBP'):
                    raise ValueError('请上传 PNG、JPG 或 WebP 截图。')
                if image.width * image.height > MAX_PIXELS:
                    raise ValueError('截图分辨率过大，请缩小到 1600 万像素以内。')
                image = ImageOps.exif_transpose(image).convert('RGB')
                image.thumbnail((2560, 2560))
                output = io.BytesIO()
                image.save(output, format='JPEG', quality=92, optimize=True)
                result = output.getvalue()
                if len(result) > MAX_BYTES:
                    raise ValueError('截图过大，请缩小后重新上传。')
                return result
    except (OSError, UnidentifiedImageError, Image.DecompressionBombError, Image.DecompressionBombWarning) as exc:
        raise ValueError('无法读取这张截图，请重新导出为 PNG、JPG 或 WebP。') from exc


def _folder(feedback_id):
    if isinstance(feedback_id, bool) or not re.fullmatch(r'[1-9]\d*', str(feedback_id)):
        raise ValueError('反馈编号无效。')
    return str(feedback_id)


def _request(method, path, **kwargs):
    base, key = database._get_config()
    if not base or not key:
        raise ValueError('截图存储暂不可用。')
    headers = {'apikey':key, 'Authorization':'Bearer '+key, **kwargs.pop('headers', {})}
    response = requests.request(method, base+'/storage/v1/'+path,
                                headers=headers, timeout=(5,20), **kwargs)
    response.raise_for_status()
    return response


def upload(feedback_id, image: bytes):
    """The ID must come from the successful feedback insert in this session."""
    folder = _folder(feedback_id)
    if not image or len(image) > MAX_BYTES:
        return '截图过大或为空，请重新选择。'
    name = hashlib.sha256(image).hexdigest()+'.jpg'
    try:
        _request('POST', f'object/{BUCKET}/{folder}/{name}', data=image,
                 headers={'Content-Type':'image/jpeg','x-upsert':'true'})
    except (requests.RequestException, ValueError):
        return '文字反馈已收到，截图暂未保存。请点击重试上传截图。'
    return None


def load(feedback_id):
    """Called only after the inbox has verified the administrator in the database."""
    folder = _folder(feedback_id)
    try:
        entries = _request('POST', f'object/list/{BUCKET}',
            json={'prefix':folder+'/', 'limit':1, 'sortBy':{'column':'created_at','order':'desc'}}).json()
        if not isinstance(entries, list):
            raise ValueError('invalid list')
        if not entries:
            return None, None
        name = entries[0].get('name', '')
        if not re.fullmatch(r'[a-f0-9]{64}\.jpg', name):
            raise ValueError('invalid object name')
        with _request('GET', f'object/authenticated/{BUCKET}/{folder}/{name}',stream=True) as response:
            raw = response.raw.read(MAX_BYTES+1)
        if len(raw) > MAX_BYTES or hashlib.sha256(raw).hexdigest()+'.jpg' != name:
            raise ValueError('invalid image contents')
        return raw, None
    except (requests.RequestException, ValueError, KeyError, TypeError):
        return None, '暂时无法读取截图，请稍后重试。'
