"""Deterministic response-deadline arithmetic. Not legal advice; extensions and pauses need human review."""

import calendar
from datetime import date


def add_one_month(start: date) -> date:
    """Same day next month, clamped to the month's last day (e.g. 31 Jan -> 28/29 Feb)."""
    year, month = (start.year + 1, 1) if start.month == 12 else (start.year, start.month + 1)
    return date(year, month, min(start.day, calendar.monthrange(year, month)[1]))
