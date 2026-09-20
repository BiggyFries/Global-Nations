/** A drag remains a drag even if the pointer comes back to its starting point. */
export class PointerIntent {
  private press: { id: number; button: number; x: number; y: number; dragged: boolean } | null = null;

  down(id: number, button: number, x: number, y: number): void {
    this.press = { id, button, x, y, dragged: false };
  }

  move(id: number, x: number, y: number): void {
    if (this.press?.id === id && Math.hypot(x - this.press.x, y - this.press.y) > 6) this.press.dragged = true;
  }

  up(id: number, button: number, x: number, y: number): boolean {
    this.move(id, x, y);
    const clicked = this.press?.id === id && this.press.button === button && !this.press.dragged;
    this.cancel();
    return clicked;
  }

  cancel(): void { this.press = null; }
}
