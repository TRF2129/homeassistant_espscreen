"""What only the editor uses: the firmware's pictures of its tiles, the photos and icons it may choose, and the layouts it
has not saved (docs/EMULATOR_ARCHITECTURE.md)."""
from collections import OrderedDict

import button_images
import face_drawer
import face_store
import faces_ahead
import node_runtime
import preview_images
import screen_icons
from choice import Choice
from editor_files import STATIC


class Previews:
    def boot_previews(self):
        self.icons = screen_icons.ScreenIcons(self, self.path.parent)
        # The buttons' own photos (docs/BUTTON.md, "A picture"), kept in the app's data for good.
        self.button_images = button_images.ButtonImages(self.path.parent)
        # What the editor's firmware drew in one browser, for the next one (face_store.py).
        self.faces = face_store.FaceStore(self.path.parent)
        # And the app drawing them itself, for a browser that cannot (face_drawer.py), with Node fetched when it is first needed.
        self.node = node_runtime.NodeRuntime(self.path.parent)
        self.drawer = face_drawer.FaceDrawer(self.node, STATIC)
        # What the editor shows, drawn while nobody is there (faces_ahead.py).
        self.ahead = faces_ahead.FacesAhead(self.path.parent, self.faces, self.node, STATIC,
                                            busy=lambda: bool(self.listeners) or self.build_queue.busy())
        # Settings -> Layoutbot: whether the editor shows its bot (docs/LAYOUTBOT.md, "Turning it off").
        self.layoutbot = Choice(self.path.parent / 'layoutbot.json')
        # The editor's firmware previews (preview_images): the tiles of each layout one compiled, by its revision (the
        # `rev` its questions carry), the last few kept, and the last one for a question without a known revision.
        self.preview_tiles, self.preview_layouts = [], OrderedDict()
        # The screen a preview's layout is of, by its revision: whose plugins it runs (plugin_home). Every entry also
        # names the editor screen that owns it, so a revision from another screen is never answered with this layout.
        self.preview_screens = {}
        self.preview_owners = {}
        self.preview_contexts = {}
        # And its record, whose top bars open their entities' cards (preview_questions.py).
        self.preview_records = {}

    def preview_owner(self, revision, owner, shape=None):
        """The cached preview revision only for the editor screen and glass that compiled it.

        A question with no revision at all (an older caller that names none) keeps its explicit legacy path. A named
        revision with no owner, an unknown or evicted revision, or another screen's owner is refused before a layout or
        action can be selected. The shape must still match the glass the layout was compiled for; fields the caller does
        not name (the app-side drawer's picture question names size, density and inks) are simply not compared.
        """
        if revision is None or revision == '':
            return ''
        if not isinstance(revision, str) or not preview_images.REVISION.fullmatch(revision):
            raise ValueError('A current preview revision is required.')
        if revision not in self.preview_layouts:
            raise ValueError('This preview changed; draw it again before asking.')
        expected = self.preview_owners.get(revision)
        if not isinstance(owner, str) or not owner or expected != owner:
            raise ValueError('This preview belongs to another screen; draw it again before asking.')
        if shape is not None:
            if not isinstance(shape, dict):
                raise ValueError('This preview changed shape; draw it again before asking.')
            wanted = self.preview_contexts.get(revision, {}).get('shape') or {}
            if (shape.get('width'), shape.get('height')) != (wanted.get('width'), wanted.get('height')):
                raise ValueError('This preview changed shape; draw it again before asking.')
            for key in ('columns', 'rows', 'dpi', 'look', 'board', 'inks'):
                if key in shape and key in wanted and shape.get(key) != wanted.get(key):
                    raise ValueError('This preview changed shape; draw it again before asking.')
        return revision

    def keep_preview(self, revision, tiles, screen, record, owner="", context=None):
        """The layout a preview runs, for the questions it asks next; the oldest makes way."""
        self.preview_layouts[revision] = tiles
        self.preview_layouts.move_to_end(revision)
        self.preview_screens[revision], self.preview_records[revision] = screen, record
        self.preview_owners[revision] = owner
        self.preview_contexts[revision] = context or {}
        while len(self.preview_layouts) > preview_images.LAYOUTS:
            gone, _ = self.preview_layouts.popitem(last=False)
            self.preview_screens.pop(gone, None)
            self.preview_records.pop(gone, None)
            self.preview_owners.pop(gone, None)
            self.preview_contexts.pop(gone, None)
            self.shelves.pop(preview_images.inbox_of(gone), None)
