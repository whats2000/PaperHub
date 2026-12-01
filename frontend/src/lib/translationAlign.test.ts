import { afterEach, describe, expect, it, vi } from "vitest";

import { API_BASE_URL } from "@/lib/api";
import { attachHtmlTranslation } from "@/lib/htmlTranslation";
import { alignFirst, alignTranslations, type AlignResponse } from "@/lib/translationAlign";
import type { TranslateRequest, TranslateResponse } from "@/types/translation";

const NONE: AlignResponse = { moved: 0, dropped: 0, marks_moved: [], marks_changed: [] };
const BLOCKS = [{ key: "h:1", text: "One." }, { key: "h:2", text: "Two." }];
const REQ: TranslateRequest = { paper_content_id: 7, language: "ja", blocks: [BLOCKS[0]!] };
const OK: TranslateResponse = { results: [] };

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("alignFirst", () => {
  it("aligns the whole paper once, before the first translation request", async () => {
    let release: (r: AlignResponse) => void = () => undefined;
    const align = vi.fn(() => new Promise<AlignResponse>((r) => (release = r)));
    const send = vi.fn(() => Promise.resolve(OK));
    const gated = alignFirst(send, { paperId: 7, blocks: BLOCKS, align, onMarks: vi.fn() });
    expect(align).not.toHaveBeenCalled(); // nothing asked for yet
    const both = [gated(REQ), gated(REQ)];
    await Promise.resolve();
    expect(align).toHaveBeenCalledTimes(1);
    expect(align).toHaveBeenCalledWith(7, BLOCKS);
    expect(send).not.toHaveBeenCalled();
    release(NONE);
    await Promise.all(both);
    await gated(REQ);
    expect(send).toHaveBeenCalledTimes(3);
    expect(align).toHaveBeenCalledTimes(1);
  });

  it("never translates while aligning fails, and tries again on the next request", async () => {
    const align = vi
      .fn<() => Promise<AlignResponse>>()
      .mockRejectedValueOnce(new Error("API 500"))
      .mockResolvedValue(NONE);
    const send = vi.fn(() => Promise.resolve(OK));
    const gated = alignFirst(send, { paperId: 7, blocks: BLOCKS, align, onMarks: vi.fn() });
    await expect(gated(REQ)).rejects.toThrow("API 500");
    expect(send).not.toHaveBeenCalled(); // it would overwrite other paragraphs' rows
    await gated(REQ);
    expect(align).toHaveBeenCalledTimes(2);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("reports the marks that moved or changed, so their open notes reload", async () => {
    const onMarks = vi.fn();
    const run = (r: AlignResponse) =>
      alignFirst(() => Promise.resolve(OK), {
        paperId: 7, blocks: BLOCKS, align: () => Promise.resolve(r), onMarks,
      })(REQ);
    await run(NONE);
    expect(onMarks).not.toHaveBeenCalled();
    await run({ ...NONE, marks_moved: ["mk_1"], marks_changed: ["mk_2"] });
    expect(onMarks).toHaveBeenCalledExactlyOnceWith(["mk_1", "mk_2"]);
  });
});

describe("alignTranslations", () => {
  it("posts the paper's paragraphs, and throws on an error", async () => {
    const fetchMock = vi.fn(() => Promise.resolve(new Response(JSON.stringify(NONE))));
    vi.stubGlobal("fetch", fetchMock);
    expect(await alignTranslations(7, BLOCKS)).toEqual(NONE);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`${API_BASE_URL}/translations/align`);
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual({ paper_content_id: 7, blocks: BLOCKS });
    vi.stubGlobal("fetch", () => Promise.resolve(new Response("", { status: 503 })));
    await expect(alignTranslations(7, BLOCKS)).rejects.toThrow("503");
  });
});

describe("the HTML overlay", () => {
  it("aligns with every paragraph, not only the ones on screen, before it translates", async () => {
    const doc = document.implementation.createHTMLDocument("paper");
    // An anchor-only paragraph counts as a number but is not a block.
    doc.body.innerHTML =
      '<p><span id="phfig-012"></span></p><p>First one.</p><p>Second one.</p>';
    const calls: string[] = [];
    const align = vi.fn((_paper: number, _blocks: { key: string; text: string }[]) => {
      calls.push("align");
      return Promise.resolve(NONE);
    });
    class NothingVisible {
      constructor(private readonly cb: IntersectionObserverCallback) {}
      private first = true;
      observe(el: Element) {
        if (!this.first) return;
        this.first = false;
        queueMicrotask(() =>
          this.cb([{ target: el, isIntersecting: true } as IntersectionObserverEntry], this as never));
      }
      disconnect() {}
    }
    const detach = attachHtmlTranslation(doc, {
      paperId: 7,
      language: "ja",
      fullPaper: false,
      align,
      send: () => {
        calls.push("translate");
        return Promise.resolve(OK);
      },
      IntersectionObserver: NothingVisible as unknown as typeof IntersectionObserver,
    });
    await vi.waitFor(() => expect(calls).toContain("translate"));
    expect(calls[0]).toBe("align");
    expect(align).toHaveBeenCalledExactlyOnceWith(7, [
      { key: "h:1", text: "First one." },
      { key: "h:2", text: "Second one." },
    ]);
    detach();
  });
});
