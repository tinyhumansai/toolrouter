import pytest

pytest.importorskip("crewai")
from crewai import Agent, Crew, Task  # noqa: E402
from crewai.llms.base_llm import BaseLLM  # noqa: E402
from crewai.tools import BaseTool  # noqa: E402
from pydantic import BaseModel  # noqa: E402

from fakes import FakeTransport  # noqa: E402
from toolrouter.crewai import create_tool_router  # noqa: E402
import world  # noqa: E402

PROMPTS = []


class ScriptedLLM(BaseLLM):
    """ReAct text replies: call route_task, then give a final answer using the observation."""

    def call(self, messages, tools=None, callbacks=None, available_functions=None, from_task=None, from_agent=None,
             response_model=None):
        PROMPTS.append(messages if isinstance(messages, str) else "\n".join(str(m.get("content")) for m in messages))
        if len(PROMPTS) > 1:
            return "Thought: I now know the final answer\nFinal Answer: It is 18C and sunny in Paris."
        return 'Thought: I should route the task\nAction: route_task\nAction Input: {"task": "weather in Paris?"}'

    def supports_function_calling(self) -> bool:
        return False


class In(BaseModel):
    city: str


class Weather(BaseTool):
    name: str = "get_weather"
    description: str = "Get the current weather for a city."
    args_schema: type = In

    def _run(self, city: str) -> str:
        return world.get_weather(city)


def test_tool_runs_crewai_tool():
    world.CALLS.clear()
    t = FakeTransport(world.WEATHER_DECISION)
    tool, ts = create_tool_router([Weather()], api_key="trk_x", base_url="http://r.test/v1", transport=t)
    assert tool.run(task="weather in Rome") == "It is 18C and sunny in Paris."
    assert ts.stats().routes == 1


def test_crew_routes_and_runs_real_tool():
    world.CALLS.clear()
    PROMPTS.clear()
    t = FakeTransport(world.WEATHER_DECISION)
    tool, ts = create_tool_router([Weather()], api_key="trk_x", base_url="http://r.test/v1", transport=t)
    agent = Agent(role="Assistant", goal="Answer questions", backstory="Helpful.", tools=[tool],
                  llm=ScriptedLLM(model="fake"), allow_delegation=False, verbose=False)
    task = Task(description="What is the weather in Paris?", expected_output="A sentence.", agent=agent)
    out = Crew(agents=[agent], tasks=[task], verbose=False).kickoff()
    assert "18C and sunny in Paris" in str(out)
    assert world.CALLS == ["get_weather"]
    assert "18C and sunny in Paris" in PROMPTS[1]  # the real tool's result flowed back into the agent
    assert "route_task" in PROMPTS[0] and "get_weather" not in PROMPTS[0]  # the model only sees the router tool
    sess = [c for c in t.calls if c["path"].endswith("/sessions")][0]
    assert sess["headers"]["X-ToolRouter-Client"].startswith("crewai/")
    assert {x["name"] for x in sess["body"]["tools"]} == {"get_weather"}
    assert ts.stats().routes == 1


def test_arguments_sent_in_crewais_own_description_shape():
    """CrewAI 0.x prints arguments as {"description", "type"}, and gpt-4o-mini sends the task back in that shape."""
    t = FakeTransport(world.WEATHER_DECISION)
    tool, _ = create_tool_router([Weather()], api_key="trk_x", base_url="http://r.test/v1", transport=t)
    got = tool.args_schema(task={"description": "weather in Paris?", "type": "str"}, context=None)
    assert got.task == "weather in Paris?" and got.context is None
    with pytest.raises(ValueError):
        tool.args_schema(task={"city": "Paris"})
