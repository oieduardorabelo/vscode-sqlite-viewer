import React, { useEffect, useRef, useState } from 'react';
import { EXPORT_FORMATS } from '@shared/db/exportFormats';
import type { ExportFormat } from '@shared/db/types';
import { IconChevronDown, IconDownload } from './Icons';

interface ExportMenuProps {
  onExport: (format: ExportFormat) => void | Promise<void>;
  disabled?: boolean;
  label?: string;
}

export const ExportMenu: React.FC<ExportMenuProps> = ({
  onExport,
  disabled = false,
  label = 'Export'
}) => {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDocClick = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, [open]);

  useEffect(() => {
    if (open) menuRef.current?.querySelector('button')?.focus();
  }, [open]);

  const handleMenuKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Tab') setOpen(false);
    if (e.key === 'Escape') {
      // Esc also closes the Cell Inspector
      e.stopPropagation();
      setOpen(false);
      buttonRef.current?.focus();
    }
    const step = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0;
    if (step === 0) return;
    e.preventDefault();
    const items = [...(menuRef.current?.querySelectorAll('button') ?? [])];
    const index = items.indexOf(document.activeElement as HTMLButtonElement);
    items[(index + step + items.length) % items.length].focus();
  };

  const handleSelect = (format: ExportFormat) => {
    setOpen(false);
    buttonRef.current?.focus();
    void onExport(format);
  };

  return (
    <div className="dropdown" ref={ref}>
      <button
        type="button"
        className="btn"
        disabled={disabled}
        ref={buttonRef}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        title="Export current data"
      >
        <IconDownload />
        <span>{label}</span>
        <IconChevronDown />
      </button>
      {open && (
        <div className="dropdown-menu" role="menu" aria-label="Export format" ref={menuRef} onKeyDown={handleMenuKeyDown}>
          {(Object.keys(EXPORT_FORMATS) as ExportFormat[]).map((format) => (
            <button
              key={format}
              type="button"
              className="dropdown-item"
              role="menuitem"
              onClick={() => handleSelect(format)}
            >
              <span>Export as {EXPORT_FORMATS[format].label}</span>
              <span className="pill pill-muted">.{format}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
};
