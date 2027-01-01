"""Shared virtual screens: metadata, documents and workspaces for every connected editor."""
from copy import deepcopy

from aiohttp import web

import screen_saver
import virtual_settings
import core
from core import BUILTIN, plugin_tile, page_target
from i18n import t
from layout_store import Conflict
from page_layout import FORMAT, GridAdaptationRequired, LayoutError, bar_items, compile_tiles, grid_of_record, new_id, validate_document
from routes.editor import Controller
from virtual_screens import Conflict as MetadataConflict, takes_virtual_grid
from virtual_views import virtual_view


def _empty_document(name, grid):
    page_id = new_id()
    return {'title': name, 'homePageId': page_id, 'pages': [{
        'id': page_id, 'navigation': {'excludeFromPagination': False},
        'topbar': {'leading': [{'id': new_id(), 'kind': 'home'}], 'title': {'source': 'screen'},
                   'trailing': [{'id': new_id(), 'type': 'clock'}]},
        'tiles': [],
    }]}


def _grid(manager, identifier, record=None):
    grid = manager.virtual_record_grid(identifier, record)
    if grid is None:
        raise LayoutError(t('addon.errors.pages.source_grid'))
    return grid


def _check_entities(manager, identifier, document, previous, grid):
    """Entities the add-on knows stay; a retired one only in the exact tile or bar item it already had."""
    known = {entity['id'] for entity in manager.inventory()[1]} | set(BUILTIN)
    old_pages = previous.get('layout', {}).get('pages', []) if previous else []
    new_pages = document['layout']['pages']
    bar_known = known | set(manager.ha.states)

    def tiles_of(pages):
        out = {}
        for page in pages:
            for tile in page.get('tiles', ()):
                content = tile.get('content') or {}
                if content.get('kind') == 'plugin':
                    continue
                place = tile.get('placement') or {}
                out.setdefault(content.get('entityId'), []).append(
                    (page.get('id'), place.get('row'), place.get('column'), place.get('columns'), place.get('rows')))
        return out

    def bars_of(pages):
        out = {}
        for page in pages:
            for item in bar_items(page):
                if item.get('type') == 'entity':
                    out.setdefault(item.get('entity'), []).append((page.get('id'), item.get('id')))
        return out

    old_tiles, new_tiles = tiles_of(old_pages), tiles_of(new_pages)
    for page in new_pages:
        for tile in page.get('tiles', ()):
            content = tile.get('content') or {}
            entity = content.get('entityId')
            if content.get('kind') == 'plugin' or not entity or entity in known or page_target(entity) or plugin_tile(entity):
                continue
            place = tile.get('placement') or {}
            where = (page.get('id'), place.get('row'), place.get('column'), place.get('columns'), place.get('rows'))
            if where not in old_tiles.get(entity, ()):
                raise LayoutError(t('addon.errors.layout.entity_gone'))
    if any(len(new_tiles.get(entity, ())) > len(old_tiles.get(entity, ())) for entity in new_tiles if entity and entity not in known):
        raise LayoutError(t('addon.errors.layout.entity_gone'))
    old_bars, new_bars = bars_of(old_pages), bars_of(new_pages)
    for entity, items in new_bars.items():
        if entity in bar_known:
            continue
        if any(where not in old_bars.get(entity, ()) for where in items) or len(items) > len(old_bars.get(entity, ())):
            raise LayoutError(t('addon.errors.top_bar.entity_gone'))


def _save_document(manager, identifier, data, source_grid=None):
    if not isinstance(data, dict) or set(data) - {'format', 'layout', 'revision', 'workspace', 'adaptation'} or data.get('format') != FORMAT:
        raise LayoutError(t('addon.errors.editor_reload'))
    metadata = manager.virtual_screens.get(identifier)
    if not metadata:
        raise LayoutError(t('addon.errors.not_paired'))
    previous = manager.virtual_store.get(identifier)
    grid = _grid(manager, identifier, previous)
    if source_grid is not None:
        if (not isinstance(source_grid, dict) or set(source_grid) != {'columns', 'rows'}
                or not takes_virtual_grid(metadata, source_grid.get('columns'), source_grid.get('rows'))):
            raise GridAdaptationRequired(t('addon.errors.pages.adaptation'))
        grid = type(grid)(source_grid['columns'], source_grid['rows'], grid.page_cap, grid.tile_cap, grid.bar_cap)
    adaptation = data.get('adaptation')
    if adaptation is not None:
        expected_from = previous.get('sourceGrid') if previous else {'columns': grid.columns, 'rows': grid.rows}
        target = adaptation.get('to') if isinstance(adaptation, dict) else None
        if (not isinstance(adaptation, dict) or adaptation.get('from') != expected_from
                or not isinstance(target, dict) or set(target) != {'columns', 'rows'}
                or type(target.get('columns')) is not int or type(target.get('rows')) is not int
                or not 1 <= target['columns'] <= 8 or not 1 <= target['rows'] <= 8
                or target['columns'] * target['rows'] > 64
                or not takes_virtual_grid(metadata, target['columns'], target['rows'])):
            raise GridAdaptationRequired(t('addon.errors.pages.adaptation'))
        grid = type(grid)(target['columns'], target['rows'], grid.page_cap, grid.tile_cap, grid.bar_cap)
    candidate = {'format': FORMAT, 'sourceGrid': {'columns': grid.columns, 'rows': grid.rows}, 'layout': data.get('layout')}
    document = validate_document(candidate['layout'], grid)
    candidate['layout'] = document
    _check_entities(manager, identifier, candidate, previous, grid)
    record = manager.virtual_store.save(identifier, document, data.get('revision'), data.get('workspace'),
                                        adapt_grid=adaptation is not None, grid=grid)
    manager.notify()
    return record


class VirtualScreens(Controller):
    def routes(self):
        return [
            web.get('/api/virtual-screens', self.list),
            web.post('/api/virtual-screens', self.create),
            web.get('/api/virtual-screens/{id}', self.get),
            web.patch('/api/virtual-screens/{id}', self.update),
            web.delete('/api/virtual-screens/{id}', self.delete),
            web.put('/api/virtual-screens/{id}/layout', self.layout),
            web.put('/api/virtual-screens/{id}/workspace', self.workspace),
            web.put('/api/virtual-screens/{id}/settings', self.change_settings),
            web.put('/api/virtual-screens/{id}/screensaver', self.change_screensaver),
            web.post('/api/virtual-screens/migrate', self.migrate),
        ]

    async def list(self, request):
        return web.json_response({'screens': [virtual_view(self.manager, metadata) for metadata in self.manager.virtual_screens.list()]})

    async def create(self, request):
        data = await request.json()
        if not isinstance(data, dict):
            raise LayoutError(t('addon.errors.invalid_input'))
        metadata = self.manager.virtual_screens.create(data.get('metadata', data))
        identifier = metadata['id']
        grid = _grid(self.manager, identifier)
        document = data.get('document')
        if document is None:
            document = {'format': FORMAT, 'revision': None,
                        'layout': _empty_document(metadata['name'], grid),
                        'workspace': {'revision': '', 'positions': {}}}
        try:
            record = _save_document(self.manager, identifier, document)
        except Exception:
            # Do not leave metadata without its initial document when creation can be rolled back cleanly. A concurrent
            # change to the record owns it now, so the rollback never hides the original failure.
            try:
                self.manager.virtual_screens.delete(identifier, metadata['revision'])
            except LayoutError:
                pass
            raise
        self.manager.notify()
        return web.json_response(virtual_view(self.manager, self.manager.virtual_screens.get(identifier)), status=201)

    async def get(self, request):
        metadata = self.manager.virtual_screens.get(request.match_info['id'])
        if not metadata:
            raise web.HTTPNotFound()
        return web.json_response(virtual_view(self.manager, metadata))

    async def update(self, request):
        data = await request.json()
        if not isinstance(data, dict):
            raise LayoutError(t('addon.errors.invalid_input'))
        identifier = request.match_info['id']
        revision = data.get('revision')
        if 'name' in data:
            metadata = self.manager.virtual_screens.rename(identifier, data['name'], revision)
        else:
            patch = data.get('metadata', data)
            if not isinstance(patch, dict):
                raise LayoutError(t('addon.errors.invalid_input'))
            current = self.manager.virtual_screens.get(identifier)
            if current is None:
                raise LayoutError(t('addon.errors.not_paired'))
            candidate = {**current, **patch, 'id': current['id']}
            from virtual_screens import _metadata
            candidate = _metadata(candidate)
            record = self.manager.virtual_store.get(identifier)
            if record and record.get('format') == FORMAT:
                source = record.get('sourceGrid') or {}
                if not takes_virtual_grid(candidate, source.get('columns'), source.get('rows')):
                    raise LayoutError(t('addon.errors.pages.adaptation'))
            metadata = self.manager.virtual_screens.update_shape(identifier, patch, revision)
        self.manager.notify()
        return web.json_response(virtual_view(self.manager, metadata))

    async def delete(self, request):
        identifier = request.match_info['id']
        data = await request.json()
        if not isinstance(data, dict):
            raise LayoutError(t('addon.errors.invalid_input'))
        metadata = self.manager.virtual_screens.get(identifier)
        if not metadata:
            raise web.HTTPNotFound()
        self.manager.virtual_screens.delete(identifier, data.get('revision'))
        self.manager.virtual_store.forget(identifier)
        self.manager.savers.forget(virtual_settings.saver_key(identifier))
        if core.plugins_enabled():
            self.manager.plugins.forget_screen(identifier)
        self.manager.notify()
        return web.json_response({'removed': True, 'id': identifier})

    async def layout(self, request):
        identifier = request.match_info['id']
        record = _save_document(self.manager, identifier, await request.json())
        return web.json_response({'saved': True, 'document': record})

    async def workspace(self, request):
        identifier = request.match_info['id']
        data = await request.json()
        if not isinstance(data, dict) or set(data) != {'revision', 'workspace'}:
            raise LayoutError(t('addon.errors.pages.workspace_refs'))
        if not self.manager.virtual_screens.get(identifier):
            raise LayoutError(t('addon.errors.not_paired'))
        record = self.manager.virtual_store.save_workspace(identifier, data['revision'], data['workspace'])
        self.manager.notify()
        return web.json_response(record)

    async def change_settings(self, request):
        """Virtual-screen settings keep the same validation and capabilities as a screen's settings page."""
        identifier = request.match_info['id']
        metadata = self.manager.virtual_screens.get(identifier)
        if not metadata:
            raise web.HTTPNotFound()
        data = await request.json()
        if not isinstance(data, dict):
            raise ValueError(t('addon.errors.invalid_input'))
        view = virtual_settings.change_settings(self.manager, metadata, self._shape(metadata), data.get('settings'))
        return web.json_response(view)

    async def change_screensaver(self, request):
        """A virtual screen's screensaver is kept with its shared record, not with a physical device."""
        identifier = request.match_info['id']
        metadata = self.manager.virtual_screens.get(identifier)
        if not metadata:
            raise web.HTTPNotFound()
        data = await request.json()
        if not isinstance(data, dict):
            raise ValueError(t('addon.errors.invalid_input'))
        choice = virtual_settings.change_screensaver(self.manager, metadata, screen_saver.validate(data.get('screensaver')))
        return web.json_response({'screensaver': choice})

    def _shape(self, metadata):
        from virtual_views import virtual_view
        return virtual_view(self.manager, metadata)['shape']

    async def migrate(self, request):
        """Import one browser-local record without overwriting an existing shared id."""
        data = await request.json()
        metadata = data.get('metadata') if isinstance(data, dict) else None
        if not isinstance(metadata, dict):
            raise LayoutError(t('addon.errors.invalid_input'))
        identifier = metadata.get('id')
        try:
            existing = self.manager.virtual_screens.get(identifier)
        except ValueError:
            existing = None
        if existing:
            raise MetadataConflict('Virtual screen already exists.')
        created = self.manager.virtual_screens.create(metadata)
        try:
            stored = deepcopy(data['document'])
            if not isinstance(stored, dict) or stored.get('format') != FORMAT:
                raise LayoutError(t('addon.errors.editor_reload'))
            # The browser sends its whole PageDocument. A regular save has no sourceGrid of its own: this migration
            # checks the local grid against the registry shape before translating it into that narrower request.
            document = {'format': FORMAT, 'revision': None, 'layout': stored.get('layout')}
            if isinstance(stored.get('workspace'), dict):
                document['workspace'] = {**stored['workspace'], 'revision': ''}
            record = _save_document(self.manager, identifier, document, stored.get('sourceGrid'))
        except Exception:
            try:
                self.manager.virtual_screens.delete(identifier, created['revision'])
            except LayoutError:
                pass
            raise
        self.manager.notify()
        return web.json_response(virtual_view(self.manager, self.manager.virtual_screens.get(identifier)), status=201)
