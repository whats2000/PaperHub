/** Finding the words a quote block stored when its reference is lost (its
 * mark deleted, its translation changed, its anchor gone): RoboTTT shapes. */
import { describe, expect, it, vi } from "vitest";

import { findLostQuote, findLostQuoteAsync, guessSpan } from "./findLostQuote";

// mk_8jugblboyt (deleted) was made on h:30; the paragraph is h:32 now, and
// was translated again in other words.
const Q32 =
  "將快速權重的更新與慢速權重的更新解耦：透過遮蔽所選時間步上的流匹配損失，這些時間步充當純粹的上下文，在不提供模仿目標的情況下更新快速權重。這種靈活性使得模型能夠從異質上下文中學習，例如人類影片示範或機器人自身次優的執行結果。";
const H30 = "推論 如圖 ⟦0⟧ 所示，從學到的初始化 ⟦1⟧ 開始每次展開，在目前觀測上更新快速權重，並將它們傳播到下一個時間步。";
const H32 =
  "將快速權重的更新與慢速權重的更新解耦：透過在選定的時間步上遮罩流匹配損失，這些時間步充當純粹的上下文，在不提供模仿目標的情況下更新快速權重。這種靈活性使模型能夠從異質上下文中學習，例如人類影片示範或機器人自身次優的展開。";

// mk_iftxn65a5m (deleted): its words are still in the old h:19 text, and the
// paragraph's current translation (h:21) words them differently.
const QIFT = "為了保留預訓練能力的閘控機制 為了保留預訓練 VLA 模型的知識，由基礎模型權重初始化，並採用學習式的 閘控機制，在訓練開始時使 TTT 的貢獻保持在較小水準。";
const H21 =
  "用以保留預訓練能力的閘控 機制為了保留預訓練 VLA 模型學到的知識，由基礎模型的權重初始化，並採用學得的 ⟦0⟧ 閘控機制，在訓練初期使 TTT 的貢獻保持在較小水準。具體而言，對於每個 DiT 層，我們學習 ⟦1⟧（初始化為接近零的 0.001）。";

describe("findLostQuote", () => {
  it("finds the exact words, in the paragraph named first", () => {
    const got = findLostQuote({ quote: "流匹配損失" }, [
      { key: "h:30", text: H30 },
      { key: "h:32", text: H32 },
    ]);
    expect(got).toMatchObject({ key: "h:32", exact: true });
    expect(H32.slice(got!.span.start, got!.span.end)).toBe("流匹配損失");
  });

  it("is blind to spacing in the exact words", () => {
    const got = findLostQuote({ quote: "遮罩 流匹配\n損失" }, [{ key: "h:32", text: H32 }]);
    expect(got).toMatchObject({ key: "h:32", exact: true });
    expect(H32.slice(got!.span.start, got!.span.end)).toBe("遮罩流匹配損失");
  });

  it("re-worded words: the closest run of clauses, in the paragraph that holds it now (h:30 -> h:32)", () => {
    const got = findLostQuote({ quote: Q32, near: "h:30" }, [
      { key: "h:30", text: H30 },
      { key: "h:32", text: H32 },
    ]);
    expect(got).toMatchObject({ key: "h:32", exact: false });
    expect(got!.span).toEqual({ start: 0, end: H32.length });
  });

  it("a partly re-worded quote gets the matching run, not the whole paragraph (mk_iftxn65a5m at h:21)", () => {
    const got = findLostQuote({ quote: QIFT, near: "h:19" }, [{ key: "h:21", text: H21 }]);
    expect(got?.key).toBe("h:21");
    const words = H21.slice(got!.span.start, got!.span.end);
    expect(words.startsWith("用以保留預訓練能力")).toBe(true);
    expect(words.endsWith("保持在較小水準。")).toBe(true);
    expect(words).not.toContain("具體而言");
  });

  it("nothing close enough: null", () => {
    expect(findLostQuote({ quote: "完全不相干的一句話" }, [{ key: "h:30", text: H30 }])).toBeNull();
    expect(findLostQuote({ quote: "" }, [{ key: "h:30", text: H30 }])).toBeNull();
  });

  it("of equal matches, the paragraph nearest the old number wins", () => {
    const got = findLostQuote({ quote: "同一句話", near: "h:10" }, [
      { key: "h:2", text: "同一句話" },
      { key: "h:11", text: "同一句話" },
    ]);
    expect(got?.key).toBe("h:11");
  });
});

describe("guessSpan", () => {
  it("exact words, a close run, or nothing", () => {
    expect(guessSpan("流匹配損失", H32)).toEqual({ start: H32.indexOf("流匹配損失"), end: H32.indexOf("流匹配損失") + 5 });
    expect(guessSpan(Q32, H32)).toEqual({ start: 0, end: H32.length });
    expect(guessSpan("完全不相干的一句話", H30)).toBeNull();
  });
});

describe("the exact words on a PDF page", () => {
  it("are found across a line-end hyphen and another hyphen character", () => {
    const page = "the therapeutic relation-\nship between Long‐Term care providers";
    const got = findLostQuote({ quote: "therapeutic relationship between Long-Term care" }, [{ key: "p", text: page }]);
    expect(got).toMatchObject({ exact: true });
    expect(page.slice(got!.span.start, got!.span.end)).toBe("therapeutic relation-\nship between Long‐Term care");
  });
});

describe("a sentence the paper says twice (review: the guess must be where the mark was)", () => {
  const S = "We freeze the encoder.";
  const text = `First, ${S} Then we train the head. Later, ${S} And we tune all.`;
  const first = text.indexOf(S);
  const second = text.lastIndexOf(S);

  it("the place whose words around match the stored context", () => {
    expect(guessSpan(S, text, { prefix: "Later, ", suffix: " And we" })!.start).toBe(second);
    expect(guessSpan(S, text, { prefix: "First, ", suffix: " Then" })!.start).toBe(first);
  });

  it("no context: the one nearest where it was", () => {
    expect(guessSpan(S, text, { at: second - 3 })!.start).toBe(second);
    expect(guessSpan(S, text, { at: 0 })!.start).toBe(first);
  });

  it("across paragraphs: the context, then the paragraph nearest the old one", () => {
    const paras = [
      { key: "h:2", text: `Intro. ${S}` },
      { key: "h:9", text: `Method. ${S}` },
    ];
    expect(findLostQuote({ quote: S, near: "h:8" }, paras)?.key).toBe("h:9");
    expect(findLostQuote({ quote: S, near: "h:8", prefix: "Intro. " }, paras)?.key).toBe("h:2");
  });
});

describe("hyphens", () => {
  it("a hyphen inside a word is kept: 12 layers is not 1-2 layers", () => {
    expect(findLostQuote({ quote: "12 layers" }, [{ key: "p", text: "we use 1-2 layers here" }])?.exact ?? false).toBe(false);
  });

  it("a soft hyphen is left out", () => {
    const got = findLostQuote({ quote: "relationship" }, [{ key: "p", text: "the relation­ship" }]);
    expect(got?.exact).toBe(true);
  });
});

describe("findLostQuoteAsync", () => {
  it("finds what the synchronous one finds, giving the page back between slices", async () => {
    const paras = Array.from({ length: 300 }, (_, i) => ({ key: `h:${i}`, text: `${H30} ${H21}`.repeat(2) }));
    paras.push({ key: "h:300", text: H32 });
    const sync = findLostQuote({ quote: Q32, near: "h:300" }, paras);
    let yielded = 0;
    const orig = globalThis.setTimeout;
    const spy = vi.spyOn(globalThis, "setTimeout").mockImplementation(((fn: () => void, ms?: number) => {
      yielded += 1;
      return orig(fn, ms);
    }) as typeof setTimeout);
    const got = await findLostQuoteAsync({ quote: Q32, near: "h:300" }, paras);
    spy.mockRestore();
    expect(got).toEqual(sync);
    expect(got?.key).toBe("h:300");
    expect(yielded).toBeGreaterThan(0);
  });

  it("stops when no longer wanted", async () => {
    expect(await findLostQuoteAsync({ quote: Q32 }, [{ key: "h:1", text: H32 }], () => true)).toBeNull();
  });
});

describe("a PDF's text layer joins lines with no space", () => {
  it("a hyphen between letters is a line end: found", () => {
    expect(findLostQuote({ quote: "the relationship between" }, [{ key: "p", text: "the relation-ship between" }])?.exact).toBe(true);
  });
});

describe("nothing close, in English", () => {
  const PARA =
    "To answer this question, we introduce a robot model and training recipe that scale visuomotor context to 8K timesteps, three orders of magnitude beyond state-of-the-art robot foundation models, without growing inference latency.";
  it("unrelated words are not the same passage; re-worded ones are", () => {
    expect(findLostQuote({ quote: "the agents pose is predicted in advance by the forecasting module" }, [{ key: "p", text: PARA }])).toBeNull();
    const got = findLostQuote({ quote: "we introduce a robot model and a training recipe that scales visuomotor context to 8K steps" }, [{ key: "p", text: PARA }]);
    expect(got?.exact).toBe(false);
    expect(got).not.toBeNull();
  });
});
