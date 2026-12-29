"""Structural protocols for substituting fakes in place of StarkSystem."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, List, Optional, Protocol

if TYPE_CHECKING:
    from stark.core.config import StarkConfig
    from stark.core.events import EventBus
    from stark.engine._stubs import InferenceEngine
    from stark.security.capabilities import CapabilityPolicy
    from stark.sessions.session import SessionStore
    from stark.tools._stubs import BaseTool
    from stark.tools.storage._stubs import MemoryBackend
    from stark.traces.collector import TraceCollector
    from stark.traces.store import TraceStore


class OrchestratorDeps(Protocol):
    """Minimum surface of StarkSystem that QueryOrchestrator depends on.

    Tests can satisfy this with a lightweight class — no need to construct
    the full StarkSystem dataclass or materialize every subsystem.
    """

    config: StarkConfig
    bus: EventBus
    engine: InferenceEngine
    engine_key: str
    model: str
    agent_name: str
    tools: List[BaseTool]
    memory_backend: Optional[MemoryBackend]
    capability_policy: Optional[CapabilityPolicy]
    rate_limiter: Optional[Any]
    session_store: Optional[SessionStore]
    trace_store: Optional[TraceStore]
    trace_collector: Optional[TraceCollector]  # written by _run_agent

    # Optional attribute (getattr with default) — declared for type clarity.
    _skill_few_shot_examples: Any
