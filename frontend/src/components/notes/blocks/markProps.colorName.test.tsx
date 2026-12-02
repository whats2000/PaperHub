import { renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import i18n from "@/lib/i18n";
import { useNotesStore } from "@/store/notes";

import { useColorName } from "./markProps";

afterEach(async () => {
  useNotesStore.setState({ colorNames: {} });
  await i18n.changeLanguage("en");
});

describe("useColorName", () => {
  it("a stored name equal to the English default is said in the user's language; a name of their own is kept", async () => {
    await i18n.changeLanguage("zh-TW");
    useNotesStore.setState({ colorNames: { green: "Key result", blue: "My method" } });
    expect(renderHook(() => useColorName("green")).result.current).toBe(i18n.t("notes:color.green"));
    expect(renderHook(() => useColorName("green")).result.current).not.toBe("Key result");
    expect(renderHook(() => useColorName("blue")).result.current).toBe("My method");
  });
});
