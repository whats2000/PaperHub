/** A quote block whose mark was deleted looks for its words where the mark
 * is now: the server's copy of the mark (its paragraph key moved with the
 * paper; the block's copy did not — note 463 keeps h:30, the mark is on h:32). */
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { API_BASE_URL } from "@/lib/api";
import { useMarksStore } from "@/store/marks";
import { useTrManyStore } from "@/store/trMany";
import type { Mark } from "@/types/notes";

import { NoteEditorContext, type MarkProps } from "./markProps";
import { PaperQuoteView } from "./RefViews";

const server = setupServer();
beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterAll(() => server.close());
afterEach(() => server.resetHandlers());

const PROPS: MarkProps = {
  markId: "mk_8j",
  color: "green",
  kind: "text",
  style: "highlight",
  quote: "將快速權重的更新解耦",
  pieces: JSON.stringify([{ quote: "將快速權重的更新解耦", orig: "decouples fast weight updates" }]),
  source: "{}",
  lang: "繁體中文",
  orig: "decouples fast weight updates",
  sourceRef: "h:30",
  translationChanged: false,
  anchorLost: false,
  piecesLost: 0,
  paperId: 0,
};
const STORED: Mark = {
  id: "mk_8j",
  paper_content_id: 99,
  block_id: "b_old",
  kind: "text",
  style: "highlight",
  color: "green",
  view: "html",
  pieces: [{ quote: "將快速權重的更新解耦", orig: "decouples fast weight updates" }],
  lang: "繁體中文",
  source_ref: "h:32",
  section_key: null,
  status: "translation_changed",
  created_at: "",
  deleted_at: "2026-12-01",
};

beforeEach(() => {
  useMarksStore.setState({ marksByPaper: { 99: [] } });
  useTrManyStore.setState({ move: null, done: null });
});

describe("a deleted mark's block", () => {
  it("says what the stored mark says, and the jump looks where the stored mark is, on this live block", async () => {
    server.use(http.get(`${API_BASE_URL}/marks/mk_8j`, () => HttpResponse.json(STORED)));
    render(
      <NoteEditorContext.Provider value={{ noteId: 463, paperContentId: 99, paperTitle: "RoboTTT" }}>
        <PaperQuoteView id="b_live" props={PROPS} />
      </NoteEditorContext.Provider>,
    );
    const box = screen.getByTestId("translation-changed-b_live");
    // Its translation changed (the stored mark says so): the tr-many words.
    await waitFor(() => expect(box).toHaveAttribute("data-kind", "tr"));
    await act(async () => {
      fireEvent.click(within(box).getByRole("button", { name: "Mark it on the new translation" }));
      await Promise.resolve();
    });
    expect(useTrManyStore.getState().move!.lost).toMatchObject({ id: "mk_8j", source_ref: "h:32", block_id: "b_live", note_id: 463 });
  });

  it("the server can't say: this block's own copy", async () => {
    let asked = 0;
    server.use(
      http.get(`${API_BASE_URL}/marks/mk_other`, () => {
        asked += 1;
        return HttpResponse.json({}, { status: 500 });
      }),
    );
    render(
      <NoteEditorContext.Provider value={{ noteId: 463, paperContentId: 99, paperTitle: "RoboTTT" }}>
        <PaperQuoteView id="b_live" props={{ ...PROPS, markId: "mk_other" }} />
      </NoteEditorContext.Provider>,
    );
    const box = screen.getByTestId("translation-changed-b_live");
    await waitFor(() => expect(asked).toBe(1));
    await act(async () => {
      fireEvent.click(within(box).getByRole("button"));
      await Promise.resolve();
    });
    expect(useTrManyStore.getState().move!.lost).toMatchObject({ id: "mk_other", source_ref: "h:30", block_id: "b_live" });
  });
});
