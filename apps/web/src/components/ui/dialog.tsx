'use client';

import { useEffect, useId, useRef, type ReactNode } from 'react';

/** Native modal dialog: the browser traps focus and closes it on Escape. */
const placements = {
  center: 'm-auto w-[min(28rem,calc(100vw-2rem))] rounded-card',
  left: 'm-0 h-dvh max-h-dvh w-[min(18rem,85vw)] overflow-y-auto',
  right: 'my-0 mr-0 ml-auto h-dvh max-h-dvh w-[min(28rem,100vw)] overflow-y-auto',
} as const;

export function Dialog({
  open,
  title,
  onClose,
  children,
  placement = 'center',
}: {
  open: boolean;
  title: string;
  onClose: () => void;
  children: ReactNode;
  placement?: keyof typeof placements;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();

  useEffect(() => {
    const dialog = ref.current;
    if (!open || !dialog) return;
    const opener = document.activeElement as HTMLElement | null;
    dialog.showModal();
    return () => {
      dialog.close();
      opener?.focus();
    };
  }, [open]);

  if (!open) return null;
  return (
    <dialog
      ref={ref}
      aria-labelledby={id}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      className={`space-y-3 border border-line bg-surface p-5 text-fg shadow-xl ${placements[placement]}`}
    >
      <h2 id={id} className="text-lg font-semibold">
        {title}
      </h2>
      {children}
    </dialog>
  );
}
