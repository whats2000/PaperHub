/** Where the colour swatches render (ColorMenu.tsx): a box of their own at
 * the page's end. A popover inside the editor's box made every open
 * re-style the whole note (~1 s on a long note). The box carries the
 * editor's colour scheme, for the swatch colours, and is registered as the
 * editor's, so focus in it keeps the formatting bar and the cell handle. */
import { useEffect, useState } from "react";

interface PortalEditor {
  domElement?: HTMLElement | null;
  registerPortalElement?: (el: HTMLElement) => void;
  unregisterPortalElement?: (el: HTMLElement) => void;
}

export function useColorPortal(editor: PortalEditor): HTMLElement {
  const [box] = useState(() => {
    const el = document.createElement("div");
    el.className = "bn-root note-color-portal";
    return el;
  });
  useEffect(() => {
    const root = editor.domElement?.closest<HTMLElement>(".bn-root");
    const sync = () => {
      const scheme = root?.getAttribute("data-color-scheme");
      if (scheme) box.setAttribute("data-color-scheme", scheme);
    };
    sync();
    const mo = root && typeof MutationObserver === "function" ? new MutationObserver(sync) : null;
    if (root) mo?.observe(root, { attributes: true, attributeFilter: ["data-color-scheme"] });
    document.body.appendChild(box);
    editor.registerPortalElement?.(box);
    return () => {
      mo?.disconnect();
      editor.unregisterPortalElement?.(box);
      box.remove();
    };
  }, [editor, box]);
  return box;
}

/** `run` after the next frame is painted (two animation frames). */
export function afterNextFrame(run: () => void): void {
  requestAnimationFrame(() => requestAnimationFrame(run));
}
