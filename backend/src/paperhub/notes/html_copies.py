"""What each placeholder of an HTML paragraph stands for.

H1 translates an HTML paragraph with its formulas, references and code as
``⟦n⟧`` and the reader copies them back from the page
(``frontend/src/lib/htmlTranslation.ts``). The cache keeps the translation and
the hash of the text that was sent, not what the placeholders were. They are
read here from the paper's rendered HTML, by the reader's own rule, and only
for a paragraph whose text has that very hash: another rule, another render
or another paragraph can't give a wrong answer, only none. Two paragraphs
with the same text but other formulas ("where ⟦0⟧ is small") give none either.
"""
from __future__ import annotations

import re

from paperhub.notes.html_text import _VOID, _Builder, normalise
from paperhub.translation.placeholders import source_hash

# Mirrors htmlTranslation.ts: BLOCK_SELECTOR, ANCHOR_REMNANT, isEmptyInline.
_BLOCKS = {"p", "li", "figcaption", "h1", "h2", "h3", "h4", "h5", "h6"}
_ANCHOR_REMNANT = re.compile(r"PHCHUNKANCHOR[0-9]+END|(?<![A-Za-z0-9])[0-9]+END")
_MEDIA = {"img", "svg", "mjx-container"}


def _protected(tag: str, a: dict[str, str | None]) -> bool:
    """Mirrors htmlTranslation.ts ``PROTECTED_SELECTOR``."""
    classes = set((a.get("class") or "").split())
    return (
        tag == "code"
        or {"math", "display"} <= classes
        or (tag == "span" and ("citation" in classes or {"math", "inline"} <= classes))
        or (tag == "a" and ("citation" in classes or (a.get("href") or "").startswith("#")))
    )


class _Copies(_Builder):
    """Each block as the reader sends it, and what its placeholders read as.

    A block or a copy is open while the element at its depth is."""

    def __init__(self) -> None:
        super().__init__()
        self.found: list[tuple[str, tuple[str, ...]]] = []
        self.block: int | None = None
        self.parts: list[str] = []
        self.copies: list[str] = []
        self.copy: int | None = None
        self.copy_start = 0
        self.copy_raw: list[str] = []
        self.copy_media = False

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        super().handle_starttag(tag, attrs)
        if self.copy is not None:
            self.copy_media |= tag in _MEDIA
        elif self.block is None:
            if tag in _BLOCKS:
                self.block, self.parts, self.copies = len(self.stack), [], []
        elif self._skipped():
            return
        elif tag == "br":
            self.parts.append(" ")
        elif tag not in _VOID and _protected(tag, dict(attrs)):
            self.copy, self.copy_start = len(self.stack), len(self.chars)
            self.copy_raw, self.copy_media = [], False

    def handle_endtag(self, tag: str) -> None:
        super().handle_endtag(tag)
        self._close(len(self.stack))

    def handle_data(self, data: str) -> None:
        super().handle_data(data)
        if self.copy is not None:
            self.copy_raw.append(data)
        elif self.block is not None and not self._skipped():
            self.parts.append(data)

    def _close(self, depth: int) -> None:
        if self.copy is not None and depth < self.copy:
            self.copy = None
            if self.copy_media or normalise("".join(self.copy_raw)):
                self.parts.append(f"⟦{len(self.copies)}⟧")
                self.copies.append("".join(self.chars[self.copy_start:]).strip())
        if self.block is not None and depth < self.block:
            self.block = None
            text = normalise(_ANCHOR_REMNANT.sub("", "".join(self.parts)))
            self.found.append((text, tuple(self.copies)))


def copies_by_hash(html: str) -> dict[str, tuple[str, ...] | None]:
    """Each paragraph's placeholders as the reader shows them (a formula as
    ``$TeX$``, a reference or code as its text), by the hash of the text that
    is translated. None: several paragraphs have that text, with other ones."""
    b = _Copies()
    b.feed(html)
    b.close()
    if b.math_depth is not None:
        b._close_math()
    b._close(0)
    out: dict[str, tuple[str, ...] | None] = {}
    for text, copies in b.found:
        key = source_hash(text)
        out[key] = copies if out.get(key, copies) == copies else None
    return out
