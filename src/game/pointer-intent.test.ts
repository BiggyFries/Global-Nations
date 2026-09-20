import { expect, it } from "vitest";
import { PointerIntent } from "./pointer-intent";

it.each([0, 2])("accepts one genuine button %s click only", (button) => {
  const pointer = new PointerIntent();
  pointer.down(1, button, 10, 20);
  expect(pointer.up(1, button, 12, 21)).toBe(true);
  expect(pointer.up(1, button, 12, 21)).toBe(false);
});
it("rejects out-and-back drags, mismatched buttons, and cancelled gestures", () => {
  const pointer = new PointerIntent();
  pointer.down(1, 0, 10, 20); pointer.move(1, 60, 20); pointer.move(1, 10, 20);
  expect(pointer.up(1, 0, 10, 20)).toBe(false);
  pointer.down(1, 0, 10, 20);
  expect(pointer.up(1, 2, 10, 20)).toBe(false);
  pointer.down(1, 2, 10, 20); pointer.cancel();
  expect(pointer.up(1, 2, 10, 20)).toBe(false);
});
