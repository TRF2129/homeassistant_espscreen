"""Editor inventory views for shared virtual screens.

These records deliberately bypass physical ScreenView.fill(): no firmware delivery, ESPHome profile, hardware settings,
alerts, updates, pairing or Home Assistant device is implied by a browser dashboard.
"""
from copy import deepcopy

from core import FIRMWARE_VERSION, PREVIEW_CEILINGS, SHAPES, board_shape, inks_at_first, sizes_on
from page_layout import FORMAT, grid_of_record, legacy_projection
from routes.screen_view import document_view
import virtual_settings
from virtual_screens import virtual_grids


def virtual_view(manager, metadata):
    """One shared virtual screen as the editor knows it, with no physical-device claims."""
    identifier = metadata['id']
    record = manager.virtual_store.get(identifier)
    grid = manager.virtual_record_grid(identifier, record)
    board = SHAPES.get(metadata['board']) or {}
    shape = {**board_shape(board, metadata['orientation']), **deepcopy(metadata['shape'])}
    if board:
        shape['board'] = metadata['board']
        shape['catalog'] = deepcopy(board.get('catalog') or {})
        shape['inks'] = inks_at_first(board)
    if grid:
        shape.update(columns=grid.columns, rows=grid.rows)
    document = document_view(record)
    projection = legacy_projection(record, require_representable=False) if record and record.get('format') == FORMAT else {
        'title': metadata['name'], 'pages': 1, 'tiles': [], 'header': {'items': []}}
    pages, tiles, bar_items = PREVIEW_CEILINGS
    orientation = metadata['orientation']
    grids = virtual_grids(metadata)
    settings = virtual_settings.settings_view(manager, metadata, shape)
    screensaver = virtual_settings.screensaver_view(manager, metadata, shape)
    return {
        **deepcopy(metadata),
        'online': False,
        'virtual': True,
        'pictures': bool(board.get('camera')) if board else True,
        'firmware': FIRMWARE_VERSION,
        'firmware_known': FIRMWARE_VERSION,
        'tile_limit': tiles,
        'page_limit': pages,
        'bar_limit': bar_items,
        'full_page': True,
        'page_tiles_repeat': True,
        'entity_tiles_repeat': True,
        'no_title': True,
        'climate_range': True,
        'in_sync': True,
        'shape': shape,
        'layout': projection,
        'page_document': document,
        'source_grid': {'columns': grid.columns, 'rows': grid.rows} if grid else None,
        'page_capability': 'ready',
        'tile_sizes': sorted(sizes_on(grid)) if grid else ['single', 'wide', 'full'],
        'grids': grids,
        'settings': settings,
        'screensaver': screensaver,
        'hang': orientation if shape.get('width') != shape.get('height') else None,
        'metadata_revision': metadata['revision'],
    }


def editor_screens(manager, physical):
    """Physical screens followed by shared virtual screens, for editor inventory only."""
    return [*physical, *(virtual_view(manager, metadata) for metadata in manager.virtual_screens.list())]
