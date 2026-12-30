'use client';

import { useEffect, useRef, type ReactNode } from 'react';

/**
 * The buttons of a wizard step, kept at the foot of the window however long the form is.
 * globals.css keeps a focused field clear of it.
 */
export function WizardFooter({ children, note, noteId }: { children: ReactNode; note: string; noteId?: string }) {
  const footer = useRef<HTMLDivElement>(null);
  // The browser scrolls a focused control into view, but not the label around a box or a card, and not
  // one it already counts as visible. From the keyboard, the whole of it is brought above the buttons.
  useEffect(() => {
    const clear = (event: FocusEvent) => {
      const target = event.target as HTMLElement;
      // A pointer press is left alone: scrolling then would move what is being pressed.
      if (footer.current?.contains(target) || !target.closest('main') || !target.matches(':focus-visible')) return;
      requestAnimationFrame(() => {
        // Focus may already have moved on; scrolling for the old control would hide the new one.
        if (document.activeElement !== target) return;
        const box = (target.closest('label') ?? target).getBoundingClientRect();
        const top = footer.current?.getBoundingClientRect().top;
        if (top === undefined || box.height >= top) return;
        // The same label can also stick out above the window when the focus moves upwards.
        const by = box.bottom > top ? box.bottom - top + 8 : Math.min(0, box.top - 8);
        if (by) window.scrollBy(0, by);
      });
    };
    document.addEventListener('focusin', clear);
    return () => document.removeEventListener('focusin', clear);
  }, []);
  return (
    <div ref={footer} data-wizard-footer className="sticky bottom-0 z-10 -mx-1 space-y-1 border-t border-line bg-canvas px-1 py-2">
      <div className="flex flex-wrap items-center gap-2">{children}</div>
      <p id={noteId} className="text-xs text-muted sm:text-sm">
        {note}
      </p>
    </div>
  );
}
