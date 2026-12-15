import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { IconClose } from './icons.tsx';

/** Bottom sheet on phones, centered panel on wide screens. */
export function Sheet({ title, onClose, children, wide, footer }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean; footer?: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const trigger = document.activeElement;
    ref.current?.focus();
    return () => {
      if (trigger instanceof HTMLElement) trigger.focus({ preventScroll: true });
    };
  }, []);
  // A sheet can open from the TV bar while a title is open, or over another sheet.
  return createPortal(
    <div className="sheet-backdrop" onClick={onClose}>
      <div
        ref={ref}
        className={`sheet${wide ? ' sheet-wide' : ''}`}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.stopPropagation();
            onClose();
          }
          if (e.key !== 'Tab') return;
          const controls = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('button, input, select, textarea, a[href], [tabindex]'))
            .filter((el) => el.tabIndex >= 0 && !el.matches(':disabled') && el.getClientRects().length);
          const first = controls[0];
          const last = controls.at(-1);
          if (e.shiftKey && (e.target === first || e.target === e.currentTarget)) {
            e.preventDefault();
            last?.focus();
          } else if (!e.shiftKey && e.target === last) {
            e.preventDefault();
            first?.focus();
          }
        }}
      >
        <header className="sheet-head">
          <h2>{title}</h2>
          <button className="icon-btn" onClick={onClose} aria-label="Close">
            <IconClose />
          </button>
        </header>
        <div className="sheet-body">{children}</div>
        {footer && <div className="sheet-footer">{footer}</div>}
      </div>
    </div>,
    document.body,
  );
}
