"""Shared virtual-screen metadata: durability, validation and revision checks."""
import json
from pathlib import Path
import tempfile
import unittest
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'screen_manager' / 'app'))

from virtual_screens import Conflict, VirtualScreens


SHAPE = {'width': 1024, 'height': 768, 'columns': 4, 'rows': 6, 'dpi': 165, 'look': 'standard', 'board': 'virtual720'}


def metadata(identifier='virtual.ipad', name='iPad'):
    return {'id': identifier, 'name': name, 'shape': dict(SHAPE), 'board': 'virtual720', 'orientation': 'landscape'}


class VirtualScreensTest(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.path = Path(self.temporary.name) / 'virtual-screens.json'

    def tearDown(self):
        self.temporary.cleanup()

    def test_create_list_get_and_durable_restart(self):
        registry = VirtualScreens(self.path)
        created = registry.create(metadata())
        self.assertTrue(created['revision'])
        self.assertEqual(registry.get('virtual.ipad')['name'], 'iPad')
        restarted = VirtualScreens(self.path)
        self.assertEqual(restarted.list(), [created])
        self.assertEqual(json.loads(self.path.read_text())['version'], 1)

    def test_server_generated_ids_are_not_required_for_migration(self):
        registry = VirtualScreens(self.path)
        created = registry.create(metadata('virtual.x', 'One character slug'))
        self.assertEqual(created['id'], 'virtual.x')

    def test_duplicate_id_and_invalid_records_are_refused(self):
        registry = VirtualScreens(self.path)
        registry.create(metadata())
        with self.assertRaises(Conflict):
            registry.create(metadata())
        for change in ({'id': 'text.physical'}, {'name': ''}, {'shape': {**SHAPE, 'width': 3072, 'height': 3072}},
                       {'shape': {**SHAPE, 'columns': 9}}, {'orientation': 'sideways'}, {'unknown': True}):
            with self.subTest(change=change), self.assertRaises(ValueError):
                registry.create({**metadata('virtual.other'), **change})

    def test_rename_and_shape_update_require_current_revision(self):
        registry = VirtualScreens(self.path)
        created = registry.create(metadata())
        with self.assertRaises(Conflict):
            registry.rename('virtual.ipad', 'Other', 'stale')
        renamed = registry.rename('virtual.ipad', 'Wall tablet', created['revision'])
        self.assertEqual(renamed['name'], 'Wall tablet')
        self.assertNotEqual(renamed['revision'], created['revision'])
        with self.assertRaises(Conflict):
            registry.update_shape('virtual.ipad', {'shape': {**SHAPE, 'width': 2732, 'height': 2048}}, created['revision'])
        updated = registry.update_shape('virtual.ipad', {'shape': {**SHAPE, 'width': 2732, 'height': 2048}}, renamed['revision'])
        self.assertEqual(updated['shape']['width'], 2732)

    def test_delete_requires_revision_and_removes_only_that_record(self):
        registry = VirtualScreens(self.path)
        first = registry.create(metadata('virtual.one', 'One'))
        second = registry.create(metadata('virtual.two', 'Two'))
        with self.assertRaises(Conflict):
            registry.delete(first['id'], 'stale')
        self.assertTrue(registry.delete(first['id'], first['revision']))
        self.assertEqual([record['id'] for record in registry.list()], [second['id']])
        self.assertFalse(registry.delete(first['id'], first['revision']))

    def test_independent_registries_do_not_lose_each_others_records(self):
        first = VirtualScreens(self.path)
        second = VirtualScreens(self.path)
        one = first.create(metadata('virtual.one', 'One'))
        two = second.create(metadata('virtual.two', 'Two'))
        self.assertEqual({record['id'] for record in first.list()}, {one['id'], two['id']})
        self.assertEqual({record['id'] for record in second.list()}, {one['id'], two['id']})


if __name__ == '__main__':
    unittest.main()
