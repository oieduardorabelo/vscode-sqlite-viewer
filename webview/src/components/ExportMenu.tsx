import React, { useEffect, useRef, useState } from 'react';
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

  const handleSelect = (format: ExportFormat) => {
    setOpen(false);
    void onExport(format);
  };

  return (
    <div className="dropdown" ref={ref}>
      <button
        type="button"
        className="btn"
        disabled={disabled}
        onClick={() => setOpen((v) => !v)}
        title="Export current data"
      >
        <IconDownload />
        <span>{label}</span>
        <IconChevronDown />
      </button>
      {open && (
        <div className="dropdown-menu">
          <button type="button" className="dropdown-item" onClick={() => handleSelect('csv')}>
            <span>Export as CSV</span>
            <span className="pill pill-muted">.csv</span>
          </button>
          <button type="button" className="dropdown-item" onClick={() => handleSelect('json')}>
            <span>Export as JSON</span>
            <span className="pill pill-muted">.json</span>
          </button>
        </div>
      )}
    </div>
  );
};
