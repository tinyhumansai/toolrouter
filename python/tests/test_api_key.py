import pytest

from toolrouter import ToolRouter


def _sent(client):
    seen = {}
    client._transport = lambda method, url, headers, data, timeout: seen.update(headers) or (200, {}, b"{}")
    client.savings()
    return seen.get("authorization")


@pytest.mark.parametrize("key", ["trk_test\n", " trk_test\r\n"])
def test_whitespace_around_the_key_is_dropped(monkeypatch, key):
    monkeypatch.delenv("TOOLROUTER_API_KEY", raising=False)
    assert _sent(ToolRouter(api_key=key)) == "Bearer trk_test"
    monkeypatch.setenv("TOOLROUTER_API_KEY", key)
    assert _sent(ToolRouter()) == "Bearer trk_test"


def test_a_blank_key_sends_no_header(monkeypatch):
    monkeypatch.setenv("TOOLROUTER_API_KEY", "trk_env")
    assert _sent(ToolRouter(api_key="")) is None
    assert _sent(ToolRouter(api_key="\n")) is None
