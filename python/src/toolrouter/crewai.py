"""CrewAI adapter: `router_tool(tools)` returns one CrewAI tool, `route_task`, that stands in for `tools`.
Needs `pip install "tinyhumansai-toolrouter[crewai]"`."""

from __future__ import annotations

from typing import Any, Dict, List, Optional, Type

from crewai.tools import BaseTool
from pydantic import BaseModel, Field, field_validator

from .savings import ROUTE_TASK_DESCRIPTION, Hidden, RoutedToolset


class RouteTaskInput(BaseModel):
    task: str = Field(..., description="The task in plain words, with the app and every value it needs")
    context: Optional[str] = Field(None, description="Recent conversation that helps fill arguments")

    @field_validator("task", "context", mode="before")
    @classmethod
    def _unwrap(cls, v: Any) -> Any:
        """CrewAI shows arguments to the model as {"description": ..., "type": "str"}, and some models send that
        shape back with their value as the description."""
        return v["description"] if isinstance(v, dict) and set(v) == {"description", "type"} else v


def _schema(tool: Any) -> Dict[str, Any]:
    model = getattr(tool, "args_schema", None)
    if model is not None:
        try:
            return model.model_json_schema()
        except Exception:
            pass
    return {"type": "object", "properties": {}}


def hide(tool: Any, kinds: Optional[Dict[str, str]] = None) -> Hidden:
    return Hidden(name=tool.name, description=tool.description, parameters=_schema(tool),
                  kind=(kinds or {}).get(tool.name), run=lambda args, t=tool: t.run(**args))


def create_tool_router(tools: List[Any], kinds: Optional[Dict[str, str]] = None, **opts: Any) -> "tuple[BaseTool, RoutedToolset]":
    ts = RoutedToolset([hide(t, kinds) for t in tools], client_name="crewai", with_find=False, **opts)

    class RouteTask(BaseTool):
        name: str = "route_task"
        description: str = ROUTE_TASK_DESCRIPTION
        args_schema: Type[BaseModel] = RouteTaskInput

        def _run(self, task: str, context: Optional[str] = None) -> str:
            return ts.route(task, context)

    return RouteTask(), ts


def router_tool(tools: List[Any], **opts: Any) -> BaseTool:
    return create_tool_router(tools, **opts)[0]
