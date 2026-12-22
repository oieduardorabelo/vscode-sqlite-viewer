import React, { useEffect, useState } from 'react';
import { describeForeignKeyJump, type ForeignKeyJump } from '@shared/db/foreignKeys';
import { buildSelectSql, cellToFilterValue } from '@shared/db/sqlUtils';
import type { CellDetailRequest, CellDetailResponse, CellValue } from '@shared/db/types';
import { isBigIntCell, isBlobCell, isTruncatedTextCell } from '@shared/db/types';
import {
  formatBytes,
  formatCount,
  formatNumber,
  looksLikeUrl,
  tryPrettyJson
} from '../utils/format';
import { copyRow, type GridRow, type RowCopyFormat } from '../utils/copyRow';
import { host } from '../vscode';
import { IconCode, IconCopy, IconX } from './Icons';

export interface InspectedCell {
  key: string;
  column: string;
  rowLabel: string;
  preview: CellValue;
  request: CellDetailRequest;
  fkJump?: ForeignKeyJump | null;
  row?: GridRow;
}

interface CellInspectorProps {
  cell: InspectedCell;
  onClose: () => void;
  onJumpToForeignKey: (jump: ForeignKeyJump, row: GridRow) => Promise<void>;
  onOpenInSql: (sql: string) => void;
}

function maybeEpochDate(num: number): string | null {
  if (!Number.isInteger(num)) return null;
  // Unix seconds between 2000-01-01 and 2100-01-01
  if (num >= 946684800 && num <= 4102444800) {
    return new Date(num * 1000).toISOString();
  }
  // Unix milliseconds between 2000-01-01 and 2100-01-01
  if (num >= 946684800000 && num <= 4102444800000) {
    return new Date(num).toISOString();
  }
  return null;
}

export const CellInspector: React.FC<CellInspectorProps> = ({
  cell,
  onClose,
  onJumpToForeignKey,
  onOpenInSql
}) => {
  const needsFetch = isBlobCell(cell.preview) || isTruncatedTextCell(cell.preview);
  const [detail, setDetail] = useState<CellDetailResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<'pretty' | 'raw'>('pretty');

  useEffect(() => {
    setError(null);
    setViewMode('pretty');
    if (!needsFetch) {
      if (cell.preview === null) {
        setDetail({ kind: 'null', truncated: false });
      } else if (typeof cell.preview === 'number') {
        setDetail({ kind: 'number', number: cell.preview, truncated: false });
      } else if (isBigIntCell(cell.preview)) {
        setDetail({ kind: 'bigint', text: cell.preview.digits, truncated: false });
      } else if (typeof cell.preview === 'string') {
        setDetail({
          kind: 'text',
          text: cell.preview,
          truncated: false,
          totalLength: cell.preview.length
        });
      }
      setLoading(false);
      return;
    }

    let cancelled = false;
    setDetail(null);
    setLoading(true);
    host
      .getCellDetail(cell.request)
      .then((res) => {
        if (!cancelled) setDetail(res);
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [cell.key]);

  const { fkJump, row, preview } = cell;

  const showError = (err: unknown) => setError(err instanceof Error ? err.message : String(err));

  const handleCopyRow = (format: RowCopyFormat) => {
    if (row) copyRow(row, format).catch(showError);
  };

  const filterValue = cellToFilterValue(preview);
  const canQueryValue = preview === null || filterValue !== null;
  const openValueInSql = () => {
    if (!row || !canQueryValue) return;
    onOpenInSql(
      buildSelectSql(row.request.table, row.columns, {
        filters: [
          filterValue === null
            ? { id: 'cell', column: cell.column, op: 'is_null', value: '' }
            : { id: 'cell', column: cell.column, op: 'equals', value: filterValue }
        ]
      })
    );
  };

  const copyValue = () => {
    if (!detail) return;
    if (detail.kind === 'null') host.copyText('NULL', 'NULL');
    else if (detail.kind === 'number') host.copyText(String(detail.number), cell.column);
    else if (detail.kind === 'text' || detail.kind === 'bigint') host.copyText(detail.text ?? '', cell.column);
    else if (detail.kind === 'blob') host.copyText(detail.hex ?? '', `${cell.column} hex`);
  };

  const prettyJson = detail?.kind === 'text' && detail.text ? tryPrettyJson(detail.text) : null;
  const epochIso = detail?.kind === 'number' && detail.number !== undefined ? maybeEpochDate(detail.number) : null;
  const isUrl = detail?.kind === 'text' && detail.text ? looksLikeUrl(detail.text) : false;

  return (
    <aside className="inspector" aria-label={`Cell Inspector: ${cell.column}`}>
      <div className="inspector-header">
        <div style={{ minWidth: 0 }}>
          <div style={{ fontWeight: 600, fontSize: 12.5, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {cell.column}
          </div>
          <div className="meta-text">{cell.rowLabel}</div>
        </div>
        <div style={{ display: 'flex', gap: 4 }}>
          <button type="button" className="btn btn-icon btn-sm" onClick={copyValue} title="Copy value" aria-label="Copy value">
            <IconCopy />
          </button>
          <button type="button" className="btn btn-icon btn-sm" onClick={onClose} title="Close inspector" aria-label="Close inspector">
            <IconX />
          </button>
        </div>
      </div>

      <div className="inspector-body">
        {fkJump && row && (
          <button
            type="button"
            className="btn btn-primary btn-sm"
            style={{ alignSelf: 'flex-start' }}
            onClick={() => onJumpToForeignKey(fkJump, row).catch(showError)}
          >
            Jump to {describeForeignKeyJump(fkJump)} →
          </button>
        )}

        {row && (
          <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
            <button type="button" className="btn btn-sm" onClick={() => handleCopyRow('json')}>
              <IconCopy size={11} /> Copy row JSON
            </button>
            <button type="button" className="btn btn-sm" onClick={() => handleCopyRow('markdown')}>
              <IconCopy size={11} /> Copy row MD
            </button>
            {canQueryValue && (
              <button type="button" className="btn btn-sm" onClick={openValueInSql}>
                <IconCode size={11} /> Query this value
              </button>
            )}
          </div>
        )}

        {loading && (
          <div className="empty-state" style={{ padding: 20 }}>
            <div className="spinner" />
            <p>Loading full cell value…</p>
          </div>
        )}

        {error && <div className="banner banner-error" role="alert">{error}</div>}

        {detail && detail.kind === 'null' && (
          <>
            <div className="inspector-meta">
              <span className="pill pill-muted">NULL</span>
            </div>
            <div className="inspector-pre" style={{ color: 'var(--fg-muted)', fontStyle: 'italic', flex: 'none' }}>
              SQL NULL value
            </div>
          </>
        )}

        {detail && detail.kind === 'number' && detail.number !== undefined && (
          <>
            <div className="inspector-meta">
              <span className="pill pill-muted">
                {Number.isInteger(detail.number) ? 'INTEGER' : 'REAL'}
              </span>
            </div>
            <pre className="inspector-pre" style={{ flex: 'none', color: 'var(--num-color)' }}>
              {String(detail.number)}
            </pre>
            <div className="kpi-row">
              <div className="kpi">
                <div className="kpi-label">Formatted</div>
                <div className="kpi-value">{formatNumber(detail.number)}</div>
              </div>
              {Number.isInteger(detail.number) && (
                <div className="kpi">
                  <div className="kpi-label">Hex</div>
                  <div className="kpi-value">0x{detail.number.toString(16).toUpperCase()}</div>
                </div>
              )}
            </div>
            {epochIso && (
              <div className="card" style={{ padding: 8, fontSize: 11.5 }}>
                <div className="kpi-label" style={{ marginBottom: 3 }}>Possible Unix Timestamp</div>
                <div style={{ fontFamily: 'var(--font-mono)' }}>{epochIso}</div>
              </div>
            )}
          </>
        )}

        {detail && detail.kind === 'bigint' && (
          <>
            <div className="inspector-meta">
              <span className="pill pill-muted">INTEGER</span>
            </div>
            <pre className="inspector-pre" style={{ flex: 'none', color: 'var(--num-color)' }}>
              {detail.text}
            </pre>
          </>
        )}

        {detail && detail.kind === 'text' && detail.text !== undefined && (
          <>
            <div className="inspector-meta">
              <span className="pill pill-muted">TEXT</span>
              <span className="pill pill-muted">
                {formatCount(detail.totalLength ?? detail.text.length, 'char')}
              </span>
              {prettyJson && <span className="pill pill-readonly">JSON</span>}
              {isUrl && <span className="pill pill-fk">URL</span>}
              {detail.truncated && <span className="pill pill-pk">TRUNCATED</span>}
            </div>

            {prettyJson && (
              <div style={{ display: 'flex', gap: 4 }}>
                <button
                  type="button"
                  className={`btn btn-sm ${viewMode === 'pretty' ? 'btn-primary' : ''}`}
                  aria-pressed={viewMode === 'pretty'}
                  onClick={() => setViewMode('pretty')}
                >
                  Pretty JSON
                </button>
                <button
                  type="button"
                  className={`btn btn-sm ${viewMode === 'raw' ? 'btn-primary' : ''}`}
                  aria-pressed={viewMode === 'raw'}
                  onClick={() => setViewMode('raw')}
                >
                  Raw
                </button>
              </div>
            )}

            <pre className="inspector-pre">
              {prettyJson && viewMode === 'pretty' ? prettyJson : detail.text}
            </pre>

            {detail.truncated && (
              <div className="meta-text">
                Showing first {formatNumber(detail.text.length)} of{' '}
                {formatNumber(detail.totalLength)} characters.
              </div>
            )}
          </>
        )}

        {detail && detail.kind === 'blob' && (
          <>
            <div className="inspector-meta">
              <span className="pill pill-unique">BLOB</span>
              <span className="pill pill-muted">{formatBytes(detail.byteLength ?? 0)}</span>
              {detail.mime && <span className="pill pill-fk">{detail.mime}</span>}
              {detail.truncated && <span className="pill pill-pk">TRUNCATED</span>}
            </div>

            {detail.base64 && detail.mime?.startsWith('image/') && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                <div className="kpi-label">Image Preview</div>
                <img
                  className="blob-img-preview"
                  src={`data:${detail.mime};base64,${detail.base64}`}
                  alt={`BLOB preview (${detail.mime})`}
                />
              </div>
            )}

            <div className="kpi-label">Hex &amp; ASCII Dump (first 16 KB)</div>
            <pre className="inspector-hex">{detail.hex || '(empty blob)'}</pre>
          </>
        )}
      </div>
    </aside>
  );
};
