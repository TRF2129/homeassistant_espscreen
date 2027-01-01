"""Durable metadata for shared browser dashboards.

Physical screens stay in Home Assistant's registry. These records exist only so every editor connected to this add-on
sees the same virtual screens. Layout documents live in a separate LayoutStore; this file holds identity and glass
metadata, never firmware profiles or delivery state.
"""
from contextlib import contextmanager
from copy import deepcopy
import fcntl
import json
import os
from pathlib import Path
import re
import threading

import atomic
from page_layout import new_id
from layout_store import Conflict
from preview_limits import valid_canvas
from core import SHAPES, board_shape

VERSION = 1
ID = re.compile(r'virtual\.[a-z0-9](?:[a-z0-9-]{0,78}[a-z0-9])?')
FIELDS = {'id', 'name', 'shape', 'board', 'orientation', 'revision'}
SHAPE_FIELDS = {'width', 'height', 'columns', 'rows', 'dpi', 'look', 'board'}
ORIENTATIONS = {'landscape', 'portrait'}


def virtual_grids(metadata):
    """Grid choices from the board catalogue, never from a browser-supplied catalogue."""
    board = SHAPES.get(metadata.get('board')) or {}
    ways = {}
    for orientation in ORIENTATIONS:
        side = (board.get('orientations') or {}).get(orientation) or {}
        if side.get('min') and side.get('max'):
            ways[orientation] = {'columns': side['columns'], 'rows': side['rows'],
                                 'min': side['min'], 'max': side['max']}
    if len(ways) != 2:
        return None
    return {'upright': metadata['orientation'] == 'portrait',
            'landscape': ways['landscape'], 'portrait': ways['portrait']}


def takes_virtual_grid(metadata, columns, rows):
    """Whether the current way of a board-backed virtual glass takes this grid."""
    if (type(columns) is not int or type(rows) is not int
            or not 1 <= columns <= 8 or not 1 <= rows <= 8 or columns * rows > 64):
        return False
    grids = virtual_grids(metadata)
    if not grids:
        return True
    way = grids['portrait' if grids['upright'] else 'landscape']
    return (way['min'][0] <= columns <= way['max'][0]
            and way['min'][1] <= rows <= way['max'][1])


def _identifier(value):
    if not isinstance(value, str) or not ID.fullmatch(value):
        raise ValueError('Invalid virtual screen id.')
    return value


def _shape(value):
    if not isinstance(value, dict) or set(value) - SHAPE_FIELDS:
        raise ValueError('Invalid virtual screen shape.')
    width, height = value.get('width'), value.get('height')
    columns, rows = value.get('columns'), value.get('rows')
    if not valid_canvas(width, height, columns, rows):
        raise ValueError('Invalid virtual screen shape.')
    dpi = value.get('dpi')
    if type(dpi) not in (int, float) or not 60 <= dpi <= 400:
        raise ValueError('Invalid virtual screen density.')
    if value.get('look', 'standard') not in ('standard', 'compact'):
        raise ValueError('Invalid virtual screen look.')
    if 'board' in value and (not isinstance(value['board'], str) or not re.fullmatch(r'[a-z0-9-]{1,40}', value['board'])):
        raise ValueError('Invalid virtual screen board.')
    return deepcopy(value)


def _metadata(value, *, creating=False):
    if not isinstance(value, dict) or set(value) - FIELDS:
        raise ValueError('Invalid virtual screen metadata.')
    identifier = _identifier(value.get('id'))
    name = value.get('name')
    if not isinstance(name, str) or not name.strip() or len(name.strip()) > 60:
        raise ValueError('Invalid virtual screen name.')
    orientation = value.get('orientation')
    if orientation not in ORIENTATIONS:
        raise ValueError('Invalid virtual screen orientation.')
    board = value.get('board', 'virtual720')
    if not isinstance(board, str) or not re.fullmatch(r'[a-z0-9-]{1,40}', board):
        raise ValueError('Invalid virtual screen board.')
    shape = _shape(value.get('shape'))
    if 'board' in shape and shape['board'] != board:
        raise ValueError('Invalid virtual screen board.')
    if board in SHAPES:
        side = board_shape(SHAPES[board], orientation)
        if not side.get('width'):
            raise ValueError('Invalid virtual screen shape.')
        if shape['width'] != side['width'] or shape['height'] != side['height']:
            raise ValueError('Invalid virtual screen shape.')
        if not takes_virtual_grid({'board': board, 'orientation': orientation, 'shape': shape}, shape['columns'], shape['rows']):
            raise ValueError('Invalid virtual screen shape.')
    return {'id': identifier, 'name': name.strip(), 'shape': shape,
            'board': board, 'orientation': orientation,
            'revision': new_id() if creating else value.get('revision')}


class VirtualScreens:
    def __init__(self, path):
        self.path = Path(path)
        self._mutex = threading.RLock()
        self._records = {}
        self._stamp = None
        with self._locked():
            self._reload()

    def _file_stamp(self):
        try:
            stat = self.path.stat()
            return stat.st_ino, stat.st_mtime_ns, stat.st_ctime_ns, stat.st_size
        except OSError:
            return None

    @contextmanager
    def _locked(self):
        with self._mutex:
            self.path.parent.mkdir(parents=True, exist_ok=True)
            descriptor = os.open(self.path.with_suffix(self.path.suffix + '.lock'), os.O_CREAT | os.O_RDWR | os.O_APPEND, 0o600)
            with os.fdopen(descriptor, 'a', encoding='utf8') as lock:
                fcntl.flock(lock, fcntl.LOCK_EX)
                try:
                    yield
                finally:
                    fcntl.flock(lock, fcntl.LOCK_UN)

    def _reload(self):
        stamp = self._file_stamp()
        if stamp == self._stamp:
            return
        data = atomic.read_json(self.path, VERSION)
        records = (data or {}).get('screens', {})
        if not isinstance(records, dict):
            raise ValueError('Invalid virtual screen registry.')
        self._records = {key: _metadata(value) for key, value in records.items()}
        if any(key != value['id'] for key, value in self._records.items()):
            raise ValueError('Invalid virtual screen registry id.')
        self._stamp = stamp

    def _replace(self, records):
        atomic.write_json(self.path, {'version': VERSION, 'screens': records}, separators=(',', ':'))
        self._records = deepcopy(records)
        self._stamp = self._file_stamp()

    def list(self):
        with self._locked():
            self._reload()
            return deepcopy(list(self._records.values()))

    def get(self, identifier):
        with self._locked():
            self._reload()
            return deepcopy(self._records.get(_identifier(identifier)))

    def create(self, value):
        with self._locked():
            self._reload()
            record = _metadata(value, creating=True)
            if record['id'] in self._records:
                raise Conflict('Virtual screen already exists.')
            self._replace({**self._records, record['id']: record})
            return deepcopy(record)

    def rename(self, identifier, name, expected_revision):
        with self._locked():
            self._reload()
            current = self._records.get(_identifier(identifier))
            if not current or current['revision'] != expected_revision:
                raise Conflict('Virtual screen changed elsewhere.')
            if not isinstance(name, str) or not name.strip() or len(name.strip()) > 60:
                raise ValueError('Invalid virtual screen name.')
            updated = {**current, 'name': name.strip(), 'revision': new_id()}
            self._replace({**self._records, current['id']: updated})
            return deepcopy(updated)

    def update_shape(self, identifier, value, expected_revision):
        with self._locked():
            self._reload()
            current = self._records.get(_identifier(identifier))
            if not current or current['revision'] != expected_revision:
                raise Conflict('Virtual screen changed elsewhere.')
            candidate = {**current, **value, 'id': current['id'], 'revision': new_id()}
            updated = _metadata(candidate)
            self._replace({**self._records, current['id']: updated})
            return deepcopy(updated)

    def delete(self, identifier, expected_revision):
        with self._locked():
            self._reload()
            current = self._records.get(_identifier(identifier))
            if not current:
                return False
            if current['revision'] != expected_revision:
                raise Conflict('Virtual screen changed elsewhere.')
            self._replace({key: value for key, value in self._records.items() if key != current['id']})
            return True
