"""HTTP client for the router (stdlib only). Mirrors the TypeScript `@tinyhumansai/toolrouter`."""

from __future__ import annotations

import json
import os
import time
import urllib.error
import urllib.request
from dataclasses import dataclass, field
from typing import Any, Callable, Dict, List, Optional, Tuple
from urllib.parse import quote, urlparse

VERSION = "0.2.0"
DEFAULT_BASE_URL = "https://toolrouter.tinyhumans.ai/api"

# transport(method, url, headers, body, timeout) -> (status, response headers, response bytes)
Transport = Callable[[str, str, Dict[str, str], Optional[bytes], float], Tuple[int, Dict[str, str], bytes]]


def resolve_base_url(url: str) -> str:
    """A URL with a path is used as given; a bare origin gets /api on toolrouter.tinyhumans.ai,
    /api/router on other *.tinyhumans.ai hosts (Portal) and /v1 anywhere else (self-hosted routerd)."""
    u = urlparse(url)
    path = u.path.rstrip("/")
    if not path:
        host = u.hostname or ""
        if host == "toolrouter.tinyhumans.ai":
            path = "/api"
        elif host == "tinyhumans.ai" or host.endswith(".tinyhumans.ai"):
            path = "/api/router"
        else:
            path = "/v1"
    return f"{u.scheme}://{u.netloc}{path}"


class ToolRouterError(Exception):
    """An error answer from the router, or a transport failure (status 0, code network/timeout)."""

    def __init__(self, message: str, status: int, code: str, request_id: Optional[str] = None,
                 retry_after: Optional[float] = None):
        super().__init__(message)
        self.status = status
        self.code = code
        self.request_id = request_id
        self.retry_after = retry_after


@dataclass
class Decision:
    """The router's answer: `call` (run `tool` with `args`), `clarify` (ask `question`) or `agent`."""

    decision: str
    tool: Optional[str] = None
    args: Dict[str, Any] = field(default_factory=dict)
    missing: List[str] = field(default_factory=list)
    question: Optional[str] = None
    confidence: float = 0.0
    kind: Optional[str] = None
    tools: List[str] = field(default_factory=list)
    reason: Optional[str] = None
    route_id: Optional[str] = None
    savings: Optional[Dict[str, Any]] = None
    raw: Dict[str, Any] = field(default_factory=dict)

    @classmethod
    def from_json(cls, d: Dict[str, Any]) -> "Decision":
        return cls(
            decision=d.get("decision", "agent"),
            tool=d.get("tool"),
            args=d.get("args") or {},
            missing=d.get("missing") or [],
            question=d.get("question"),
            confidence=d.get("confidence", 0.0),
            kind=d.get("kind"),
            tools=d.get("tools") or [],
            reason=d.get("reason"),
            route_id=d.get("route_id"),
            savings=d.get("savings"),
            raw=d,
        )


def _urllib_transport(method: str, url: str, headers: Dict[str, str], body: Optional[bytes],
                      timeout: float) -> Tuple[int, Dict[str, str], bytes]:
    req = urllib.request.Request(url, data=body, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return r.status, {k.lower(): v for k, v in r.headers.items()}, r.read()
    except urllib.error.HTTPError as e:
        return e.code, {k.lower(): v for k, v in e.headers.items()}, e.read()


class ToolRouter:
    """Typed-ish client: create a session over your tools, then route tasks."""

    def __init__(self, api_key: Optional[str] = None, base_url: Optional[str] = None,
                 headers: Optional[Dict[str, str]] = None, timeout: float = 30.0,
                 client_name: str = "python", transport: Optional[Transport] = None):
        self.base_url = resolve_base_url(base_url or os.environ.get("TOOLROUTER_URL") or DEFAULT_BASE_URL)
        # Keys read from files and secret stores often end in a newline, which http.client refuses in a header.
        self.api_key = (api_key if api_key is not None else os.environ.get("TOOLROUTER_API_KEY") or "").strip() or None
        self.timeout = timeout
        # An explicit User-Agent matters: the hosted router sits behind Cloudflare, which answers urllib's default
        # "Python-urllib/x.y" with 403 (error 1010).
        self.headers = {"X-ToolRouter-Client": f"{client_name}/{VERSION}", "User-Agent": f"toolrouter-python/{VERSION}",
                        **(headers or {})}
        self._transport = transport or _urllib_transport

    def create_session(self, tools: List[Dict[str, Any]], metadata: Optional[Dict[str, str]] = None,
                       ttl_seconds: Optional[int] = None) -> Dict[str, Any]:
        body: Dict[str, Any] = {"tools": tools}
        if metadata:
            body["metadata"] = metadata
        if ttl_seconds:
            body["ttl_seconds"] = ttl_seconds
        return self._request("POST", "/sessions", body)

    def delete_session(self, session_id: str) -> None:
        self._request("DELETE", f"/sessions/{quote(session_id, safe='')}")

    def shortlist(self, session_id: str, task: str, k: Optional[int] = None) -> Dict[str, Any]:
        body: Dict[str, Any] = {"task": task}
        if k:
            body["k"] = k
        return self._request("POST", f"/sessions/{quote(session_id, safe='')}/shortlist", body)

    def route(self, session_id: str, task: str, context: Optional[str] = None, now: Optional[str] = None,
              scope: Optional[Dict[str, Any]] = None, options: Optional[Dict[str, Any]] = None,
              baseline: Optional[Dict[str, Any]] = None) -> Decision:
        body: Dict[str, Any] = {"task": task}
        for k, v in (("context", context), ("now", now), ("scope", scope), ("options", options),
                     ("baseline", baseline)):
            if v:
                body[k] = v
        return Decision.from_json(self._request("POST", f"/sessions/{quote(session_id, safe='')}/route", body))

    def savings(self, days: int = 30) -> Dict[str, Any]:
        """What the router saved this API key over the last `days` days (est.)."""
        return self._request("GET", f"/savings?days={int(days)}")

    def _request(self, method: str, path: str, body: Any = None) -> Any:
        headers = {"accept": "application/json", **self.headers}
        data = None
        if body is not None:
            headers["content-type"] = "application/json"
            data = json.dumps(body).encode()
        if self.api_key:
            headers["authorization"] = f"Bearer {self.api_key}"
        try:
            status, rh, raw = self._transport(method, self.base_url + path, headers, data, self.timeout)
        except TimeoutError as e:
            raise ToolRouterError(f"tool router timed out after {self.timeout}s", 0, "timeout") from e
        except OSError as e:
            raise ToolRouterError(f"tool router unreachable at {self.base_url}: {e}", 0, "network") from e
        if status == 204 or not raw:
            parsed: Any = None
        else:
            try:
                parsed = json.loads(raw)
            except ValueError:
                parsed = None
        if status >= 400:
            err = (parsed or {}).get("error", {}) if isinstance(parsed, dict) else {}
            try:
                retry = float(rh.get("retry-after", ""))
            except ValueError:
                retry = None
            raise ToolRouterError(err.get("message") or f"HTTP {status}", status, err.get("code", "http_error"),
                                  err.get("request_id") or rh.get("x-request-id"), retry)
        return parsed


class RouterSession:
    """One router session over a fixed tool set, created on first use and again if it expires."""

    def __init__(self, client: ToolRouter, tools: List[Dict[str, Any]], metadata: Optional[Dict[str, str]] = None,
                 indexing_retries: int = 5, retry_delay: float = 0.2):
        self.client = client
        self.tools = tools
        self.metadata = metadata
        self._retries = indexing_retries
        self._delay = retry_delay
        self._id: Optional[str] = None

    def session_id(self) -> str:
        if self._id is None:
            self._id = self.client.create_session(self.tools, self.metadata)["session_id"]
        return self._id

    def route(self, task: str, **kw: Any) -> Decision:
        return self._with_session(lambda sid: self.client.route(sid, task, **kw))

    def shortlist(self, task: str, k: Optional[int] = None) -> Dict[str, Any]:
        return self._with_session(lambda sid: self.client.shortlist(sid, task, k))

    def close(self) -> None:
        sid, self._id = self._id, None
        if sid:
            try:
                self.client.delete_session(sid)
            except ToolRouterError:
                pass

    def _with_session(self, fn: Callable[[str], Any]) -> Any:
        recreated = False
        attempt = 0
        while True:
            sid = self.session_id()
            try:
                return fn(sid)
            except ToolRouterError as e:
                if e.code == "not_found" and not recreated:
                    recreated, self._id = True, None
                    continue
                if e.code == "indexing" and attempt < self._retries:
                    attempt += 1
                    time.sleep(self._delay)
                    continue
                raise
