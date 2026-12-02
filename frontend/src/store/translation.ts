import type { TFunction } from "i18next";
import { toast } from "sonner";
import { create } from "zustand";
import { createJSONStorage, persist, type StateStorage } from "zustand/middleware";
import i18n, { LANGUAGE_ENDONYMS, type SupportedLanguage } from "@/lib/i18n";
import { langShort } from "@/components/notes/blocks/markProps";
import { wordsGone } from "@/lib/marks/trWords";
import { useMarksStore } from "@/store/marks";

const MAX_RECENT = 5;

/** The UI locale's display name ("繁體中文", "English", ...). */
export function defaultLanguage(): string {
  const lng = i18n.language as string | undefined;
  if (lng && lng in LANGUAGE_ENDONYMS) {
    return LANGUAGE_ENDONYMS[lng as SupportedLanguage];
  }
  const base = lng?.split("-")[0];
  if (base && base in LANGUAGE_ENDONYMS) {
    return LANGUAGE_ENDONYMS[base as SupportedLanguage];
  }
  return LANGUAGE_ENDONYMS.en;
}

/** localStorage that never throws (private windows, blocked site data). */
const safeStorage: StateStorage = {
  getItem: (name) => {
    try {
      return localStorage.getItem(name);
    } catch {
      return null;
    }
  },
  setItem: (name, value) => {
    try {
      localStorage.setItem(name, value);
    } catch {
      /* ignore */
    }
  },
  removeItem: (name) => {
    try {
      localStorage.removeItem(name);
    } catch {
      /* ignore */
    }
  },
};

/** A paper's translation as the pill had it: on or off, and the language. */
export interface TranslationShown {
  paperId: number;
  enabled: boolean;
  language: string;
}

/** A request to the reader showing `paperId` to scroll to a mark and
 * flash it (`n` tells two requests for the same mark apart). */
export interface MarkReveal {
  paperId: number;
  markId: string;
  n: number;
  /** A reader that cannot find the mark may try the paper's other view
   * (a mark made in one view shows in the other where its text is found). */
  fallback?: boolean;
}

interface TranslationState {
  /** Free-text target language. */
  language: string;
  /** Recently used languages, most recent first (max 5, trimmed, deduped). */
  recent: string[];
  enabledByPaper: Record<number, boolean>;
  /** The one-off PDF "hover a paragraph" hint has been shown. */
  hintSeen: boolean;
  setLanguage: (language: string) => void;
  toggle: (paperId: number) => void;
  markHintSeen: () => void;
  /** The mark the reader should scroll to and flash (see `showMark`). */
  reveal: MarkReveal | null;
  /** Shows a mark made on a translation: turns the paper's translation on
   * (or to the mark's language), asks the reader to scroll to the mark and
   * flash it, and — if that changed anything — toasts so with Turn off /
   * Back to <language>, which restores the previous state. Returns that
   * previous state. With its words known to be gone it is on the original:
   * translation is left as it is (null; also for a mark that is unknown or
   * not on a translation). */
  showMark: (markId: string) => TranslationShown | null;
  /** Asks the reader showing `paperId` to scroll to a mark and flash it,
   * leaving translation as it is (a mark on the paper's own text). */
  requestReveal: (paperId: number, markId: string, opts?: { fallback?: boolean }) => void;
  /** Puts a paper's translation back as it was before `showMark` (its
   * result) — only while the translation is still as `showMark` left it;
   * once the user has changed it since, this does nothing. */
  restore: (prev: TranslationShown) => void;
  /** A reader has taken the request up (it is not dropped as unclaimed). */
  claimReveal: (n: number) => void;
  /** The reader has shown the mark (or given up): the request is done (a
   * reader opened later does not show it again). */
  revealed: (n: number) => void;
}

/** How often a reader looks again for a mark it was asked to show, and how
 * long it waits for the mark's translation to arrive. */
export const REVEAL_EVERY_MS = 150;
export const REVEAL_WAIT_MS = 30_000;
/** A mark on the original whose translation is on its way waits this long
 * for it before it is flashed there: its words may be back. */
export const REVEAL_SETTLE_MS = 1500;

/** Why a mark asked to be shown is not shown in its translated words:
 * `original`, they are gone and the original is marked instead; `changed`,
 * they are gone and its paragraph can't be marked. */
export type UnshownReason = "original" | "unavailable" | "changed" | "timeout";

/** The notice for a mark whose words are gone, wherever it is said. */
export const shownOnOriginal = (t: TFunction) =>
  t("notes:marks.trOnOriginal", "The translation has changed. Shown on the whole original paragraph for now.");

/** Says why a mark asked to be shown isn't shown in its translated words.
 * When showing this mark turned translation on, its one message says both
 * and keeps the way back. */
export function explainUnshown(markId: string, reason: UnshownReason): void {
  const t = i18n.t.bind(i18n) as TFunction;
  const message =
    reason === "original"
      ? shownOnOriginal(t)
      : reason === "unavailable"
        ? t("notes:marks.trUnavailable", "This paragraph's translation isn't available, so the mark can't be shown in it")
        : reason === "changed"
          ? t("notes:marks.trChanged", "The translation changed since you marked it")
          : t("notes:marks.trTimeout", "The translation didn't arrive in time to show this mark");
  if (reason === "original" && pending?.markId === markId && isShown(useTranslationStore.getState(), pending.set)) {
    toast(message, { ...pending.toast, description: pending.message });
    return;
  }
  unshown = true;
  toast(message, { id: UNSHOWN_TOAST });
}

/** A request no reader takes up within this long is dropped: its paper
 * isn't open (and a reader opened much later must not jump to it). */
export const REVEAL_TTL_MS = 10_000;
/** The one "Translation turned on" toast: a newer one replaces it. */
const SHOW_MARK_TOAST = "tr-show-mark";
/** The one "why it isn't shown in its words" toast; opening another mark
 * takes it away. */
const UNSHOWN_TOAST = "tr-unshown";
let unshown = false;
function dropUnshown(): void {
  if (unshown) toast.dismiss(UNSHOWN_TOAST);
  unshown = false;
}

let revealCount = 0;
const claimed = new Set<number>();
/** What the open toast's way back restores, and the state `showMark` set
 * (the way back acts only while the translation is still that). */
let pending: {
  prev: TranslationShown;
  set: TranslationShown;
  markId: string;
  message: string;
  toast: { id: string; action: { label: string; onClick: () => void } };
} | null = null;

const isShown = (
  s: { language: string; enabledByPaper: Record<number, boolean> },
  shown: TranslationShown,
) => !!s.enabledByPaper[shown.paperId] === shown.enabled && s.language === shown.language;

/** The user changed the translation themselves: the toast's way back is stale. */
function dropPending(): void {
  if (!pending) return;
  pending = null;
  toast.dismiss(SHOW_MARK_TOAST);
}

const withRecent = (recent: unknown, l: string) =>
  [l, ...(Array.isArray(recent) ? (recent as string[]) : []).filter((r) => r !== l)].slice(0, MAX_RECENT);

/** The paper and mark of an id, from the loaded marks. */
function findMark(markId: string) {
  for (const [pid, list] of Object.entries(useMarksStore.getState().marksByPaper)) {
    const m = list.find((x) => x.id === markId);
    if (m) return { paperId: Number(pid), mark: m };
  }
  return null;
}

export const useTranslationStore = create<TranslationState>()(
  persist(
    (set, get) => ({
      language: defaultLanguage(),
      recent: [],
      enabledByPaper: {},
      hintSeen: false,
      setLanguage: (language) => {
        const l = language.trim();
        if (!l) return;
        dropPending();
        set((s) => ({ language: l, recent: withRecent(s.recent, l) }));
      },
      toggle: (paperId) => {
        dropPending();
        set((s) => ({
          enabledByPaper: {
            ...s.enabledByPaper,
            [paperId]: !s.enabledByPaper[paperId],
          },
        }));
      },
      markHintSeen: () => set({ hintSeen: true }),
      reveal: null,
      showMark: (markId) => {
        const found = findMark(markId);
        const lang = found?.mark.lang;
        if (!found || !lang) return null;
        const { paperId } = found;
        if (wordsGone(found.mark)) {
          get().requestReveal(paperId, markId);
          return null;
        }
        dropUnshown();
        const s = get();
        const now: TranslationShown = { paperId, enabled: !!s.enabledByPaper[paperId], language: s.language };
        // A second request while the first's toast still holds: its way back
        // is still the state before the first.
        const prev = pending && pending.set.paperId === paperId && isShown(s, pending.set) ? pending.prev : now;
        revealCount += 1;
        const n = revealCount;
        set({
          language: lang,
          recent: withRecent(s.recent, lang),
          enabledByPaper: { ...s.enabledByPaper, [paperId]: true },
          reveal: { paperId, markId, n },
        });
        setTimeout(() => {
          if (!claimed.has(n) && get().reveal?.n === n) set({ reveal: null });
        }, REVEAL_TTL_MS);
        if (prev.enabled && prev.language === lang) {
          dropPending();
          return now;
        }
        // Nothing changes silently: say so, with the way back.
        const t = i18n.t.bind(i18n) as TFunction;
        pending = {
          prev,
          set: { paperId, enabled: true, language: lang },
          markId,
          message: t("notes:marks.trTurnedOn", {
            defaultValue: "Translation turned on ({{lang}}) to show this mark",
            lang: langShort(lang),
          }),
          toast: {
            id: SHOW_MARK_TOAST,
            action: {
              label: prev.enabled
                ? t("notes:marks.trBackTo", { defaultValue: "Back to {{lang}}", lang: langShort(prev.language) })
                : t("notes:marks.trTurnOff", "Turn off"),
              onClick: () => get().restore(prev),
            },
          },
        };
        // No description: one the toast has from before would stay.
        toast(pending.message, { ...pending.toast, description: undefined });
        return prev;
      },
      requestReveal: (paperId, markId, opts) => {
        dropUnshown();
        revealCount += 1;
        const n = revealCount;
        set({ reveal: { paperId, markId, n, fallback: opts?.fallback } });
        setTimeout(() => {
          if (!claimed.has(n) && get().reveal?.n === n) set({ reveal: null });
        }, REVEAL_TTL_MS);
      },
      claimReveal: (n) => {
        claimed.add(n);
      },
      revealed: (n) => {
        claimed.delete(n);
        set((s) => (s.reveal?.n === n ? { reveal: null } : s));
      },
      restore: (prev) => {
        if (!pending || pending.prev !== prev || !isShown(get(), pending.set)) return;
        pending = null;
        set((s) => ({
          language: prev.language,
          enabledByPaper: { ...s.enabledByPaper, [prev.paperId]: prev.enabled },
        }));
      },
    }),
    {
      name: "paperhub-translation-v1",
      storage: createJSONStorage(() => safeStorage),
      partialize: (s) => ({
        language: s.language,
        recent: s.recent,
        enabledByPaper: s.enabledByPaper,
        hintSeen: s.hintSeen,
      }),
    },
  ),
);
