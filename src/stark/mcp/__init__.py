"""MCP (Model Context Protocol) layer for Stark."""

from stark.mcp.client import MCPClient
from stark.mcp.protocol import MCPError, MCPNotification, MCPRequest, MCPResponse
from stark.mcp.server import MCPServer
from stark.mcp.transport import (
    InProcessTransport,
    MCPTransport,
    SSETransport,
    StdioTransport,
    StreamableHTTPTransport,
)

__all__ = [
    "MCPClient",
    "MCPError",
    "MCPNotification",
    "MCPRequest",
    "MCPResponse",
    "MCPServer",
    "MCPTransport",
    "InProcessTransport",
    "SSETransport",
    "StdioTransport",
    "StreamableHTTPTransport",
]
