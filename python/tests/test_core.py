import json
import os
import sys
import time
import unittest
from datetime import datetime

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "src"))
sys.path.insert(0, os.path.dirname(__file__))

from fakes import FakeTransport  # noqa: E402
from toolrouter import (Decision, Hidden, RoutedToolset, RouterSession, ToolRouter, ToolRouterError, estimate_tokens,  # noqa: E402
                        format_pct, format_report, pct_saved, resolve_base_url)

SCHEMA = {"type": "object", "properties": {"city": {"type": "string"}}, "required": ["city"]}


def toolset(decision, execute="all", **kw):
    t = FakeTransport(decision, **kw)
    ran = []
    tools = [
        Hidden("get_weather", "Current weather for a city.", lambda a: (ran.append(a), f"sunny in {a['city']}")[1], SCHEMA),
        Hidden("send_email", "Send an email.", lambda a: ran.append(a), {"type": "object", "properties": {}}, kind="write"),
    ]
    return RoutedToolset(tools, client_name="python", api_key="trk_x", base_url="http://r.test/v1", transport=t, execute=execute), t, ran


class CoreTests(unittest.TestCase):
    def test_base_url(self):
        self.assertEqual(resolve_base_url("https://toolrouter.tinyhumans.ai"), "https://toolrouter.tinyhumans.ai/api")
        self.assertEqual(resolve_base_url("http://localhost:8080"), "http://localhost:8080/v1")
        self.assertEqual(resolve_base_url("https://portal.tinyhumans.ai"), "https://portal.tinyhumans.ai/api/router")
        self.assertEqual(resolve_base_url("http://x/v1/"), "http://x/v1")

    def test_client_sends_header_and_key(self):
        t = FakeTransport()
        c = ToolRouter(api_key="trk_x", base_url="http://r.test", transport=t)
        c.create_session([{"name": "a", "description": "d"}])
        h = t.calls[0]["headers"]
        self.assertEqual(h["authorization"], "Bearer trk_x")
        self.assertTrue(h["X-ToolRouter-Client"].startswith("python/"))
        self.assertEqual(t.calls[0]["path"], "/v1/sessions")

    def test_client_names_itself_in_user_agent(self):
        # The hosted router's CDN rejects urllib's default "Python-urllib/x" agent with a 403.
        t = FakeTransport()
        ToolRouter(api_key="trk_x", base_url="http://r.test", transport=t).create_session([{"name": "a", "description": "d"}])
        ua = {k.lower(): v for k, v in t.calls[0]["headers"].items()}.get("user-agent", "")
        self.assertTrue(ua.startswith("toolrouter-python/"), ua)
        t = FakeTransport()
        ToolRouter(base_url="http://r.test", transport=t, headers={"User-Agent": "mine/1"}).savings()
        self.assertEqual(t.calls[0]["headers"]["User-Agent"], "mine/1")

    @unittest.skipUnless(hasattr(time, "tzset"), "needs time.tzset")
    def test_the_clock_sent_is_local_time_with_its_offset(self):
        def restore(tz=os.environ.get("TZ")):
            os.environ.pop("TZ", None) if tz is None else os.environ.update(TZ=tz)
            time.tzset()
        self.addCleanup(restore)
        os.environ["TZ"] = "Asia/Kolkata"
        time.tzset()
        ts, t, _ = toolset({"decision": "agent", "tools": []})
        ts.route("what is on tomorrow")
        now = next(c["body"]["now"] for c in t.calls if c["path"].endswith("/route"))
        self.assertTrue(now.endswith("+05:30"), now)
        self.assertLess(abs(datetime.fromisoformat(now).timestamp() - time.time()), 5)

    def test_route_runs_chosen_tool_and_tallies(self):
        ts, t, ran = toolset({"decision": "call", "tool": "get_weather", "args": {"city": "Paris"}, "kind": "read"})
        self.assertEqual(ts.route("weather in Paris"), "sunny in Paris")
        self.assertEqual(ran, [{"city": "Paris"}])
        route = [c for c in t.calls if c["path"].endswith("/route")][0]["body"]
        self.assertEqual(route["baseline"]["context_tokens"], ts.context_tokens)
        self.assertEqual(route["baseline"]["client"], "python")
        s = ts.stats()
        self.assertEqual((s.routes, s.counted), (1, 1))
        self.assertEqual(s.tokens_saved, max(0, ts.context_tokens - ts.replacement_tokens) * 2)

    def test_server_savings_win(self):
        ts, _, _ = toolset({"decision": "call", "tool": "get_weather", "args": {"city": "x"}, "kind": "read",
                            "savings": {"tokens_saved": 1234, "cost_saved_usd": 0.5}})
        ts.route("weather")
        self.assertEqual(ts.stats().tokens_saved, 1234)
        self.assertEqual(ts.stats().cost_saved_usd, 0.5)

    def test_tally_pct_is_ratio_of_sums_and_falls_back_when_server_omits_it(self):
        ts, _, _ = toolset({"decision": "call", "tool": "get_weather", "args": {"city": "x"}, "kind": "read",
                            "savings": {"tokens_saved": 100, "context_tokens": 100, "frontier_reads": 1}})
        ts.route("a")
        ts.session.route = lambda *a, **k: Decision.from_json(
            {"decision": "agent", "savings": {"tokens_saved": 0, "context_tokens": 900, "frontier_reads": 1}})
        ts.route("b")
        s = ts.stats()
        self.assertEqual((s.tokens_saved, s.baseline_tokens, s.pct_saved), (100, 1000, 10.0))  # not (100 + 0) / 2
        self.assertEqual(s.summary(), "2 routes, ~100 tokens saved (10%, ~$0.0003 est.)")

    def test_local_fallback_tally_has_a_baseline(self):
        ts, _, _ = toolset({"decision": "call", "tool": "get_weather", "args": {"city": "x"}, "kind": "read"})
        ts.route("a")
        s = ts.stats()
        self.assertEqual(s.baseline_tokens, ts.context_tokens * 2)
        self.assertEqual(s.pct_saved, pct_saved({"tokens_saved": s.tokens_saved, "baseline_tokens": s.baseline_tokens}))

    def test_pct_saved_helper(self):
        self.assertEqual(pct_saved({"pct_saved": 12.3, "tokens_saved": 1, "baseline_tokens": 1}), 12.3)
        self.assertEqual(pct_saved({"tokens_saved": 34648, "baseline_tokens": 36468}), 95.0)
        self.assertEqual(pct_saved({"tokens_saved": 34648, "context_tokens": 18234, "frontier_reads": 2}), 95.0)
        self.assertEqual(pct_saved({"tokens_saved": 1, "baseline_tokens": 3}), 33.3)
        self.assertEqual(pct_saved({"tokens_saved": 0, "baseline_tokens": 0}), 0.0)
        self.assertIsNone(pct_saved({"tokens_saved": 500}))
        self.assertIsNone(pct_saved(None))
        self.assertEqual([format_pct(p) for p in (95.0, 77.2, 4.9, 0.0, None)], ["95%", "77%", "4.9%", "0%", ""])

    def test_format_report_with_and_without_server_pct(self):
        total = {"tokens_saved": 1_234_567, "cost_saved_usd": 3.7, "routes": 40, "baseline_tokens": 1_600_000}
        self.assertEqual(format_report({"total": {**total, "pct_saved": 77.2}}),
                         "Last 30 days: ~1.2M tokens saved (77%), ~$3.70 est. over 40 routes")
        self.assertIn("(77%)", format_report({"total": total}, 7))  # older server: from baseline_tokens
        no_baseline = {k: v for k, v in total.items() if k != "baseline_tokens"}
        self.assertNotIn("%", format_report({"total": no_baseline}))

    def test_agent_counts_zero_and_clarify_asks(self):
        ts, _, _ = toolset({"decision": "agent", "tools": ["send_email"]})
        self.assertIn("send_email", ts.route("plan a trip"))
        self.assertEqual(ts.stats().tokens_saved, 0)
        ts, _, _ = toolset({"decision": "clarify", "tool": "send_email", "missing": ["to"], "question": "To whom?"})
        self.assertEqual(ts.route("email"), "Need more information: To whom?")

    def test_reads_policy_holds_writes(self):
        ts, _, ran = toolset({"decision": "call", "tool": "send_email", "args": {"to": "a@b.c"}, "kind": "write"}, execute="reads")
        self.assertIn("Not run", ts.route("email a@b.c"))
        self.assertEqual(ran, [])

    def test_tool_errors_go_to_the_model(self):
        t = FakeTransport({"decision": "call", "tool": "boom", "args": {}, "kind": "read"})

        def boom(_):
            raise RuntimeError("nope")

        ts = RoutedToolset([Hidden("boom", "Fails.", boom)], client_name="python", base_url="http://r.test/v1", transport=t)
        self.assertEqual(ts.route("do it"), "Error running boom: nope")

    def test_find_lists_shortlist(self):
        ts, _, _ = toolset({}, shortlist=[{"name": "get_weather", "description": "Current weather for a city."}])
        self.assertEqual(ts.find("weather"), "get_weather: Current weather for a city.")

    def test_session_recreated_once_when_expired(self):
        calls = {"n": 0}
        inner = FakeTransport({"decision": "agent"})

        def transport(method, url, headers, body, timeout):
            if url.endswith("/route"):
                calls["n"] += 1
                if calls["n"] == 1:
                    return 404, {}, json.dumps({"error": {"code": "not_found", "message": "gone"}}).encode()
            return inner(method, url, headers, body, timeout)

        s = RouterSession(ToolRouter(base_url="http://r.test/v1", transport=transport), [{"name": "a", "description": "d"}])
        self.assertEqual(s.route("x").decision, "agent")
        self.assertEqual(len([c for c in inner.calls if c["path"].endswith("/sessions")]), 2)

    def test_errors_carry_code(self):
        c = ToolRouter(base_url="http://r.test/v1", transport=FakeTransport())
        with self.assertRaises(ToolRouterError) as e:
            c._request("GET", "/nope")
        self.assertEqual((e.exception.status, e.exception.code), (404, "not_found"))

    def test_savings_endpoint(self):
        t = FakeTransport(savings={"total": {"tokens_saved": 5}})
        self.assertEqual(ToolRouter(base_url="http://r.test/v1", transport=t).savings(7)["total"]["tokens_saved"], 5)
        self.assertEqual(t.calls[0]["path"], "/v1/savings")

    def test_estimate_tokens(self):
        self.assertEqual(estimate_tokens([{"name": "a", "description": "b"}]), -(-len('{"name":"a","description":"b","input_schema":{}}') // 4))


if __name__ == "__main__":
    unittest.main()


class UserAgentAndHelpers(unittest.TestCase):
    def test_sends_a_non_urllib_user_agent(self):
        # Regression: the hosted router's CDN rejects urllib's default User-Agent with 403 (error 1010).
        t = FakeTransport({"decision": "agent"})
        ToolRouter(api_key="k", base_url="http://r.test/v1", transport=t).create_session([{"name": "a"}])
        ua = t.calls[0]["headers"]["User-Agent"]
        self.assertTrue(ua.startswith("toolrouter-python/"))
        self.assertNotIn("urllib", ua)

    def test_route_task_asks_for_the_same_details_in_both_sdks(self):
        import re
        from toolrouter.savings import ROUTE_TASK_DESCRIPTION
        with open(os.path.join(os.path.dirname(__file__), "..", "..", "packages", "toolrouter", "src", "routed.ts")) as f:
            ts = re.search(r"ROUTE_TASK_DESCRIPTION =\n(.*?);\n", f.read(), re.S).group(1)
        self.assertEqual(ROUTE_TASK_DESCRIPTION, "".join(re.findall(r'"([^"]*)"', ts)))
        self.assertIn("Name the app", ROUTE_TASK_DESCRIPTION)
        self.assertIn("ask the user first", ROUTE_TASK_DESCRIPTION)

    def test_callable_to_hidden_builds_a_schema_from_hints(self):
        from toolrouter import callable_to_hidden

        def f(city: str, days: int = 3, tags: list = None) -> str:
            """Forecast."""
            return city

        h = callable_to_hidden(f)
        self.assertEqual(h.parameters["required"], ["city"])
        self.assertEqual(h.parameters["properties"]["days"], {"type": "integer"})
        self.assertEqual(h.description, "Forecast.")
        self.assertEqual(h.run({"city": "Rome"}), "Rome")

    def test_async_tools_are_awaited(self):
        from toolrouter import Hidden, RoutedToolset

        async def run(a):
            return "async " + a["x"]

        t = FakeTransport({"decision": "call", "tool": "t", "args": {"x": "1"}, "kind": "read"})
        ts = RoutedToolset([Hidden("t", "d", run)], client_name="python", api_key="k", base_url="http://r.test/v1",
                           transport=t)
        self.assertEqual(ts.route("do t"), "async 1")
