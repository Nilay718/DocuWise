import React, { useEffect, useId, useRef } from 'react';
import { X } from 'lucide-react';

const Modal = ({ isOpen, onClose, title, children, footer, size = 'md' }) => {
  const titleId = useId();
  const dialogRef = useRef(null);
  const previousFocusRef = useRef(null);

  useEffect(() => {
    if (typeof document === 'undefined') return undefined;
    if (isOpen) {
      previousFocusRef.current = document.activeElement;
      document.body.style.overflow = 'hidden';
      const handleKeyDown = (e) => {
        if (e.key === 'Escape') {
          onClose?.();
        }
      };
      document.addEventListener('keydown', handleKeyDown);
      requestAnimationFrame(() => {
        const target = dialogRef.current;
        if (target && typeof target.focus === 'function') {
          target.focus();
        }
      });
      return () => {
        document.body.style.overflow = 'unset';
        document.removeEventListener('keydown', handleKeyDown);
        const prev = previousFocusRef.current;
        if (prev && typeof prev.focus === 'function') {
          prev.focus();
        }
      };
    }
    document.body.style.overflow = 'unset';
    return () => {
      document.body.style.overflow = 'unset';
    };
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const sizes = {
    sm: 'max-w-md',
    md: 'max-w-lg',
    lg: 'max-w-2xl',
  };

  return (
    <div className="fixed inset-0 z-50 overflow-y-auto">
      <div className="flex min-h-screen items-center justify-center p-4 text-center sm:p-0">
        <div
          className="fixed inset-0 bg-[#1F1B16]/45 dark:bg-black/65 transition-opacity duration-150"
          onClick={onClose}
          aria-hidden="true"
        />

        <div
          ref={dialogRef}
          role="dialog"
          aria-modal="true"
          aria-labelledby={titleId}
          tabIndex={-1}
          className={`relative transform overflow-hidden rounded-2xl bg-[#FDFBF7] dark:bg-[#161D27] border border-[#1F1B16]/12 dark:border-[#E6EBF2]/12 text-left shadow-[0_8px_24px_rgba(31,27,22,0.12)] dark:shadow-[0_12px_32px_rgba(0,0,0,0.45)] sm:my-8 w-full ${sizes[size] || sizes.md} animate-slideUp focus:outline-none`}
          onClick={(e) => e.stopPropagation()}
        >
          <div className="flex items-center justify-between border-b border-[#1F1B16]/8 dark:border-[#E6EBF2]/10 px-6 py-4">
            <h3 id={titleId} className="text-base font-medium text-[#1F1B16] dark:text-[#E8EDF4]">{title}</h3>
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg p-1.5 hover:bg-[#EFE9DF] dark:hover:bg-[#1C2533] text-[#7B7266] hover:text-[#1F1B16] dark:text-[#7D8A9C] dark:hover:text-[#E8EDF4] transition-colors duration-150"
              aria-label="Close modal"
            >
              <X className="h-4 w-4" strokeWidth={1.5} />
            </button>
          </div>

          <div className="px-6 py-5">
            {children}
          </div>

          {footer && (
            <div className="bg-[#F7F4EE] dark:bg-[#1C2533] px-6 py-4 border-t border-[#1F1B16]/8 dark:border-[#E6EBF2]/10 flex justify-end gap-3">
              {footer}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export default Modal;
