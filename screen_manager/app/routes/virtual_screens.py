"""Shared virtual screens: metadata, documents and workspaces for every connected editor."""
from copy import deepcopy

from aiohttp import web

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
    known = {entity['id'] for entity in manager.inventory()[1]} | set(BUILTIN)
    flat = compile_tiles(document['layout'], grid)
    old = previous.get('layout', {}).get('pages', []) if previous else []
    previous_grid = grid_of_record(previous) if previous else grid
    existing = {tile['entity'] for tile in compile_tiles(previous['layout'], previous_grid)} if previous else set()
    if any(tile['entity'] not in known and tile['entity'] not in existing and not page_target(tile['entity'])
           and not plugin_tile(tile['entity']) for tile in flat):
        raise LayoutError(t('addon.errors.layout.entity_gone'))
    old_bar = {item['entity'] for page in old for item in bar_items(page) if item['type'] == 'entity'}
    new_bar = {item['entity'] for page in document['layout']['pages'] for item in bar_items(page) if item['type'] == 'entity'}
    if new_bar - known - set(manager.ha.states) - old_bar:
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
            web.post('/api/virtual-screens/migrate', self.migrate),
        ]

    async def list(self, request):
        return web.json_response({'screens': [virtual_view(self.manager, metadata) for metadata in self.manager.virtual_screens.list()]})

    async def create(self, request):
        data = await request.json()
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
            # Do not leave metadata without its initial document when creation can be rolled back cleanly.
            self.manager.virtual_screens.delete(identifier, metadata['revision'])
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
        identifier = request.match_info['id']
        revision = data.get('revision')
        if 'name' in data:
            metadata = self.manager.virtual_screens.rename(identifier, data['name'], revision)
        else:
            metadata = self.manager.virtual_screens.update_shape(identifier, data.get('metadata', data), revision)
        self.manager.notify()
        return web.json_response(virtual_view(self.manager, metadata))

    async def delete(self, request):
        identifier = request.match_info['id']
        data = await request.json()
        metadata = self.manager.virtual_screens.get(identifier)
        if not metadata:
            raise web.HTTPNotFound()
        self.manager.virtual_screens.delete(identifier, data.get('revision'))
        self.manager.virtual_store.forget(identifier)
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

    async def migrate(self, request):
        """Import one browser-local record without overwriting an existing shared id."""
        data = await request.json()
        metadata = data.get('metadata')
        if not isinstance(metadata, dict):
            raise LayoutError(t('addon.errors.invalid_input'))
        identifier = metadata.get('id')
        if self.manager.virtual_screens.get(identifier):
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
            self.manager.virtual_screens.delete(identifier, created['revision'])
            raise
        self.manager.notify()
        return web.json_response(virtual_view(self.manager, self.manager.virtual_screens.get(identifier)), status=201)
