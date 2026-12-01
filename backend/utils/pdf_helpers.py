"""Color and font helpers."""

from __future__ import annotations

import re

_UNSAFE_FILENAME_CHARS = re.compile(r'[\\/:*?"<>|\x00-\x1f]')


def safe_filename_stem(value: str | None, max_length: int = 120) -> str:
    """Turn arbitrary text into a filename stem, or '' if nothing usable remains."""
    stem = _UNSAFE_FILENAME_CHARS.sub(" ", value or "")
    stem = " ".join(stem.split()).strip(". ")
    return stem[:max_length].strip()


def srgb_to_hex(color: int) -> str:
    r = (color >> 16) & 0xFF
    g = (color >> 8) & 0xFF
    b = color & 0xFF
    return f"#{r:02x}{g:02x}{b:02x}"


def hex_to_rgb(hex_color: str) -> tuple[float, float, float]:
    hex_color = hex_color.lstrip("#")
    if len(hex_color) != 6:
        return (0.0, 0.0, 0.0)
    return (
        int(hex_color[0:2], 16) / 255,
        int(hex_color[2:4], 16) / 255,
        int(hex_color[4:6], 16) / 255,
    )


def map_pdf_font(font_name: str) -> str:
    name = (font_name or "").lower().replace(" ", "")
    aliases = {
        "helv": "helv",
        "helvetica": "helv",
        "heit": "heit",
        "helveticaoblique": "heit",
        "hebo": "hebo",
        "helveticabold": "hebo",
        "hebi": "hebi",
        "helveticaboldoblique": "hebi",
        "tiro": "tiro",
        "times": "tiro",
        "timesroman": "tiro",
        "tiit": "tiit",
        "timesitalic": "tiit",
        "tibo": "tibo",
        "timesbold": "tibo",
        "tibi": "tibi",
        "timesbolditalic": "tibi",
        "cour": "cour",
        "courier": "cour",
        "coit": "coit",
        "courieroblique": "coit",
        "cobo": "cobo",
        "courierbold": "cobo",
        "cobi": "cobi",
        "courierboldoblique": "cobi",
        "symb": "symb",
        "symbol": "symb",
        "zadb": "zadb",
        "zapfdingbats": "zadb",
    }
    if name in aliases:
        return aliases[name]

    if "courier" in name or "mono" in name:
        if "bold" in name and ("italic" in name or "oblique" in name):
            return "cobi"
        if "bold" in name:
            return "cobo"
        if "italic" in name or "oblique" in name:
            return "coit"
        return "cour"
    if "times" in name or "serif" in name:
        if "bold" in name and ("italic" in name or "oblique" in name):
            return "tibi"
        if "bold" in name:
            return "tibo"
        if "italic" in name or "oblique" in name:
            return "tiit"
        return "tiro"
    if "symbol" in name:
        return "symb"
    if "zapf" in name or "dingbat" in name:
        return "zadb"
    if "bold" in name and ("italic" in name or "oblique" in name):
        return "hebi"
    if "bold" in name:
        return "hebo"
    if "italic" in name or "oblique" in name:
        return "heit"
    return "helv"


AVAILABLE_FONTS = frozenset(
    {
        "helv", "heit", "hebo", "hebi",
        "tiro", "tiit", "tibo", "tibi",
        "cour", "coit", "cobo", "cobi",
        "symb", "zadb",
    }
)


def normalize_font(font_name: str | None, default: str = "helv") -> str:
    if not font_name:
        return default
    mapped = map_pdf_font(font_name)
    return mapped if mapped in AVAILABLE_FONTS else default
