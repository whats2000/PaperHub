import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ColorMenu } from "@/components/notes/ColorMenu";

afterEach(() => {
  cleanup();
  document.querySelectorAll("[data-test-anchor]").forEach((a) => a.remove());
});

function mount(props: Partial<Parameters<typeof ColorMenu>[0]> = {}) {
  const anchor = document.createElement("button");
  anchor.setAttribute("data-test-anchor", "");
  document.body.appendChild(anchor);
  const onPick = vi.fn();
  const onClose = vi.fn();
  render(
    <ColorMenu
      open
      anchor={anchor}
      label="Text colour"
      current={null}
      last={null}
      onPick={onPick}
      onClose={onClose}
      {...props}
    />,
  );
  return { anchor, onPick, onClose };
}

const swatches = () => screen.getAllByRole("button").filter((b) => b.hasAttribute("data-swatch"));

describe("the colour menu", () => {
  it("has a row of text colours and a row of backgrounds, default first, no yellow", () => {
    mount();
    const text = screen.getByRole("group", { name: "Text colour" });
    const bg = screen.getByRole("group", { name: "Background" });
    const names = (g: HTMLElement) => [...g.querySelectorAll("[data-swatch]")].map((b) => b.getAttribute("aria-label"));
    expect(names(text)).toEqual([
      "Default text colour", "Gray text", "Brown text", "Orange text", "Green text",
      "Blue text", "Purple text", "Pink text", "Red text",
    ]);
    expect(names(bg)[0]).toBe("No background");
    expect(names(bg)).toHaveLength(9);
    expect(document.body.textContent).not.toMatch(/yellow/i);
  });

  it("rings the current colour, default text when the words have none", () => {
    mount();
    expect(screen.getByRole("button", { name: "Default text colour" })).toHaveAttribute("aria-pressed", "true");
    cleanup();
    mount({ current: { kind: "background", color: "red" } });
    expect(screen.getByRole("button", { name: "Red background" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "Default text colour" })).toHaveAttribute("aria-pressed", "false");
  });

  it("shows the last colour used, with its key", () => {
    mount({ last: { kind: "text", color: "blue" } });
    expect(screen.getByText(/Last used/)).toBeInTheDocument();
    expect(screen.getByText(/Blue text · Ctrl\+Shift\+H/)).toBeInTheDocument();
  });

  it("names the hovered or focused swatch underneath", () => {
    mount();
    const live = document.querySelector("[aria-live]")!;
    fireEvent.mouseEnter(screen.getByRole("button", { name: "Green background" }));
    expect(live.textContent).toBe("Green background");
    act(() => screen.getByRole("button", { name: "Pink text" }).focus());
    expect(live.textContent).toBe("Pink text");
  });

  it("picks with a click, and with arrows and Enter (rows of 9)", () => {
    const { onPick } = mount();
    fireEvent.click(screen.getByRole("button", { name: "Blue text" }));
    expect(onPick).toHaveBeenLastCalledWith("text", "blue");
    const first = screen.getByRole("button", { name: "Default text colour" });
    act(() => first.focus());
    fireEvent.keyDown(first, { key: "ArrowRight" });
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Gray text" }));
    fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Gray background" }));
    fireEvent.keyDown(document.activeElement!, { key: "ArrowLeft" });
    fireEvent.keyDown(document.activeElement!, { key: "ArrowUp" });
    expect(document.activeElement).toBe(first);
    fireEvent.keyDown(first, { key: "ArrowLeft" });
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Red background" }));
    fireEvent.keyDown(document.activeElement!, { key: "Enter" });
    expect(onPick).toHaveBeenLastCalledWith("background", "red");
    expect(swatches().filter((b) => b.tabIndex === 0)).toHaveLength(1);
  });
});

describe("the colour menu while it closes", () => {
  it("keeps the last-used row it opened with (a pick must not grow it as it shrinks)", () => {
    const anchor = document.createElement("button");
    anchor.setAttribute("data-test-anchor", "");
    document.body.appendChild(anchor);
    const props = { anchor, label: "Text colour", current: null, onPick: vi.fn(), onClose: vi.fn() };
    const { rerender } = render(<ColorMenu open last={null} {...props} />);
    expect(screen.queryByText(/Last used/)).toBeNull();
    rerender(<ColorMenu open={false} last={{ kind: "text", color: "blue" }} {...props} />);
    expect(screen.queryByText(/Last used/)).toBeNull();
  });
});
