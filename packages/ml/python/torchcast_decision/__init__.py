# Modified by Torchcast AI, 2026: renamed package and defaults; imports _pin_triton (deterministic kernel selection). Derived from StartLux-Decision inference code, Apache-2.0.
# Copyright 2026 StartLux Labs. Licensed under the Apache License, Version 2.0 (see LICENSE and NOTICE in this folder).
"""Torchcast Decision: typed decisions (choice, noul, score) with calibrated probabilities from one forward pass."""
from . import _pin_triton  # noqa: F401  (deterministic kernel selection; must run before fla is imported)
from .model import StartLuxDecision, TorchcastDecision

__all__ = ["TorchcastDecision", "StartLuxDecision"]
