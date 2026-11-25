"""Validation, client identity and response security helpers."""
from __future__ import annotations

import ipaddress
import re
import socket
from urllib.parse import urlsplit, urlunsplit

from fastapi import Request
from fastapi.responses import Response

from audit_config import TRUST_PROXY_HEADERS


class UserInputError(ValueError):
    """ValueError raised by user-input validation; the API maps it to 422."""
    user_input = True


def normalize_website(value: str) -> str:
    value = value.strip()
    if not value or len(value) > 2048 or any(ord(char) < 32 for char in value):
        raise UserInputError("请输入有效的公开网站地址")
    if "://" not in value:
        value = "https://" + value
    parsed = urlsplit(value)
    if parsed.scheme not in {"http", "https"} or not parsed.hostname or parsed.username or parsed.password:
        raise UserInputError("仅支持公开的 HTTP/HTTPS 网站地址")
    try:
        host = parsed.hostname.encode("idna").decode("ascii")
        port = parsed.port
    except (UnicodeError, ValueError) as exc:
        raise UserInputError("网站域名或端口无效") from exc
    if port is not None and not 1 <= port <= 65535:
        raise UserInputError("网站端口无效")
    netloc = f"[{host}]" if ":" in host else host
    if port:
        netloc += f":{port}"
    path = parsed.path or "/"
    return urlunsplit((parsed.scheme, netloc, path, parsed.query, ""))


def validate_public_hostname(url: str) -> None:
    """Reject local/non-public targets before an outbound fetch."""
    host = urlsplit(url).hostname
    if not host:
        raise UserInputError("网站地址缺少主机名")
    try:
        addresses = {item[4][0] for item in socket.getaddrinfo(host, None, type=socket.SOCK_STREAM)}
    except socket.gaierror as exc:
        raise UserInputError("网站域名无法解析") from exc
    if not addresses:
        raise UserInputError("网站域名没有可用地址")
    for value in addresses:
        address = ipaddress.ip_address(value)
        if not address.is_global:
            raise UserInputError("不允许扫描内网或非公开地址")


def validate_external_http_url(value: str) -> str:
    parsed = urlsplit(value)
    if parsed.scheme not in {"http", "https"} or not parsed.hostname or parsed.username or parsed.password:
        raise UserInputError("引用链接协议或地址无效")
    return value


def normalize_domain(url: str) -> str:
    return (urlsplit(url).hostname or "").lower()


def normalize_brand(value: str) -> str:
    value = " ".join(value.strip().split())
    if not 1 <= len(value) <= 100:
        raise UserInputError("品牌名称长度应为 1–100 个字符")
    return value


def normalize_aliases(values: list[str], brand: str) -> list[str]:
    aliases = {brand.casefold()}
    for value in values[:8]:
        cleaned = " ".join(value.strip().split())
        if cleaned and len(cleaned) <= 100:
            aliases.add(cleaned.casefold())
    return sorted(aliases)


def client_ip(request: Request) -> str:
    if TRUST_PROXY_HEADERS:
        forwarded = request.headers.get("x-forwarded-for")
        if forwarded:
            raw = forwarded.split(",", 1)[0].strip()[:64]
            # In proxy mode only well-formed public IPs are trusted; otherwise a
            # single X-Forwarded-For spoof would defeat every rate-limit bucket.
            if ipaddress.ip_address(raw).is_global:
                return raw
    return request.client.host if request.client else "unknown"


def apply_security_headers(response: Response, path: str) -> None:
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["X-Frame-Options"] = "DENY"
    response.headers["Referrer-Policy"] = "no-referrer"
    response.headers["Permissions-Policy"] = "camera=(), microphone=(), geolocation=()"
    response.headers["Content-Security-Policy"] = (
        "default-src 'self'; base-uri 'self'; object-src 'none'; frame-ancestors 'none'; "
        "script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; "
        "connect-src 'self'; font-src 'self'; form-action 'self'"
    )
    if path.startswith("/api/") or path == "/report":
        response.headers["Cache-Control"] = "no-store"


def valid_email(value: str) -> str:
    value = value.strip().lower()
    if len(value) > 254 or not re.fullmatch(r"[^\s@]+@[^\s@]+\.[^\s@]+", value):
        raise UserInputError("请输入有效邮箱地址")
    return value
