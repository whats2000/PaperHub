import { describe, expect, it } from "vitest";

import { bestSuggestion, dice, suggestions } from "./suggest";

const NEWTR =
  "目前最先進的機器人基礎模型，大多只使用單一步驟或短期歷史的視覺運動上下文。相較之下，上下文長度已是大型語言模型擴展規模的重要方向。雖然機器人較長期的推理可以交給外部記憶體處理，但長的視覺運動上下文對某些能力仍然重要，例如從人類影片示範中進行單次情境內模仿、根據機器人自身部署紀錄即時改進，以及在多階段、長時程任務中更好的閉迴路表現。這引出一個自然的問題：要如何打造能從任意長的上下文中學習並加以運用的視覺運動策略？";
const words = (r: { start: number; end: number }) => NEWTR.slice(r.start, r.end);

describe("suggestions for a mark whose words are gone", () => {
  it("are the clauses and pairs of clauses next to each other, in text order, end punctuation trimmed", () => {
    const all = suggestions("甲，乙。丙");
    expect(all.map((r) => "甲，乙。丙".slice(r.start, r.end))).toEqual(["甲", "甲，乙", "乙", "乙。丙", "丙"]);
  });

  it("picks the closest clause", () => {
    const all = suggestions(NEWTR);
    const i = bestSuggestion("機器人學中的較長遠推理可以委託給外部記憶庫", NEWTR, all);
    expect(words(all[i]!)).toBe("雖然機器人較長期的推理可以交給外部記憶體處理");
  });

  it("can pick two clauses next to each other", () => {
    const all = suggestions(NEWTR);
    const i = bestSuggestion("上下文長度已成為大型語言模型的重要擴展軸心。", NEWTR, all);
    expect(words(all[i]!)).toContain("上下文長度已是大型語言模型");
  });

  it("scores by character pairs, blind to punctuation", () => {
    expect(dice("貓坐著。", "貓坐著")).toBe(1);
    expect(dice("貓", "狗")).toBe(0);
  });
});
