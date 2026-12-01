import { API_BASE_URL } from "@/lib/api";
import type {
  TranslateBlock,
  TranslateRequest,
  TranslateResponse,
} from "@/types/translation";

/** What moving a paper's cached translations did (backend `AlignResponse`). */
export interface AlignResponse {
  moved: number;
  dropped: number;
  marks_moved: string[];
  marks_changed: string[];
}

/** Tells the server every paragraph of an HTML paper as it is rendered now.
 * Translations are cached under the paragraph's number: after a re-render
 * renumbers them, this moves the cached text (and its marks) along. */
export async function alignTranslations(
  paperId: number,
  blocks: TranslateBlock[],
): Promise<AlignResponse> {
  const res = await fetch(`${API_BASE_URL}/translations/align`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ paper_content_id: paperId, blocks }),
  });
  if (!res.ok) throw new Error(`API ${res.status}`);
  return (await res.json()) as AlignResponse;
}

type Send = (req: TranslateRequest) => Promise<TranslateResponse>;

/** `send`, held until the paper is aligned (once, at the first request).
 * While aligning fails every request fails too, and the next one tries again:
 * translating by a stale number would overwrite another paragraph's text. */
export function alignFirst(
  send: Send,
  opts: {
    paperId: number;
    blocks: TranslateBlock[];
    align: typeof alignTranslations;
    /** Marks whose place or status changed: refetch them and their notes. */
    onMarks: (ids: string[]) => void;
  },
): Send {
  let aligned: Promise<void> | null = null;
  const ready = () =>
    (aligned ??= opts.align(opts.paperId, opts.blocks).then(
      (r) => {
        const ids = [...r.marks_moved, ...r.marks_changed];
        if (ids.length) opts.onMarks(ids);
      },
      (e: unknown) => {
        aligned = null;
        throw e;
      },
    ));
  return async (req) => {
    await ready();
    return send(req);
  };
}
