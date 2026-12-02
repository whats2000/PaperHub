import { describe, expect, it } from "vitest";

import { closestSpan, dice, spans } from "./suggest";

const NEWTR =
  "目前最先進的機器人基礎模型，大多只使用單一步驟或短期歷史的視覺運動上下文。相較之下，上下文長度已是大型語言模型擴展規模的重要方向。雖然機器人較長期的推理可以交給外部記憶體處理，但長的視覺運動上下文對某些能力仍然重要，例如從人類影片示範中進行單次情境內模仿、根據機器人自身部署紀錄即時改進，以及在多階段、長時程任務中更好的閉迴路表現。這引出一個自然的問題：要如何打造能從任意長的上下文中學習並加以運用的視覺運動策略？";
// What the user marked on the old translation: the whole paragraph.
const WHOLE =
  "大多數最先進的機器人基礎模型都在單步或短歷史的視動態上下文中運作。相比之下，上下文長度已成為大型語言模型的重要擴展軸心。雖然機器人學中的較長遠推理可以委託給外部記憶庫，但長的視動態上下文對於諸如來自人類影片示範的單次上下文內模仿、從機器人自身的部署歷史進行即時改進，以及在多階段、長地平線（long-horizon）任務上更強的閉迴路效能等能力而言，依然至關重要。這引出了一個自然的問題：我們該如何建構能夠學習並利用任意長上下文的視動態策略？";
const words = (r: { start: number; end: number }) => NEWTR.slice(r.start, r.end);

describe("where a mark whose words are gone might go", () => {
  it("can be any run of clauses, one up to all of them; only a trailing ，、；： is trimmed", () => {
    const text = "甲，乙。丙";
    expect(spans(text).map((r) => text.slice(r.start, r.end))).toEqual(["甲", "甲，乙。", "甲，乙。丙", "乙。", "乙。丙", "丙"]);
  });

  it("picks the closest clause for a short mark", () => {
    expect(words(closestSpan("機器人學中的較長遠推理可以委託給外部記憶庫", NEWTR))).toBe(
      "雖然機器人較長期的推理可以交給外部記憶體處理",
    );
  });

  it("picks a short run for a sentence", () => {
    const got = words(closestSpan("上下文長度已成為大型語言模型的重要擴展軸心。", NEWTR));
    expect(got).toContain("上下文長度已是大型語言模型");
    expect(got.length).toBeLessThan(40);
  });

  it("picks the whole new paragraph for a mark on the whole old one", () => {
    expect(closestSpan(WHOLE, NEWTR)).toEqual({ start: 0, end: NEWTR.length });
  });

  it("scores by character pairs, blind to punctuation", () => {
    expect(dice("貓坐著。", "貓坐著")).toBe(1);
    expect(dice("貓", "狗")).toBe(0);
  });

  it("gives the whole text when it has no clauses to choose from", () => {
    expect(closestSpan("x", "沒有標點的一句話")).toEqual({ start: 0, end: 8 });
    expect(closestSpan("x", "")).toEqual({ start: 0, end: 0 });
  });
});

describe("the paper's own words (ref-lost on the original)", () => {
  it("splits clauses at , . ; : ? ! before a space or the end, not inside 0.001 or e.g.", () => {
    const text = "We set alpha to 0.001, then train. It works, e.g.it holds.";
    expect(spans(text).filter((r) => text.slice(r.start, r.end).split(/[,.] /).length === 1).map((r) => text.slice(r.start, r.end))).toEqual([
      "We set alpha to 0.001",
      "then train.",
      "It works",
      "e.g.it holds.",
    ]);
  });

  it("finds the run closest to re-worded English", () => {
    const text = "Most models use short context. In contrast, context length scales language models. This raises a question.";
    const got = closestSpan("in contrast, context length has become a scaling axis for language models", text);
    expect(text.slice(got.start, got.end)).toBe("In contrast, context length scales language models.");
  });
});
