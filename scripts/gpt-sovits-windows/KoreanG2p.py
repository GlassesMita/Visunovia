"""Bind g2pk2's Windows MeCab entry point to a Python 3.12 wheel."""

from importlib.machinery import ModuleSpec
import os
import sys
from types import ModuleType


def _eunjeon_attribute(name):
    if name != "Mecab":
        raise AttributeError(name)

    from mecab import MeCab

    return MeCab


def enable_windows_korean():
    if os.name != "nt" or "eunjeon" in sys.modules:
        return

    # g2pk2 expects eunjeon.Mecab on Windows and mecab.MeCab elsewhere.
    # python-mecab-ko supplies the latter with its own Korean dictionary.
    module = ModuleType("eunjeon")
    module.__getattr__ = _eunjeon_attribute
    module.__spec__ = ModuleSpec(module.__name__, loader=None, is_package=True)
    # GPT-SoVITS also looks at this location to work around legacy dictionary
    # paths. The modern binding discovers its dictionary itself.
    module.__spec__.submodule_search_locations = ["."]
    sys.modules[module.__name__] = module
