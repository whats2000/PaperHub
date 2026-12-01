/** The yellow notice of a mark whose translated words are gone: it opens and
 * closes with its height. `TranslationKept` is the one for a mark whose
 * original isn't marked either (a reader has looked: not in the paper). */
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { langShort } from "@/components/notes/blocks/markProps";

import { usePresence } from "@/hooks/usePresence";
import { cn } from "@/lib/utils";

const OPEN_MS = 200;

export function TranslationChanged({
  open,
  testId,
  className,
  children,
}: {
  open: boolean;
  testId: string;
  className?: string;
  children: ReactNode;
}) {
  const { mounted } = usePresence(open, OPEN_MS);
  return (
    <div
      data-state={open ? "open" : "closed"}
      inert={!open}
      className="grid grid-rows-[1fr] transition-[grid-template-rows,opacity] duration-200 ease-out data-[state=closed]:grid-rows-[0fr] data-[state=closed]:opacity-0 motion-reduce:transition-none"
    >
      <div className="min-h-0 overflow-hidden">
        {mounted && (
          <div
            data-testid={testId}
            className={cn(
              "flex items-center gap-[5px] rounded-md border border-dashed border-amber-500/60 bg-amber-500/10 px-2 py-1 font-sans text-xs leading-[1.4] text-amber-700 dark:text-amber-300",
              className,
            )}
          >
            <span aria-hidden>文</span>
            <span>{children}</span>
          </div>
        )}
      </div>
    </div>
  );
}

export function TranslationKept({
  lang,
  ...props
}: {
  open: boolean;
  testId: string;
  className?: string;
  lang: string;
}) {
  const { t } = useTranslation();
  return (
    <TranslationChanged {...props}>
      {t("notes:ref.translationKept", {
        defaultValue: "Translation changed: these words are no longer in the {{lang}} translation. Your quote is kept.",
        lang: langShort(lang),
      })}
    </TranslationChanged>
  );
}
