import { beforeEach, describe, expect, it } from "vitest";

import { buildTextIndexIn } from "@/lib/marks/anchor";
import { findInTranslation, movedWords, nowPiece, sourceParagraph, translationIndex } from "@/lib/marks/translationMarks";
import { lookedForOriginal, sawWords, useTrWordsStore, wordsGone, wordsState } from "@/lib/marks/trWords";
import type { Mark, MarkPiece } from "@/types/notes";

function mark(over: Partial<Mark> = {}): Mark {
  return {
    id: "mt",
    paper_content_id: 3,
    block_id: "b",
    kind: "text",
    style: "highlight",
    color: "purple",
    view: "html",
    pieces: [{ quote: "預測姿態", orig: "We predict the pose.", lang: "繁體中文", source_ref: "h:3" }],
    lang: "繁體中文",
    source_ref: "h:3",
    section_key: null,
    status: "ok",
    created_at: "2026-11-17T00:00:00Z",
    deleted_at: null,
    ...over,
  };
}

beforeEach(() => useTrWordsStore.setState({ seen: {}, looked: {} }));

describe("wordsGone", () => {
  it("is what the server stored, until a translation of the paragraph is seen", () => {
    expect(wordsGone(mark())).toBe(false);
    expect(wordsGone(mark({ status: "translation_changed" }))).toBe(true);
  });

  it("is what the loaded translation says once it is seen, either way", () => {
    sawWords(mark(), false);
    expect(wordsGone(mark())).toBe(true);
    const flagged = mark({ status: "translation_changed" });
    sawWords(flagged, true);
    expect(wordsGone(flagged)).toBe(false);
  });

  it("goes by a newer stored status, or by other words, than those seen", () => {
    sawWords(mark(), false);
    expect(wordsGone(mark({ status: "partly_lost" }))).toBe(false);
    expect(wordsGone(mark({ pieces: [{ quote: "別的字" }] }))).toBe(false);
  });

  it("still counts after its paragraph was renumbered or it was restyled", () => {
    sawWords(mark(), false);
    expect(wordsGone(mark({ source_ref: "h:9", style: "bar", color: "green" }))).toBe(true);
  });

  it("ignores pieces that are erased, moved out or lost", () => {
    const kept = mark().pieces[0]!;
    sawWords(mark(), true);
    const more = mark({ status: "ok", pieces: [kept, { quote: "x", erased: true }, { quote: "y", lost: true }] });
    sawWords(mark(), false);
    expect(wordsGone(more)).toBe(true);
  });

  it("is never true for a mark on the paper's own text, or one whose place is lost", () => {
    expect(wordsGone(mark({ lang: null }))).toBe(false);
    const lost = mark({ status: "lost" });
    sawWords(lost, false);
    expect(wordsGone(lost)).toBe(false);
  });
});

describe("wordsState", () => {
  const flagged = (over: Partial<Mark> = {}) => mark({ status: "translation_changed", ...over });

  it("is on the original before any reader has looked, and once one has found it", () => {
    expect(wordsState(flagged())).toBe("original");
    lookedForOriginal(flagged(), true);
    expect(wordsState(flagged())).toBe("original");
  });

  it("is kept in the note only, once a reader has looked and not found the paragraph, until one does", () => {
    lookedForOriginal(flagged(), false);
    expect(wordsState(flagged())).toBe("kept");
    lookedForOriginal(flagged(), true);
    expect(wordsState(flagged())).toBe("original");
  });

  it("is there while the words are, whatever was looked for", () => {
    lookedForOriginal(mark(), false);
    expect(wordsState(mark())).toBe("there");
    sawWords(mark(), false);
    expect(wordsState(mark())).toBe("kept");
    sawWords(mark(), true);
    expect(wordsState(mark())).toBe("there");
  });

  it("never carries over to another mark, another paper, another view or other pieces", () => {
    lookedForOriginal(flagged(), false);
    const piece = mark().pieces[0]!;
    for (const other of [
      flagged({ id: "mu" }),
      flagged({ paper_content_id: 4 }),
      flagged({ view: "pdf" }),
      flagged({ pieces: [{ ...piece, orig: "Another paragraph." }] }),
      flagged({ pieces: [{ ...piece, quote: "別的字" }] }),
      flagged({ pieces: [piece, { ...piece, quote: "多一段" }] }),
    ]) {
      expect(wordsState(other)).toBe("original");
    }
    // A restyle, or a new number of the same paragraph, is the same question.
    expect(wordsState(flagged({ style: "bar", color: null, source_ref: "h:9" }))).toBe("kept");
  });
});

describe("findInTranslation", () => {
  function box(html: string): HTMLElement {
    const el = document.createElement("div");
    el.className = "ph-tr";
    el.innerHTML = `<div class="ph-tr-inner">${html}</div>`;
    document.body.replaceChildren(el);
    return el;
  }
  const find = (html: string, quote: string, over: Partial<MarkPiece> = {}) => {
    const el = box(html);
    return findInTranslation(translationIndex(el), { quote, ...over }, el);
  };

  it("finds words whose spacing changed", () => {
    expect(find("在 TTT 層中更新。", "在TTT層中更新")?.toString()).toBe("在 TTT 層中更新");
  });

  it("finds words around a formula whose source can't be read here", () => {
    // MathJax typeset it: a copy of its output has no TeX source.
    const typeset = '在時間步 <span class="math inline"><mjx-container>t</mjx-container></span>，它預測動作。';
    expect(find(typeset, "在時間步 $t$，它預測動作")).not.toBeNull();
    expect(find(typeset, "在時間步 ，它預測動作")).not.toBeNull();
  });

  it("finds words marked while the formula couldn't be read, once it can", () => {
    const raw = String.raw`在時間步 <span class="math inline">\(t\)</span>，它預測動作。`;
    expect(find(raw, "在時間步 ，它預測動作")).not.toBeNull();
    expect(find(raw, "在時間步 $t$，它預測動作")).not.toBeNull();
  });

  it("finds words around a reference that was renumbered", () => {
    expect(find('如圖 <a href="#f">2</a> 所示，成功率提高。', "如圖 1 所示，成功率提高")).not.toBeNull();
  });

  it("never takes other words for a formula, nor starts or ends inside one", () => {
    const typeset = '在時間步 <span class="math inline"><mjx-container>t</mjx-container></span>，它預測動作。';
    expect(find(typeset, "在時間步 $t$，它輸出動作")).toBeNull();
    expect(find(typeset, "全新的字")).toBeNull();
    expect(find('<span class="math inline"><mjx-container>t</mjx-container></span>', "$t$")).toBeNull();
  });

  it("takes the place nearest to where the words were, when they repeat", () => {
    const r = find("甲 乙丙。然後 甲 乙丙。", "甲乙丙", { tr_start: 10 });
    expect(r!.startOffset).toBe("甲 乙丙。然後 ".length);
  });
});

describe("sourceParagraph", () => {
  it("is the block the translation sits under: a list item, not the paragraph inside it", () => {
    document.body.innerHTML = '<ul><li id="li"><p>We predict the pose.</p><p>It works.</p></li></ul>';
    const el = sourceParagraph(buildTextIndexIn(document.body), { quote: "x", orig: "We predict the pose. It works." }, null);
    expect(el?.id).toBe("li");
  });
});

describe("a mark moved onto words of the new translation", () => {
  const moved = (quote: string) =>
    mark({
      pieces: [
        {
          quote: "預測姿態",
          orig: "We predict the pose.",
          lang: "繁體中文",
          source_ref: "h:3",
          tr_now: { quote, tr_start: 0, tr_end: quote.length, tr_prefix: "", tr_suffix: "" },
        },
      ],
    });

  it("is judged by those words: what was seen of the old words no longer counts", () => {
    sawWords(mark(), false);
    expect(wordsGone(moved("新的字"))).toBe(false);
    sawWords(moved("新的字"), false);
    expect(wordsGone(moved("新的字"))).toBe(true);
    expect(wordsGone(moved("別的新字"))).toBe(false);
  });
});

describe("nowPiece", () => {
  it("is the words it was moved onto, the piece as marked, or nothing for a folded piece", () => {
    const p = { quote: "舊", tr_start: 5, tr_now: { quote: "新", tr_start: 1, tr_end: 2, tr_prefix: "", tr_suffix: "" } };
    expect(nowPiece(p)).toMatchObject({ quote: "新", tr_start: 1 });
    expect(nowPiece({ quote: "舊" })).toEqual({ quote: "舊" });
    expect(nowPiece({ quote: "舊", tr_folded: true })).toBeNull();
    expect(movedWords({ pieces: [p] })).toBe("新");
    expect(movedWords({ pieces: [{ quote: "舊" }] })).toBeNull();
  });
});
