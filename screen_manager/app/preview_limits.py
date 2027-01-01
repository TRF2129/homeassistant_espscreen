"""Shared bounds for a browser preview glass.

The editor, native renderer, tap/image handlers and fallback drawer must accept the same canvases. Keep policy here
rather than raising one endpoint while the others retain an older limit.
"""

MIN_SIDE = 160
MAX_SIDE = 3072
MAX_PIXELS = 6 * 1024 * 1024
MIN_GRID = 1
MAX_GRID = 8
MAX_CELLS = 64


def valid_side(value):
    return type(value) is int and MIN_SIDE <= value <= MAX_SIDE


def valid_canvas(width, height, columns=None, rows=None):
    """Whether a glass and optional grid fit the shared preview memory and protocol bounds."""
    if not valid_side(width) or not valid_side(height) or width * height > MAX_PIXELS:
        return False
    if columns is None and rows is None:
        return True
    return (type(columns) is int and type(rows) is int
            and MIN_GRID <= columns <= MAX_GRID and MIN_GRID <= rows <= MAX_GRID
            and columns * rows <= MAX_CELLS)
