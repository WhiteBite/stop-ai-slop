# Official Python MCP SDK interop probe; manual run, needs `pip install mcp`.
import asyncio
import os
import sys

from mcp import ClientSession, StdioServerParameters
from mcp.client.stdio import stdio_client

REPO = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
SCAN = os.path.join(REPO, "skill", "scripts", "scan.mjs")


async def main():
    params = StdioServerParameters(
        command="node",
        args=[SCAN, "--mcp"],
        cwd=REPO,
        env={**os.environ, "PYTHONIOENCODING": "utf-8"},
    )
    async with stdio_client(params) as (read, write):
        async with ClientSession(read, write) as session:
            init = await session.initialize()
            print(f"server: {init.server_info.name} {init.server_info.version}")
            print(f"protocol: {init.protocol_version}")
            tools = await session.list_tools()
            names = sorted(t.name for t in tools.tools)
            assert names == ["slop_baseline", "slop_explain", "slop_harness", "slop_scan"], names
            print("tools:", names)

            res = await session.call_tool("slop_scan", {"path": "tests/mcp"})
            assert res.is_error is False, res.content[0].text[:200]
            print("slop_scan tests/mcp: ok")

            res = await session.call_tool("slop_scan", {"path": "definitely-missing-path-xyz"})
            assert res.is_error is True
            assert "path does not exist" in res.content[0].text
            print("missing path error: ok")

            res = await session.call_tool("slop_scan", {"path": "tests/mcp", "format": "json"})
            assert res.is_error is True and "unknown tool argument" in res.content[0].text
            print("schema rejection: ok")

            res = await session.call_tool("no_such_tool", {})
            assert res.is_error is True
            print("unknown tool error: ok")

            res = await session.call_tool("slop_explain", {"ruleId": "multi-line-comment"})
            assert res.is_error is False
            print("slop_explain: ok")

    print("python MCP interop: all checks passed")


if __name__ == "__main__":
    try:
        asyncio.run(main())
    except Exception as error:
        print(f"FAILED: {error}", file=sys.stderr)
        sys.exit(1)
