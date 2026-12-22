"""Hugging Face smolagents adapter: `create_tool_router(tools)` returns `route_task` (and `find_tools`) as
smolagents `Tool`s for a `ToolCallingAgent` or `CodeAgent`. Needs `pip install "tinyhumansai-toolrouter[smolagents]"`."""

from __future__ import annotations

from typing import Any, Dict, List, Optional, Tuple

from smolagents import Tool

from .savings import FIND_TOOLS_DESCRIPTION, ROUTE_TASK_DESCRIPTION, Hidden, RoutedToolset, to_hidden


def hide(tool: Any, kinds: Optional[Dict[str, str]] = None) -> Hidden:
    """A smolagents `Tool` (or a plain function / `Hidden`) as a hidden tool."""
    if not isinstance(tool, Tool):
        return to_hidden(tool, kinds)
    props: Dict[str, Any] = {}
    required: List[str] = []
    for name, spec in tool.inputs.items():
        typ = spec.get("type", "string")
        props[name] = {"type": typ if typ != "any" else "string", "description": spec.get("description", "")}
        if not spec.get("nullable"):
            required.append(name)
    h = Hidden(name=tool.name, description=tool.description,
               parameters={"type": "object", "properties": props, "required": required},
               run=lambda a, t=tool: t(**a))
    if h.name in (kinds or {}):
        h.kind = kinds[h.name]  # type: ignore[index]
    return h


def create_tool_router(tools: List[Any], kinds: Optional[Dict[str, str]] = None, find_tools: bool = True,
                       **opts: Any) -> Tuple[List[Tool], RoutedToolset]:
    ts = RoutedToolset([hide(t, kinds) for t in tools], client_name="smolagents", with_find=find_tools, **opts)

    class RouteTask(Tool):
        name = "route_task"
        description = ROUTE_TASK_DESCRIPTION
        inputs = {"task": {"type": "string", "description": "The task in plain words, with the app and every value it needs"},
                  "context": {"type": "string", "description": "Recent conversation that helps fill arguments",
                              "nullable": True}}
        output_type = "string"

        def forward(self, task: str, context: Optional[str] = None) -> str:
            return ts.route(task, context)

    class FindTools(Tool):
        name = "find_tools"
        description = FIND_TOOLS_DESCRIPTION
        inputs = {"query": {"type": "string", "description": "What you want to do"}}
        output_type = "string"

        def forward(self, query: str) -> str:
            return ts.find(query)

    return [RouteTask()] + ([FindTools()] if find_tools else []), ts


def router_tools(tools: List[Any], **opts: Any) -> List[Tool]:
    return create_tool_router(tools, **opts)[0]
