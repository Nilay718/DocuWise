"""Lightweight zero-dependency Redis RESP2 client for distributed /process locks."""

from __future__ import annotations

import socket
import ssl
from typing import Optional
from urllib.parse import parse_qs, unquote, urlparse

from utils.logger import get_logger

logger = get_logger(__name__)

_MAX_RESP_BYTES = 1024 * 1024
_MAX_ARRAY_ELEMENTS = 1024

_RELEASE_LUA = (
    "if redis.call('get', KEYS[1]) == ARGV[1] then "
    "return redis.call('del', KEYS[1]) "
    "else return 0 end"
)

_RENEW_LUA = (
    "if redis.call('get', KEYS[1]) == ARGV[1] then "
    "return redis.call('pexpire', KEYS[1], ARGV[2]) "
    "else return 0 end"
)


class RedisCoordinationError(RuntimeError):
    """Raised when Redis distributed coordination cannot be completed safely."""


def validate_redis_url(raw_url: str) -> str:
    trimmed = (raw_url or "").strip()
    if not trimmed:
        return ""
    if any(ch in trimmed for ch in ("\r", "\n", "\x00")):
        raise ValueError("REDIS_URL cannot contain control characters")
    parsed = urlparse(trimmed)
    if parsed.scheme not in ("redis", "rediss") or not parsed.hostname:
        raise ValueError("REDIS_URL must be a valid redis:// or rediss:// URL")
    port = parsed.port
    if port is not None and not (1 <= port <= 65535):
        raise ValueError("REDIS_URL port must be between 1 and 65535")
    if parsed.path and parsed.path != "/":
        db_part = parsed.path.lstrip("/")
        if not (db_part.isascii() and db_part.isdigit()):
            raise ValueError("REDIS_URL database index in path must be a non-negative integer")
    if parsed.scheme == "rediss" and parsed.query:
        query_params = parse_qs(parsed.query, keep_blank_values=True)
        for key in ("ssl_cert_reqs", "cert_reqs"):
            vals = [v.strip().lower() for v in query_params.get(key, [])]
            if any(v in ("none", "cert_none", "optional", "cert_optional") for v in vals):
                raise ValueError(f"REDIS_URL cannot weaken TLS certificate verification via {key}")
    return trimmed


class _RespReader:
    """Minimal buffered RESP2 protocol reader over a TCP/TLS socket."""

    def __init__(self, sock: socket.socket):
        self._sock = sock
        self._buf = bytearray()

    def _read_more(self, min_bytes: int = 1) -> None:
        while len(self._buf) < min_bytes:
            chunk = self._sock.recv(4096)
            if not chunk:
                raise RedisCoordinationError("Redis closed connection unexpectedly")
            if len(self._buf) + len(chunk) > _MAX_RESP_BYTES:
                raise RedisCoordinationError("Redis reply exceeded maximum buffered size")
            self._buf.extend(chunk)

    def _read_line(self) -> bytes:
        while True:
            idx = self._buf.find(b"\r\n")
            if idx != -1:
                line = bytes(self._buf[:idx])
                del self._buf[: idx + 2]
                return line
            self._read_more(len(self._buf) + 1)

    def _read_exact(self, n: int) -> bytes:
        if n < 0 or n > _MAX_RESP_BYTES:
            raise RedisCoordinationError(f"Invalid RESP read length: {n}")
        if len(self._buf) < n:
            self._read_more(n)
        out = bytes(self._buf[:n])
        del self._buf[:n]
        return out

    def read_reply(self, depth: int = 0):
        if depth > 8:
            raise RedisCoordinationError("RESP array nesting exceeded maximum depth")
        line = self._read_line()
        if not line:
            raise RedisCoordinationError("Empty RESP reply from Redis")
        prefix = line[:1]
        payload = line[1:]

        if prefix == b"+":
            return payload.decode("utf-8", errors="replace")
        if prefix == b"-":
            raise RedisCoordinationError(payload.decode("utf-8", errors="replace"))
        if prefix == b":":
            try:
                return int(payload)
            except ValueError as exc:
                raise RedisCoordinationError(f"Malformed RESP integer reply: {payload!r}") from exc
        if prefix == b"$":
            try:
                length = int(payload)
            except ValueError as exc:
                raise RedisCoordinationError(f"Malformed RESP bulk length: {payload!r}") from exc
            if length == -1:
                return None
            if length < -1 or length > _MAX_RESP_BYTES:
                raise RedisCoordinationError(f"Invalid RESP bulk string length: {length}")
            data = self._read_exact(length)
            crlf = self._read_exact(2)
            if crlf != b"\r\n":
                raise RedisCoordinationError("Malformed bulk string terminator from Redis")
            return data.decode("utf-8", errors="replace")
        if prefix == b"*":
            try:
                count = int(payload)
            except ValueError as exc:
                raise RedisCoordinationError(f"Malformed RESP array length: {payload!r}") from exc
            if count == -1:
                return None
            if count < -1 or count > _MAX_ARRAY_ELEMENTS:
                raise RedisCoordinationError(f"Invalid RESP array length: {count}")
            return [self.read_reply(depth=depth + 1) for _ in range(count)]
        raise RedisCoordinationError(f"Unsupported RESP reply prefix: {prefix!r}")


def _encode_command(*args) -> bytes:
    parts = [f"*{len(args)}\r\n".encode("ascii")]
    for arg in args:
        raw = str(arg).encode("utf-8")
        parts.append(f"${len(raw)}\r\n".encode("ascii"))
        parts.append(raw + b"\r\n")
    return b"".join(parts)


class RedisLockClient:
    """Stateless-connection Redis client using bounded timeouts for lock acquisition/renewal/release."""

    def __init__(self, redis_url: str, timeout_s: float = 1.5):
        self.redis_url = validate_redis_url(redis_url)
        if not self.redis_url:
            raise ValueError("redis_url must be non-empty")
        self.timeout_s = float(timeout_s)
        parsed = urlparse(self.redis_url)
        self.host = parsed.hostname
        self.port = parsed.port or 6379
        self.use_tls = parsed.scheme == "rediss"
        self.username = unquote(parsed.username) if parsed.username else None
        self.password = unquote(parsed.password) if parsed.password else None
        db_part = parsed.path.lstrip("/") if parsed.path and parsed.path != "/" else ""
        self.db = int(db_part) if db_part else 0

    def _open_socket(self) -> socket.socket:
        raw_sock = socket.create_connection((self.host, self.port), timeout=self.timeout_s)
        try:
            raw_sock.settimeout(self.timeout_s)
            if self.use_tls:
                ctx = ssl.create_default_context()
                return ctx.wrap_socket(raw_sock, server_hostname=self.host)
            return raw_sock
        except Exception:
            try:
                raw_sock.close()
            except OSError:
                pass
            raise

    def command(self, *args):
        sock = None
        try:
            sock = self._open_socket()
            reader = _RespReader(sock)

            if self.password is not None:
                auth_args = ("AUTH", self.username, self.password) if self.username else ("AUTH", self.password)
                sock.sendall(_encode_command(*auth_args))
                auth_reply = reader.read_reply()
                if auth_reply != "OK":
                    raise RedisCoordinationError(f"Unexpected Redis AUTH reply: {auth_reply!r}")

            if self.db:
                sock.sendall(_encode_command("SELECT", self.db))
                select_reply = reader.read_reply()
                if select_reply != "OK":
                    raise RedisCoordinationError(f"Unexpected Redis SELECT reply: {select_reply!r}")

            sock.sendall(_encode_command(*args))
            return reader.read_reply()
        except RedisCoordinationError:
            raise
        except (OSError, TimeoutError, ValueError, ssl.SSLError) as exc:
            raise RedisCoordinationError(f"Redis command failed: {exc}") from exc
        finally:
            if sock is not None:
                try:
                    sock.close()
                except OSError:
                    pass

    @staticmethod
    def _expect_int(reply, op_name: str) -> int:
        if isinstance(reply, bool) or not isinstance(reply, int):
            raise RedisCoordinationError(f"Unexpected non-integer Redis reply for {op_name}: {reply!r}")
        return reply

    def acquire_lock(self, key: str, token: str, ttl_ms: int) -> bool:
        reply = self.command("SET", key, token, "NX", "PX", max(1000, int(ttl_ms)))
        if reply == "OK":
            return True
        if reply is None:
            return False
        raise RedisCoordinationError(f"Unexpected Redis reply for SET NX PX: {reply!r}")

    def renew_lock(self, key: str, token: str, ttl_ms: int) -> bool:
        reply = self.command("EVAL", _RENEW_LUA, 1, key, token, max(1000, int(ttl_ms)))
        return self._expect_int(reply, "EVAL renew") > 0

    def release_lock(self, key: str, token: str) -> bool:
        reply = self.command("EVAL", _RELEASE_LUA, 1, key, token)
        return self._expect_int(reply, "EVAL release") > 0

    def exists_any(self, *keys: str) -> bool:
        clean_keys = [k for k in keys if k]
        if not clean_keys:
            return False
        reply = self.command("EXISTS", *clean_keys)
        return self._expect_int(reply, "EXISTS") > 0

    def get_value(self, key: str) -> Optional[str]:
        reply = self.command("GET", key)
        if reply is not None and not isinstance(reply, str):
            raise RedisCoordinationError(f"Unexpected Redis reply for GET: {reply!r}")
        return reply
