import React, { useMemo, useState } from 'react';
import type { SchemaSnapshot } from '@shared/db/types';
import { formatBytes, formatNumber } from '../utils/format';
import {
  IconChevronDown,
  IconChevronRight,
  IconEye,
  IconKey,
  IconSearch,
  IconTable,
  IconZap
} from './Icons';

interface SidebarProps {
  schema: SchemaSnapshot;
  selectedObject: string | null;
  onSelectObject: (name: string) => void;
}

export const Sidebar: React.FC<SidebarProps> = ({ schema, selectedObject, onSelectObject }) => {
  const [filter, setFilter] = useState('');
  const [openSections, setOpenSections] = useState({
    tables: true,
    views: true,
    indexes: false,
    triggers: false
  });

  const q = filter.trim().toLowerCase();

  const tables = useMemo(
    () => schema.tables.filter((t) => !q || t.name.toLowerCase().includes(q)),
    [schema.tables, q]
  );
  const views = useMemo(
    () => schema.views.filter((v) => !q || v.name.toLowerCase().includes(q)),
    [schema.views, q]
  );
  const indexes = useMemo(
    () =>
      schema.indexes.filter(
        (i) => !q || i.name.toLowerCase().includes(q) || i.tableName.toLowerCase().includes(q)
      ),
    [schema.indexes, q]
  );
  const triggers = useMemo(
    () =>
      schema.triggers.filter(
        (tr) => !q || tr.name.toLowerCase().includes(q) || tr.tableName.toLowerCase().includes(q)
      ),
    [schema.triggers, q]
  );

  const toggle = (key: keyof typeof openSections) =>
    setOpenSections((prev) => ({ ...prev, [key]: !prev[key] }));

  const meta = schema.metadata;

  return (
    <aside className="sidebar" aria-label="Schema">
      <div className="sidebar-search">
        <div className="search-input-wrap">
          <IconSearch />
          <input
            type="text"
            className="input"
            placeholder="Filter schema objects..."
            aria-label="Filter schema objects"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          />
        </div>
      </div>

      <div className="sidebar-scroll">
        {/* Tables */}
        <button
          type="button"
          className="sidebar-section-header"
          aria-expanded={openSections.tables}
          onClick={() => toggle('tables')}
        >
          <span className="sidebar-section-label">
            {openSections.tables ? <IconChevronDown /> : <IconChevronRight />}
            Tables
          </span>
          <span>{tables.length}</span>
        </button>
        {openSections.tables &&
          (tables.length > 0 ? (
            tables.map((t) => (
              <button
                key={t.name}
                type="button"
                className={`sidebar-item ${selectedObject === t.name ? 'active' : ''}`}
                aria-current={selectedObject === t.name ? 'true' : undefined}
                onClick={() => onSelectObject(t.name)}
                title={`${t.name} (${t.columns.length} cols${t.foreignKeys.length ? `, ${t.foreignKeys.length} FKs` : ''})`}
              >
                <span className="sidebar-item-name">
                  <IconTable />
                  <span>{t.name}</span>
                </span>
                <span className="sidebar-item-count">
                  {t.rowCount !== null ? formatNumber(t.rowCount) : 'virt'}
                </span>
              </button>
            ))
          ) : (
            <div style={{ padding: '4px 18px', fontSize: 11, color: 'var(--fg-muted)' }}>
              No matching tables
            </div>
          ))}

        {/* Views */}
        {(views.length > 0 || schema.views.length > 0) && (
          <>
            <button
              type="button"
              className="sidebar-section-header"
              aria-expanded={openSections.views}
          onClick={() => toggle('views')}
              style={{ marginTop: 6 }}
            >
              <span className="sidebar-section-label">
                {openSections.views ? <IconChevronDown /> : <IconChevronRight />}
                Views
              </span>
              <span>{views.length}</span>
            </button>
            {openSections.views &&
              views.map((v) => (
                <button
                  key={v.name}
                  type="button"
                  className={`sidebar-item ${selectedObject === v.name ? 'active' : ''}`}
                aria-current={selectedObject === v.name ? 'true' : undefined}
                  onClick={() => onSelectObject(v.name)}
                  title={`View: ${v.name} (${v.columns.length} cols)`}
                >
                  <span className="sidebar-item-name">
                    <IconEye />
                    <span>{v.name}</span>
                  </span>
                  <span className="sidebar-item-count">view</span>
                </button>
              ))}
          </>
        )}

        {/* Indexes */}
        {schema.indexes.length > 0 && (
          <>
            <button
              type="button"
              className="sidebar-section-header"
              aria-expanded={openSections.indexes}
          onClick={() => toggle('indexes')}
              style={{ marginTop: 6 }}
            >
              <span className="sidebar-section-label">
                {openSections.indexes ? <IconChevronDown /> : <IconChevronRight />}
                Indexes
              </span>
              <span>{indexes.length}</span>
            </button>
            {openSections.indexes &&
              indexes.map((idx) => (
                <button
                  key={idx.name}
                  type="button"
                  className="sidebar-item"
                  onClick={() => onSelectObject(idx.tableName)}
                  title={`${idx.name} on ${idx.tableName} (${idx.columns.join(', ')})`}
                >
                  <span className="sidebar-item-name">
                    <IconKey />
                    <span>{idx.name}</span>
                  </span>
                  {idx.unique && <span className="pill pill-unique">UQ</span>}
                </button>
              ))}
          </>
        )}

        {/* Triggers */}
        {schema.triggers.length > 0 && (
          <>
            <button
              type="button"
              className="sidebar-section-header"
              aria-expanded={openSections.triggers}
          onClick={() => toggle('triggers')}
              style={{ marginTop: 6 }}
            >
              <span className="sidebar-section-label">
                {openSections.triggers ? <IconChevronDown /> : <IconChevronRight />}
                Triggers
              </span>
              <span>{triggers.length}</span>
            </button>
            {openSections.triggers &&
              triggers.map((tr) => (
                <button
                  key={tr.name}
                  type="button"
                  className="sidebar-item"
                  onClick={() => onSelectObject(tr.tableName)}
                  title={`${tr.name} on ${tr.tableName}`}
                >
                  <span className="sidebar-item-name">
                    <IconZap />
                    <span>{tr.name}</span>
                  </span>
                  <span className="sidebar-item-sub">{tr.tableName}</span>
                </button>
              ))}
          </>
        )}
      </div>

      <div className="sidebar-meta">
        <div className="sidebar-meta-item">
          <span>Size</span>
          <span className="sidebar-meta-val">{formatBytes(meta.fileSizeBytes)}</span>
        </div>
        <div className="sidebar-meta-item">
          <span>SQLite</span>
          <span className="sidebar-meta-val">{meta.sqliteVersion}</span>
        </div>
        <div className="sidebar-meta-item">
          <span>Page</span>
          <span className="sidebar-meta-val">{meta.pageSize} B</span>
        </div>
        <div className="sidebar-meta-item">
          <span>Pages</span>
          <span className="sidebar-meta-val">{formatNumber(meta.pageCount)}</span>
        </div>
        <div className="sidebar-meta-item">
          <span>Encoding</span>
          <span className="sidebar-meta-val">{meta.encoding}</span>
        </div>
        <div className="sidebar-meta-item">
          <span>Journal</span>
          <span className="sidebar-meta-val">{meta.journalMode}</span>
        </div>
      </div>
    </aside>
  );
};
