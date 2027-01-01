"""HTTP integration for shared virtual screens and physical-delivery isolation."""
from copy import deepcopy
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import AsyncMock

from aiohttp.test_utils import TestClient, TestServer

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'screen_manager' / 'app'))
import test_portal
from server import create_app


SHAPE = {'width': 1024, 'height': 768, 'columns': 4, 'rows': 6, 'dpi': 165, 'look': 'standard', 'board': 'virtual720'}


def metadata(identifier='virtual.ipad', name='iPad'):
    return {'id': identifier, 'name': name, 'shape': dict(SHAPE), 'board': 'virtual720', 'orientation': 'landscape'}


class VirtualScreenApiTests(test_portal.ManagerTests):
    async def asyncSetUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.path = Path(self.temp.name) / 'screens.json'
        self.manager = self.setup_manager(self.path)
        self.manager.ha.send = AsyncMock()
        self.client = TestClient(TestServer(create_app(self.manager, True)))
        await self.client.start_server()
        self.addAsyncCleanup(self.client.close)
        inventory = await (await self.client.get('/api/inventory')).json()
        self.headers = {'X-Screen-CSRF': inventory['csrf']}

    async def create(self, identifier='virtual.ipad', name='iPad'):
        response = await self.client.post('/api/virtual-screens', headers=self.headers, json={'metadata': metadata(identifier, name)})
        self.assertEqual(response.status, 201, await response.text())
        return await response.json()

    async def test_create_appears_in_inventory_and_persists_without_delivery(self):
        created = await self.create()
        self.assertTrue(created['virtual'])
        self.assertEqual(created['shape']['width'], 1024)
        self.assertEqual(created['page_document']['format'], 'pages-v2')
        self.assertTrue((self.path.parent / 'virtual-screens.json').exists())
        self.assertTrue((self.path.parent / 'virtual-layouts.json').exists())
        for suffix in ('', '?light=1'):
            response = await self.client.get('/api/inventory' + suffix)
            screens = (await response.json())['screens']
            self.assertIn('virtual.ipad', {screen['id'] for screen in screens})
        self.manager.ha.send.assert_not_called()
        restarted = self.setup_manager(self.path)
        self.assertIsNotNone(restarted.virtual_screens.get('virtual.ipad'))
        self.assertIsNotNone(restarted.virtual_store.get('virtual.ipad'))

    async def test_layout_and_workspace_revision_conflicts(self):
        created = await self.create()
        document = created['page_document']
        draft = deepcopy(document['layout'])
        draft['title'] = 'Edited on iPad'
        response = await self.client.put('/api/virtual-screens/virtual.ipad/layout', headers=self.headers,
                                         json={'format': 'pages-v2', 'revision': document['revision'], 'layout': draft})
        self.assertEqual(response.status, 200, await response.text())
        saved = (await response.json())['document']
        stale = await self.client.put('/api/virtual-screens/virtual.ipad/layout', headers=self.headers,
                                      json={'format': 'pages-v2', 'revision': document['revision'], 'layout': draft})
        self.assertEqual(stale.status, 409)
        workspace = {'revision': saved['workspace']['revision'], 'positions': {saved['layout']['homePageId']: {'x': 4, 'y': 5}}}
        response = await self.client.put('/api/virtual-screens/virtual.ipad/workspace', headers=self.headers,
                                         json={'revision': saved['revision'], 'workspace': workspace})
        self.assertEqual(response.status, 200, await response.text())
        stale = await self.client.put('/api/virtual-screens/virtual.ipad/workspace', headers=self.headers,
                                      json={'revision': saved['revision'], 'workspace': workspace})
        self.assertEqual(stale.status, 409)
        self.manager.ha.send.assert_not_called()

    async def test_rename_shape_and_delete_use_metadata_revision(self):
        created = await self.create()
        response = await self.client.patch('/api/virtual-screens/virtual.ipad', headers=self.headers,
                                           json={'name': 'Wall iPad', 'revision': created['metadata_revision']})
        self.assertEqual(response.status, 200, await response.text())
        renamed = await response.json()
        self.assertEqual(renamed['name'], 'Wall iPad')
        stale = await self.client.patch('/api/virtual-screens/virtual.ipad', headers=self.headers,
                                        json={'name': 'Stale', 'revision': created['metadata_revision']})
        self.assertEqual(stale.status, 409)
        self.manager.savers.set('virtual:virtual.ipad', {'show': True})
        response = await self.client.delete('/api/virtual-screens/virtual.ipad', headers=self.headers,
                                            json={'revision': renamed['metadata_revision']})
        self.assertEqual(response.status, 200, await response.text())
        self.assertIsNone(self.manager.virtual_screens.get('virtual.ipad'))
        self.assertIsNone(self.manager.virtual_store.get('virtual.ipad'))
        self.assertEqual(self.manager.savers.get('virtual:virtual.ipad')['show'], False)
        self.manager.ha.send.assert_not_called()

    async def test_migration_preserves_id_and_refuses_duplicate(self):
        local = await self.create('virtual.local', 'Local')
        document = local['page_document']
        response = await self.client.post('/api/virtual-screens/migrate', headers=self.headers,
                                          json={'metadata': metadata('virtual.local', 'Local'), 'document': document})
        self.assertEqual(response.status, 409)
        self.assertEqual(self.manager.virtual_store.get('virtual.local')['revision'], document['revision'])
        self.manager.ha.send.assert_not_called()

    async def test_successful_migration_assigns_fresh_document_revisions(self):
        source = await self.create('virtual.source', 'Source')
        document = deepcopy(source['page_document'])
        document['revision'] = 'browser-document-revision'
        document['workspace']['revision'] = 'browser-workspace-revision'
        response = await self.client.post('/api/virtual-screens/migrate', headers=self.headers, json={
            'metadata': metadata('virtual.migrated', 'Migrated'), 'document': document})
        self.assertEqual(response.status, 201, await response.text())
        migrated = await response.json()
        saved = migrated['page_document']
        self.assertNotEqual(saved['revision'], document['revision'])
        self.assertNotEqual(saved['workspace']['revision'], document['workspace']['revision'])
        draft = deepcopy(saved['layout'])
        draft['title'] = 'Saved after migration'
        response = await self.client.put('/api/virtual-screens/virtual.migrated/layout', headers=self.headers,
                                         json={'format': 'pages-v2', 'revision': saved['revision'], 'layout': draft})
        self.assertEqual(response.status, 200, await response.text())

    async def test_large_ipad_and_board_backed_grid_metadata(self):
        large = metadata('virtual.large', 'Large iPad')
        large['shape'].update(width=2752, height=2064, columns=8, rows=8)
        response = await self.client.post('/api/virtual-screens', headers=self.headers, json={'metadata': large})
        self.assertEqual(response.status, 201, await response.text())
        self.assertEqual((await response.json())['shape']['width'], 2752)

        board = metadata('virtual.board', 'Board preview')
        board.update(board='guition')
        board['shape'].update(width=480, height=480, columns=2, rows=3, dpi=170, board='guition')
        response = await self.client.post('/api/virtual-screens', headers=self.headers, json={'metadata': board})
        self.assertEqual(response.status, 201, await response.text())
        created = await response.json()
        self.assertEqual(created['shape']['catalog']['name'], 'Guition')
        self.assertEqual(created['grids']['landscape']['max'], [3, 5])
        self.assertNotIn('delivery', created)
        self.assertIn('settings', created)
        self.assertEqual(created['settings']['owner'], 'layout')
        document = created['page_document']
        response = await self.client.put('/api/virtual-screens/virtual.board/layout', headers=self.headers, json={
            'format': 'pages-v2', 'revision': document['revision'], 'layout': document['layout'],
            'adaptation': {'from': document['sourceGrid'], 'to': {'columns': 3, 'rows': 3}}})
        self.assertEqual(response.status, 200, await response.text())
        response = await self.client.put('/api/virtual-screens/virtual.board/layout', headers=self.headers, json={
            'format': 'pages-v2', 'revision': (await response.json())['document']['revision'],
            'layout': document['layout'],
            'adaptation': {'from': {'columns': 3, 'rows': 3}, 'to': {'columns': 8, 'rows': 8}}})
        self.assertEqual(response.status, 400)

    async def test_existing_page_tiles_can_be_saved_again(self):
        created = await self.create()
        document = created['page_document']
        draft = deepcopy(document['layout'])
        page = draft['pages'][0]
        tile_id = 'aaaaaaaaaaaaaaaa'
        page['tiles'] = [{'id': tile_id, 'content': {'kind': 'entity', 'entityId': 'light.a'},
                          'placement': {'row': 0, 'column': 0, 'columns': 1, 'rows': 1},
                          'appearance': {'label': ''}, 'interaction': {}}]
        response = await self.client.put('/api/virtual-screens/virtual.ipad/layout', headers=self.headers,
                                         json={'format': 'pages-v2', 'revision': document['revision'], 'layout': draft})
        self.assertEqual(response.status, 200, await response.text())
        saved = (await response.json())['document']
        draft['title'] = 'Second save'
        response = await self.client.put('/api/virtual-screens/virtual.ipad/layout', headers=self.headers,
                                         json={'format': 'pages-v2', 'revision': saved['revision'], 'layout': draft})
        self.assertEqual(response.status, 200, await response.text())
        # An entity already in the saved document remains editable if Home Assistant temporarily stops listing it.
        screens, entities = self.manager.inventory()
        self.manager.inventory = lambda: (screens, [e for e in entities if e['id'] != 'light.a'])
        saved = (await response.json())['document']
        response = await self.client.put('/api/virtual-screens/virtual.ipad/layout', headers=self.headers,
                                         json={'format': 'pages-v2', 'revision': saved['revision'], 'layout': draft})
        self.assertEqual(response.status, 200, await response.text())

    async def test_migration_preserves_an_adapted_source_grid(self):
        source = await self.create('virtual.source', 'Source')
        document = deepcopy(source['page_document'])
        document['sourceGrid'] = {'columns': 3, 'rows': 2}
        metadata_in = metadata('virtual.adapted', 'Adapted')
        response = await self.client.post('/api/virtual-screens/migrate', headers=self.headers,
                                         json={'metadata': metadata_in, 'document': document})
        self.assertEqual(response.status, 201, await response.text())
        self.assertEqual((await response.json())['page_document']['sourceGrid'], {'columns': 3, 'rows': 2})


    async def test_virtual_settings_and_screensaver_are_kept_without_physical_delivery(self):
        created = await self.create()
        self.assertEqual(created['settings']['owner'], 'layout')
        self.assertIn('brightness', created['settings']['keys'])
        self.assertIn('swipe_pages', created['settings']['keys'])
        self.assertTrue(created['settings']['values']['swipe_pages'], 'new virtual screens allow page swipes, as new physical screens do')
        self.assertNotIn('rotation', created['settings']['keys'])
        self.assertEqual(created['settings']['rotations'], [])
        response = await self.client.put('/api/virtual-screens/virtual.ipad/settings', headers=self.headers,
                                         json={'settings': {'brightness': 55, 'dark_mode': True, 'swipe_pages': False}})
        self.assertEqual(response.status, 200, await response.text())
        view = await response.json()
        self.assertEqual({key: view['values'][key] for key in ('brightness', 'dark_mode', 'swipe_pages')},
                         {'brightness': 55, 'dark_mode': True, 'swipe_pages': False})
        response = await self.client.put('/api/virtual-screens/virtual.ipad/screensaver', headers=self.headers,
                                         json={'screensaver': {'show': True, 'camera': 'camera.door', 'order': ['media', 'photos', 'camera', 'clock'],
                                                               'off': ['media']}})
        self.assertEqual(response.status, 200, await response.text())
        saver = await response.json()
        self.assertEqual(saver['screensaver']['camera'], 'camera.door')
        response = await self.client.get('/api/inventory')
        listed = next(screen for screen in (await response.json())['screens'] if screen['id'] == created['id'])
        self.assertEqual(listed['settings']['values']['brightness'], 55)
        self.assertEqual(listed['screensaver']['camera'], 'camera.door')
        self.assertNotIn('delivery', listed)
        self.manager.ha.send.assert_not_called()
        restarted = self.setup_manager(self.path)
        self.assertEqual(restarted.virtual_store.get('virtual.ipad')['settings']['brightness'], 55)
        self.assertEqual(restarted.savers.get('virtual:virtual.ipad')['camera'], 'camera.door')
        self.manager.ha.send.assert_not_called()

    async def test_virtual_settings_refuse_values_or_keys_a_screen_does_not_have(self):
        await self.create()
        response = await self.client.put('/api/virtual-screens/virtual.ipad/settings', headers=self.headers,
                                         json={'settings': {'brightness': 5, 'standby_brightness': 20}})
        self.assertEqual(response.status, 400)
        response = await self.client.put('/api/virtual-screens/virtual.ipad/settings', headers=self.headers,
                                         json={'settings': {'unknown': 1}})
        self.assertEqual(response.status, 400)
        response = await self.client.put('/api/virtual-screens/virtual.ipad/screensaver', headers=self.headers,
                                         json={'screensaver': {'show': 'not-a-switch'}})
        self.assertEqual(response.status, 400)
        self.manager.ha.send.assert_not_called()

    async def test_inventory_does_not_enrich_virtual_screen_as_physical(self):
        created = await self.create()
        original_fill = __import__('routes.screen_view', fromlist=['ScreenView']).ScreenView.fill
        def checked_fill(view, screen):
            self.assertFalse(screen.get('virtual'), 'virtual screen passed through physical enrichment')
            return original_fill(view, screen)
        with unittest.mock.patch('routes.inventory.ScreenView.fill', checked_fill):
            response = await self.client.get('/api/inventory')
        self.assertEqual(response.status, 200, await response.text())
        listed = next(screen for screen in (await response.json())['screens'] if screen['id'] == created['id'])
        self.assertEqual(listed['shape'], created['shape'])
        self.assertNotIn('delivery', listed)
        self.assertIn('settings', listed)
        self.assertEqual(listed['settings'], created['settings'])
        self.manager.ha.send.assert_not_called()

    async def test_physical_routes_do_not_accept_virtual_ids(self):
        await self.create()
        response = await self.client.put('/api/screens/virtual.ipad', headers=self.headers,
                                         json={'format': 'pages-v2', 'revision': None, 'layout': {'title': 'Bad', 'pages': []}})
        self.assertEqual(response.status, 400)
        response = await self.client.delete('/api/screens/virtual.ipad', headers=self.headers)
        self.assertEqual(response.status, 400)
        self.manager.ha.send.assert_not_called()


    async def test_virtual_screen_plugins_install_without_sidecar_or_build(self):
        import shutil
        from unittest.mock import patch
        created = await self.create()
        metadata_in = metadata('virtual.plugin', 'Plugin iPad')
        response = await self.client.post('/api/virtual-screens', headers=self.headers, json={'metadata': metadata_in})
        self.assertEqual(response.status, 201, await response.text())
        with tempfile.TemporaryDirectory() as tmp:
            folders = Path(tmp) / 'tessera-plugins'
            shutil.copytree(Path(__file__).resolve().parent / 'fixtures' / 'plugins' / 'clock_words', folders / 'clock_words')
            self.manager.plugins.config = Path(tmp) / 'esphome'
            self.manager.plugins.config.mkdir()
            self.manager.plugins.scan_folders()
            plan = await (await self.client.post('/api/screens/virtual.plugin/plugins/plan', headers=self.headers,
                json={'add': [{'id': 'clock_words', 'source': 'folder'}]})).json()
            self.assertIsNone(plan['error'], plan)
            self.assertEqual([step['id'] for step in plan['add']], ['clock_words'])
            with patch.object(self.manager.build_queue, 'add', side_effect=AssertionError('virtual screen queued a build')):
                response = await self.client.post('/api/screens/virtual.plugin/plugins', headers=self.headers,
                    json={'add': [{'id': 'clock_words', 'source': 'folder'}]})
            self.assertEqual(response.status, 200, await response.text())
            result = await response.json()
            self.assertTrue(result.get('virtual'))
            self.assertFalse(result.get('built'))
            record = self.manager.plugins.store.get('virtual.plugin', 'clock_words')
            self.assertIsNotNone(record)
            self.assertEqual(record['state'], 'active')
            self.assertEqual(self.manager.plugins.store.of('virtual.plugin')[0]['id'], 'clock_words')
            # No sidecar or build for the virtual screen.
            self.assertFalse((self.manager.plugins.config / 'virtual.plugin.plugins.yaml').exists())
            payload = await (await self.client.get('/api/plugins')).json()
            self.assertIn('virtual.plugin', payload['installed'])
            self.assertIn('virtual.plugin', payload['features'])
            self.assertEqual(payload['installed']['virtual.plugin'][0]['id'], 'clock_words')
            modules = await (await self.client.get('/api/plugins/modules?abi=' + 'f' * 16 + '&screen=virtual.plugin')).json()
            self.assertEqual(modules, [])
            # Deleting the virtual screen forgets its plugins too.
            current = self.manager.virtual_screens.get('virtual.plugin')
            response = await self.client.delete('/api/virtual-screens/virtual.plugin', headers=self.headers,
                json={'revision': current['revision']})
            self.assertEqual(response.status, 200, await response.text())
            self.assertEqual(self.manager.plugins.store.of('virtual.plugin'), [])

    async def test_virtual_plugin_tile_message_resolves_the_virtual_screen(self):
        import shutil
        created = await self.create()
        with tempfile.TemporaryDirectory() as tmp:
            folders = Path(tmp) / 'tessera-plugins'
            shutil.copytree(Path(__file__).resolve().parent / 'fixtures' / 'plugins' / 'clock_words', folders / 'clock_words')
            self.manager.plugins.config = Path(tmp) / 'esphome'
            self.manager.plugins.config.mkdir()
            result = await self.manager.plugins.apply(created['id'], {'add': [{'id': 'clock_words', 'source': 'folder'}]})
            self.assertTrue(result.get('virtual'))
            tile = {'entity': 'plugin:clock_words.words', 'name': '', 'slot': 0, 'options': {'plugin': {}}}
            message = await self.manager.plugins.tile_message(0, tile, inbox=created['id'])
            self.assertEqual(message['entity'], 'plugin:clock_words.words')
            self.assertEqual(message['state'], 'ok')
            self.manager.ha.send.assert_not_called()


    async def test_virtual_preview_compiles_plugin_tiles_with_the_virtual_screen_context(self):
        import json as jsonlib
        import shutil
        created = await self.create()
        with tempfile.TemporaryDirectory() as tmp:
            folders = Path(tmp) / 'tessera-plugins'
            shutil.copytree(Path(__file__).resolve().parent / 'fixtures' / 'plugins' / 'price_peek', folders / 'price_peek')
            self.manager.plugins.config = Path(tmp) / 'esphome'
            self.manager.plugins.config.mkdir()
            result = await self.manager.plugins.apply(created['id'], {'add': [{'id': 'price_peek', 'source': 'folder'}]})
            self.assertTrue(result.get('virtual'))
            tile = {'id': 'aaaaaaaaaaaaaaaa', 'content': {'kind': 'plugin', 'plugin': 'price_peek', 'tile': 'day',
                                                           'entityId': 'sensor.prices', 'options': {'today': 'born'}},
                    'placement': {'row': 0, 'column': 0, 'columns': 2, 'rows': 1},
                    'appearance': {'label': 'Prices'}, 'interaction': {}}
            document = created['page_document']
            draft = deepcopy(document['layout'])
            draft['pages'][0]['tiles'] = [tile]
            shape = {**created['shape'], 'columns': created['shape']['columns'], 'rows': created['shape']['rows']}
            body = {'shape': shape, 'screen': created['id'], 'layout': draft}
            response = await self.client.post('/api/firmware-preview', headers=self.headers, json=body)
            self.assertEqual(response.status, 200, await response.text())
            packets = await response.json()
            encoded = jsonlib.dumps(packets['configuration'])
            self.assertIn('plugin:price_peek.day', encoded)
            # The tile is compiled with the virtual screen's own plugin record: its manifest names the entity it belongs
            # to and its icon, not the plain placeholder of a plugin this screen lacks.
            self.assertIn('sensor.prices', encoded)
            self.assertIn('F0241', encoded)
            self.assertNotIn('Plugin missing', encoded)

    async def test_virtual_screen_saver_choice_and_plugin_fetch_steps(self):
        import screen_saver
        import shutil
        created = await self.create()
        with tempfile.TemporaryDirectory() as tmp:
            folders = Path(tmp) / 'tessera-plugins'
            shutil.copytree(Path(__file__).resolve().parent / 'fixtures' / 'plugins' / 'host_probe', folders / 'host_probe')
            manifest = folders / 'host_probe' / 'tessera-plugin.yaml'
            text = manifest.read_text().replace(
                '  ha_commands: ["call_service:calendar.get_events"]',
                '  ha_commands: ["call_service:calendar.get_events"]\n  network: [example.org]')
            text = text.replace('license: MIT', 'license: MIT\nprivacy: https://example.org/p\nattributes: [cloud]')
            text = text.replace('  - { id: alarm, name: alarm, step: own, memory: 300, domains: [binary_sensor], when: { state: ["on"] } }',
                                '  - { id: alarm, name: alarm, step: own, memory: 300, domains: [binary_sensor], data: detail }\n'
                                'fetch:\n  - id: detail\n    url: https://example.org/x\n    every: 1h\n    map: { fields: { state: "state" } }')
            manifest.write_text(text)
            self.manager.plugins.config = Path(tmp) / 'esphome'
            self.manager.plugins.config.mkdir()
            self.manager.plugins.scan_folders()
            result = await self.manager.plugins.apply(created['id'], {'add': [{'id': 'host_probe', 'source': 'folder'}]})
            self.assertTrue(result.get('virtual'))
            choice = {'show': True, 'order': ['plugin:host_probe.alarm', 'media', 'photos', 'camera', 'clock'],
                      'off': [], 'plugins': {'plugin:host_probe.alarm': {'options': {}, 'entity': 'binary_sensor.motion'}}}
            self.manager.savers.set('virtual:' + created['id'], choice)
            screen = self.manager.plugins.virtual_screen(created['id'])
            self.assertTrue(self.manager.saver_choice(screen)['show'])
            self.manager.ha.states['binary_sensor.motion'] = {'state': 'on', 'attributes': {'friendly_name': 'Motion'}}
            self.manager.plugins.saver_cache[(created['id'], 'plugin:host_probe.alarm')] = {'state': 'ok'}
            steps = self.manager.plugins.saver_steps()
            self.assertEqual([(i, k) for i, k, *_ in steps if i == created['id']], [(created['id'], 'plugin:host_probe.alarm')])
            kinds = self.manager.plugins.saver_kinds(created['id'])
            self.assertIn('plugin:host_probe.alarm', kinds)
            message = self.manager.saver_message(screen, screen_saver.validate(choice))
            self.assertEqual(message['k'], 'plugin')
            self.assertEqual(message['pf']['p'], 'plugin:host_probe.alarm')
            # The preview's saver question resolves the virtual screen's choice too.
            preview = await (await self.client.post('/api/firmware-preview/saver', headers=self.headers,
                json={'screen': created['id'], 'screensaver': screen_saver.validate(choice)})).json()
            self.assertEqual(preview['k'], 'plugin')


if __name__ == '__main__':
    unittest.main()
