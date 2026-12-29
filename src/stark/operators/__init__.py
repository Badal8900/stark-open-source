"""Operators — persistent, scheduled autonomous agents."""

from stark.operators.loader import load_operator
from stark.operators.manager import OperatorManager
from stark.operators.types import OperatorManifest

__all__ = ["OperatorManifest", "OperatorManager", "load_operator"]
