"""Settings and screensaver choices for shared virtual screens.

Virtual screens have no Home Assistant device or firmware delivery. Their values live with their virtual page record,
using the same rules and screen capabilities as physical screens. The browser preview's settings page applies them
locally and reports changes through the virtual-screen routes.
"""
from copy import deepcopy

from core import (PAPER_KEYS, PreviewFeatures, SETTING_RULES, STANDBY_KEYS, can_standby, dimmable, is_paper, validate_settings)
from i18n import t

SAVER_PREFIX = 'virtual:'


def saver_key(identifier):
    return f'{SAVER_PREFIX}{identifier}'


def _capabilities(metadata, shape):
    return {'board': metadata['board'], 'shape': shape}


def _stored(record):
    try:
        saved = (record or {}).get('settings')
        return validate_settings(saved if saved is not None else {'swipe_pages': True})
    except ValueError:
        return validate_settings({'swipe_pages': True})


def settings_view(manager, metadata, shape):
    """The settings page of a virtual screen, with all values the virtual firmware can apply."""
    screen = _capabilities(metadata, shape)
    dims, dark, inked = dimmable(screen), can_standby(screen), is_paper(screen)
    switches = [] if dims else ['standby_brightness', 'night_brightness']
    keys = [key for key in SETTING_RULES if key not in ('show_clock', 'clock_24h', 'rotation')
            and (dims or key != 'brightness')
            and (dark or key not in STANDBY_KEYS) and (not inked or key not in PAPER_KEYS)]
    values = _stored(manager.virtual_store.get(metadata['id']))
    return {'owner': 'layout', 'values': {key: values[key] for key in keys}, 'keys': keys, 'unavailable': [],
            'rotations': [], 'switches': switches, 'calibrate': False}


def change_settings(manager, metadata, shape, changes):
    """Apply one or more settings changes to a virtual screen, with the same validation as a physical screen."""
    view = settings_view(manager, metadata, shape)
    if not isinstance(changes, dict) or not changes or set(changes) - set(view['keys']):
        raise ValueError(t('addon.errors.settings.unknown'))
    wanted = {**view['values'], **changes}
    if 'brightness' in changes and type(changes['brightness']) is int:
        for dim in ('standby_brightness', 'night_brightness'):
            if dim not in changes:
                wanted[dim] = min(wanted.get(dim, SETTING_RULES[dim][0]), changes['brightness'])
    merged = validate_settings(wanted)
    manager.virtual_store.save_settings(metadata['id'], merged)
    manager.notify()
    return settings_view(manager, metadata, shape)


def screensaver_view(manager, metadata, shape):
    """The screensaver choice and the capability flags the settings and screensaver parts show."""
    board = manager_board(metadata)
    features = PreviewFeatures(metadata.get('board') or '')
    choice = manager.savers.get(saver_key(metadata['id']))
    return {**choice, 'ready': True, 'pictures': bool(board.get('camera')) if board else True,
            'standby': can_standby(_capabilities(metadata, shape)),
            'faces': 'clock_faces' in features,
            'skies': 'weather_sky' in features and not is_paper(_capabilities(metadata, shape)),
            'photos_step': 'saver_photos' in features, 'card_photos': 'saver_card' in features}


def manager_board(metadata):
    from core import SHAPES
    return SHAPES.get(metadata.get('board') or '') or {}


def change_screensaver(manager, metadata, chosen):
    """Store a virtual screen's whole screensaver choice and answer with the stored choice."""
    choice = manager.savers.set(saver_key(metadata['id']), deepcopy(chosen))
    manager.notify()
    return choice
