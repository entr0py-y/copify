'use client';

import { useEffect, type RefObject } from 'react';

const GAP_PX = 16; // space between the anchor and the top of the keyboard
const KEYBOARD_MIN_PX = 120; // smaller viewport changes are browser bars, not a keyboard

/**
 * On phones, while an input inside `anchorRef` has focus and the on-screen
 * keyboard is open, slides the surrounding `.card` up so the anchor sits
 * just above the keyboard. Slides back when the keyboard closes.
 * While docked, <html> carries the `kbd-open` class (the page behind the
 * card is blurred).
 */
export function useKeyboardDock(anchorRef: RefObject<HTMLElement | null>, enabled: boolean) {
  useEffect(() => {
    const vv = window.visualViewport;
    const anchor = anchorRef.current;
    const card = anchor?.closest<HTMLElement>('.card');
    if (!enabled || !vv || !anchor || !card) return;

    // Tallest visible height seen so far: the height with the keyboard closed.
    let fullHeight = Math.max(window.innerHeight, vv.height);
    let offset = 0;
    let frame = 0;

    const update = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        fullHeight = Math.max(fullHeight, vv.height);
        const keyboardOpen = fullHeight - vv.height > KEYBOARD_MIN_PX;
        const focused = anchor.contains(document.activeElement);

        if (keyboardOpen && focused) {
          // Bottom of the visible area, in the same coordinates as getBoundingClientRect.
          const visibleBottom = vv.offsetTop + vv.height - GAP_PX;
          offset = Math.min(0, offset + visibleBottom - anchor.getBoundingClientRect().bottom);
        } else {
          offset = 0;
        }
        card.style.transform = offset ? `translateY(${Math.round(offset)}px)` : '';
        document.documentElement.classList.toggle('kbd-open', keyboardOpen && focused);
      });
    };

    vv.addEventListener('resize', update);
    vv.addEventListener('scroll', update);
    document.addEventListener('focusin', update);
    document.addEventListener('focusout', update);
    update();

    return () => {
      cancelAnimationFrame(frame);
      vv.removeEventListener('resize', update);
      vv.removeEventListener('scroll', update);
      document.removeEventListener('focusin', update);
      document.removeEventListener('focusout', update);
      card.style.transform = '';
      document.documentElement.classList.remove('kbd-open');
    };
  }, [anchorRef, enabled]);
}
