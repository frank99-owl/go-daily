import { render, screen, fireEvent } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { computeBoardGeometry, GoBoard } from "@/components/GoBoard";

describe("GoBoard", () => {
  it("renders canvas with aria-label", () => {
    render(<GoBoard size={9} stones={[{ x: 3, y: 3, color: "black" }]} toPlay="white" />);
    const canvas = screen.getByRole("img");
    expect(canvas).toHaveAttribute("aria-label", "Go board, 9 by 9");
  });

  it("calls onPlay with correct coordinate on click", () => {
    const onPlay = vi.fn();
    const { container } = render(<GoBoard size={9} stones={[]} toPlay="black" onPlay={onPlay} />);

    const canvas = container.querySelector("canvas");
    expect(canvas).not.toBeNull();

    // Mock getBoundingClientRect so pickCoord can calculate coordinates
    const rect = { left: 0, top: 0, width: 520, height: 520 };
    canvas!.getBoundingClientRect = () => rect as DOMRect;

    // Click near the center of the canvas
    fireEvent.pointerDown(canvas!, {
      clientX: 260,
      clientY: 260,
    });

    // Should have called onPlay with some coordinate (exact value depends on padding math)
    expect(onPlay).toHaveBeenCalledTimes(1);
    const call = onPlay.mock.calls[0][0] as { x: number; y: number };
    expect(call).toHaveProperty("x");
    expect(call).toHaveProperty("y");
    expect(Number.isInteger(call.x)).toBe(true);
    expect(Number.isInteger(call.y)).toBe(true);
    expect(call.x).toBeGreaterThanOrEqual(0);
    expect(call.x).toBeLessThan(9);
    expect(call.y).toBeGreaterThanOrEqual(0);
    expect(call.y).toBeLessThan(9);
  });

  it("places on touch only when the tap ends near where it started", () => {
    const onPlay = vi.fn();
    const { container } = render(<GoBoard size={9} stones={[]} toPlay="black" onPlay={onPlay} />);
    const canvas = container.querySelector("canvas")!;
    canvas.getBoundingClientRect = () => ({ left: 0, top: 0, width: 520, height: 520 }) as DOMRect;

    // Touch down alone must not place (a scroll may follow).
    fireEvent.pointerDown(canvas, {
      pointerId: 1,
      pointerType: "touch",
      clientX: 260,
      clientY: 260,
    });
    expect(onPlay).not.toHaveBeenCalled();

    // Lifting within the tap slop places the stone.
    fireEvent.pointerUp(canvas, {
      pointerId: 1,
      pointerType: "touch",
      clientX: 263,
      clientY: 258,
    });
    expect(onPlay).toHaveBeenCalledTimes(1);
  });

  it("does not place when a touch moves too far or is cancelled by scrolling", () => {
    const onPlay = vi.fn();
    const { container } = render(<GoBoard size={9} stones={[]} toPlay="black" onPlay={onPlay} />);
    const canvas = container.querySelector("canvas")!;
    canvas.getBoundingClientRect = () => ({ left: 0, top: 0, width: 520, height: 520 }) as DOMRect;

    // Drag beyond the slop: no placement.
    fireEvent.pointerDown(canvas, {
      pointerId: 1,
      pointerType: "touch",
      clientX: 260,
      clientY: 260,
    });
    fireEvent.pointerUp(canvas, {
      pointerId: 1,
      pointerType: "touch",
      clientX: 260,
      clientY: 340,
    });
    expect(onPlay).not.toHaveBeenCalled();

    // Browser takes over for scrolling (pointercancel): no placement either.
    fireEvent.pointerDown(canvas, {
      pointerId: 2,
      pointerType: "touch",
      clientX: 260,
      clientY: 260,
    });
    fireEvent.pointerCancel(canvas, { pointerId: 2, pointerType: "touch" });
    fireEvent.pointerUp(canvas, {
      pointerId: 2,
      pointerType: "touch",
      clientX: 260,
      clientY: 260,
    });
    expect(onPlay).not.toHaveBeenCalled();
  });

  it("does not call onPlay when disabled", () => {
    const onPlay = vi.fn();
    const { container } = render(
      <GoBoard size={9} stones={[]} toPlay="black" onPlay={onPlay} disabled />,
    );

    const canvas = container.querySelector("canvas");
    expect(canvas).not.toBeNull();

    const rect = { left: 0, top: 0, width: 520, height: 520 };
    canvas!.getBoundingClientRect = () => rect as DOMRect;

    fireEvent.pointerDown(canvas!, { clientX: 260, clientY: 260 });
    expect(onPlay).not.toHaveBeenCalled();
  });

  it("supports keyboard confirmation when enabled", () => {
    const onPlay = vi.fn();
    const { container } = render(
      <GoBoard size={9} stones={[]} toPlay="black" onPlay={onPlay} keyboardEnabled />,
    );

    const wrapper = container.querySelector('[tabindex="0"]') as HTMLDivElement | null;
    expect(wrapper).not.toBeNull();

    fireEvent.keyDown(wrapper!, { key: "Enter" });
    expect(onPlay).toHaveBeenCalledTimes(1);
  });

  it("keeps absolute coordinates for pointer and keyboard moves in the opposite corner", () => {
    const onPlay = vi.fn();
    const { container } = render(
      <GoBoard
        size={19}
        view={{ xMin: 13, xMax: 19, yMin: 13, yMax: 19 }}
        stones={[]}
        toPlay="black"
        onPlay={onPlay}
        keyboardEnabled
      />,
    );
    const board = screen.getByRole("group");
    const canvas = container.querySelector("canvas")!;
    canvas.getBoundingClientRect = () =>
      ({ left: 12, top: 20, width: 350, height: 350 }) as DOMRect;
    fireEvent.pointerDown(canvas, { clientX: 187, clientY: 195, button: 2 });
    expect(onPlay).not.toHaveBeenCalled();
    fireEvent.pointerDown(canvas, { clientX: 187, clientY: 195, button: 0 });
    expect(onPlay).toHaveBeenCalledWith({ x: 16, y: 16 });
    fireEvent.keyDown(board, { key: "ArrowRight", ctrlKey: true });
    fireEvent.keyDown(board, { key: "ArrowUp" });
    fireEvent.keyDown(board, { key: "Enter" });
    expect(onPlay).toHaveBeenLastCalledWith({ x: 16, y: 15 });
    for (let i = 0; i < 6; i++) fireEvent.keyDown(board, { key: "ArrowLeft" });
    fireEvent.keyDown(board, { key: "Enter" });
    expect(onPlay).toHaveBeenLastCalledWith({ x: 13, y: 15 });
  });

  it("keeps cropped edge stones inside the canvas", () => {
    const { pad, step } = computeBoardGeometry(520, 7);
    const stoneR = step * 0.46;

    expect(pad).toBeGreaterThan(stoneR);
    expect(520 - pad).toBeLessThan(520 - stoneR);
  });

  it("renders highlight markers without error when coordinate matches existing stone", () => {
    expect(() => {
      render(
        <GoBoard
          size={19}
          stones={[{ x: 3, y: 3, color: "white" }]}
          toPlay="black"
          highlight={[{ x: 3, y: 3 }]}
        />,
      );
    }).not.toThrow();
  });
});
