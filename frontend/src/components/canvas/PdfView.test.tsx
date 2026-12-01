import { render, waitFor } from "@testing-library/react";
import { useEffect, useLayoutEffect, type ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";

import { PdfView } from "@/components/canvas/PdfView";

// How often each page's text layer was (re)built.
const textLayerRenders: Record<number, number> = {};

const { dropReveal, broken } = vi.hoisted(() => ({
  dropReveal: vi.fn(),
  broken: { how: null as "load" | "source" | null },
}));
vi.mock("@/store/markNav", async (orig) => ({ ...(await orig<typeof import("@/store/markNav")>()), dropReveal }));

// react-pdf doesn't run under jsdom. The stand-in keeps the one behaviour
// this file is about: like react-pdf's TextLayer, a page rebuilds its text
// layer whenever `onRenderTextLayerSuccess` changes identity, then calls it.
vi.mock("react-pdf", () => ({
  pdfjs: { GlobalWorkerOptions: {}, Util: { transform: () => [] } },
  Document: ({ children, onLoadSuccess, onLoadError, onSourceError }: {
    children: ReactNode;
    onLoadSuccess: (pdf: unknown) => void;
    onLoadError?: () => void;
    onSourceError?: () => void;
  }) => {
    useEffect(() => {
      if (broken.how === "load") onLoadError?.();
      else if (broken.how === "source") onSourceError?.();
      else onLoadSuccess({ numPages: 2 });
    }, []); // eslint-disable-line react-hooks/exhaustive-deps
    return <div>{children}</div>;
  },
  Page: ({ pageNumber, onRenderTextLayerSuccess, children }: {
    pageNumber: number;
    onRenderTextLayerSuccess?: () => void;
    children: ReactNode;
  }) => {
    useLayoutEffect(() => {
      const n = (textLayerRenders[pageNumber] = (textLayerRenders[pageNumber] ?? 0) + 1);
      if (n < 50) onRenderTextLayerSuccess?.();
    }, [onRenderTextLayerSuccess, pageNumber]);
    return <div className="react-pdf__Page">{children}</div>;
  },
}));

describe("PdfView", () => {
  it("builds each page's text layer once, not again after every render", async () => {
    render(<PdfView data={new Uint8Array(8)} />);
    await waitFor(() => expect(textLayerRenders[2]).toBeGreaterThan(0));
    await new Promise((r) => setTimeout(r, 50));
    // A rebuilt text layer drops the reader's selection and every
    // text-anchored mark until it is drawn again.
    expect(textLayerRenders).toEqual({ 1: 1, 2: 1 });
  });

  it.each(["load", "source"] as const)("a PDF that can't be read (%s) drops the mark waited for there", (how) => {
    broken.how = how;
    render(<PdfView data={new Uint8Array(8)} marks={{ paperId: 3 }} />);
    expect(dropReveal.mock.calls).toEqual([[3]]);
    broken.how = null;
    dropReveal.mockReset();
    render(<PdfView data={new Uint8Array(8)} marks={{ paperId: 3 }} />);
    expect(dropReveal).not.toHaveBeenCalled();
  });
});
