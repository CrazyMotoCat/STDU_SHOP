"""Frozen PDF-PASSIVE-1 limits and finite worker outcomes."""
from dataclasses import dataclass

MAX_INPUT = 20 * 1024 * 1024
MAX_STREAM = 32 * 1024 * 1024
MAX_DECODED = 128 * 1024 * 1024
MAX_OBJECTS = 20_000
MAX_PAGES = 250
MAX_DEPTH = 64
MAX_VISITS = 200_000
MAX_IMAGE_PIXELS = 25_000_000
MAX_RSS = 512 * 1024 * 1024
PARSER_SECONDS = 30
PARSER_CPU_SECONDS = 20
WORKER_SECONDS = 180
PARSER_VERSION = "10.19.0"
QPDF_VERSION = "12.4.4"
AV_VERSION = "1.4.7"


class NonEligible(Exception):
    """The only exception carrying a permitted externally reported reason."""

    def __init__(self, verdict: str, reason: str):
        super().__init__(reason)
        self.verdict = verdict
        self.reason = reason


def invalid():
    raise NonEligible("REJECTED", "STRUCTURE_INVALID")


def unsupported():
    raise NonEligible("REJECTED", "UNSUPPORTED_FEATURE")


def encrypted():
    raise NonEligible("REJECTED", "ENCRYPTED")


def resource_limit():
    raise NonEligible("ERROR", "PARSER_RESOURCE_LIMIT")


def dependency():
    raise NonEligible("ERROR", "PARSER_UNAVAILABLE")


@dataclass
class Budget:
    visits: int = 0
    decoded: int = 0

    def visit(self, n: int = 1):
        self.visits += n
        if self.visits > MAX_VISITS:
            resource_limit()

    def stream(self, length: int):
        if length < 0 or length > MAX_STREAM:
            resource_limit()
        self.decoded += length
        if self.decoded > MAX_DECODED:
            resource_limit()
