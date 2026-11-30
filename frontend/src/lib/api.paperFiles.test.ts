import { afterEach, describe, expect, it, vi } from "vitest";

import { fetchPagePdfData, fetchPaperHtml, fetchPaperPdfData } from "@/lib/api";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("a paper's files are always revalidated", () => {
  // A re-render or a migration rewrites them in place (a figure's new
  // anchor). Without this a browser kept the old HTML by heuristic
  // freshness, even across a reload, and the new figure had no button.
  it("asks the server every time (no-cache) for the HTML, the PDF and the page PDF", async () => {
    const fetchMock = vi.fn(() => Promise.resolve(new Response("x", { status: 200 })));
    vi.stubGlobal("fetch", fetchMock);
    await fetchPaperHtml(99);
    await fetchPaperPdfData(99);
    await fetchPagePdfData(99);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    for (const call of fetchMock.mock.calls as unknown as [string, RequestInit | undefined][]) {
      expect(call[1]?.cache).toBe("no-cache");
    }
  });
});
