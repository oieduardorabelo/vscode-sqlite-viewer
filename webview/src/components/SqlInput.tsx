import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { completeSql, type Completion, type CompletionKind } from '@shared/db/sqlComplete';
import type { SchemaSnapshot } from '@shared/db/types';
import { formatSqlBasic } from '../utils/format';

interface SqlInputProps {
  schema: SchemaSnapshot;
  sql: string;
  onSqlChange: (sql: string) => void;
  onRun: () => void;
  textareaRef: React.RefObject<HTMLTextAreaElement | null>;
}

interface Popup {
  completion: Completion;
  active: number;
}

const KIND_BADGE: Record<CompletionKind, { text: string; className: string }> = {
  column: { text: 'COL', className: 'pill-fk' },
  source: { text: 'REF', className: 'pill-pk' },
  table: { text: 'TBL', className: 'pill-pk' },
  view: { text: 'VIEW', className: 'pill-blob' },
  function: { text: 'FN', className: 'pill-muted' },
  keyword: { text: 'KEY', className: 'pill-muted' }
};
const LIST_ID = 'sql-completions';
const optionId = (index: number) => `${LIST_ID}-${index}`;
const LIST_MAX_HEIGHT = 200;
const LIST_WIDTH = 340;

export const SqlInput: React.FC<SqlInputProps> = ({ schema, sql, onSqlChange, onRun, textareaRef }) => {
  const [popup, setPopup] = useState<Popup | null>(null);
  const [position, setPosition] = useState({ left: 0, top: 0, maxHeight: LIST_MAX_HEIGHT });
  const lineNumsRef = useRef<HTMLDivElement>(null);
  const measureRef = useRef<HTMLSpanElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const escapedRef = useRef(false);
  const lineCount = useMemo(() => sql.split('\n').length, [sql]);

  const suggest = (box: HTMLTextAreaElement, asked = false) => {
    const completion =
      box.selectionStart === box.selectionEnd
        ? completeSql(box.value, box.selectionStart, schema, asked)
        : null;
    setPopup(completion && { completion, active: 0 });
  };

  const accept = (index: number) => {
    const box = textareaRef.current;
    if (!box || !popup) return;
    const { from, to, items } = popup.completion;
    box.focus();
    box.setSelectionRange(from, to);
    // Unlike a new value, this keeps undo
    document.execCommand('insertText', false, items[index].insert);
    setPopup(null);
  };

  // A new size moves the text, so place the list again
  useEffect(() => {
    const place = () => setPopup((p) => p && { ...p });
    window.addEventListener('resize', place);
    return () => window.removeEventListener('resize', place);
  }, []);

  // Put the list under the word that is typed
  useLayoutEffect(() => {
    const box = textareaRef.current;
    const measure = measureRef.current;
    if (!popup || !box || !measure) return;
    const before = box.value.slice(0, popup.completion.from).split('\n');
    measure.textContent = before.at(-1)!;
    const style = getComputedStyle(box);
    const lineHeight = parseFloat(style.lineHeight);
    const rect = box.getBoundingClientRect();
    const left = rect.left + parseFloat(style.paddingLeft) + measure.offsetWidth - box.scrollLeft;
    const lineTop =
      rect.top + parseFloat(style.paddingTop) + (before.length - 1) * lineHeight - box.scrollTop;
    const below = lineTop + lineHeight + 2;
    const height = Math.min(LIST_MAX_HEIGHT, (listRef.current?.scrollHeight ?? LIST_MAX_HEIGHT) + 2);
    const spaceBelow = window.innerHeight - below - 4;
    const spaceAbove = lineTop - 4;
    // Never cover the line that is typed
    const isBelow = height <= spaceBelow || spaceBelow >= spaceAbove;
    const maxHeight = Math.min(LIST_MAX_HEIGHT, isBelow ? spaceBelow : spaceAbove);
    setPosition({
      left: Math.max(0, Math.min(left, window.innerWidth - LIST_WIDTH - 8)),
      top: isBelow ? below : lineTop - Math.min(height, maxHeight) - 2,
      maxHeight
    });
    listRef.current?.children[popup.active]?.scrollIntoView({ block: 'nearest' });
  }, [popup, textareaRef]);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    // Keys belong to the input method, for example for Japanese
    if (e.nativeEvent.isComposing) return;
    const isCommand = e.metaKey || e.ctrlKey;
    // Tab writes spaces, so keyboard users need another way out
    const leavesOnTab = escapedRef.current;
    if (e.key !== 'Shift') escapedRef.current = e.key === 'Escape';
    if (popup && !isCommand && !e.altKey) {
      const { length } = popup.completion.items;
      const move = (step: number) =>
        setPopup({ ...popup, active: (popup.active + step + length) % length });
      const actions: Record<string, () => void> = {
        ArrowDown: () => move(1),
        ArrowUp: () => move(-1),
        Enter: () => accept(popup.active),
        Tab: () => accept(popup.active),
        Escape: () => setPopup(null)
      };
      if (actions[e.key] && !e.shiftKey) {
        e.preventDefault();
        // Esc also closes the Cell Inspector
        e.stopPropagation();
        actions[e.key]();
        return;
      }
    }
    if (e.ctrlKey && e.code === 'Space') {
      e.preventDefault();
      suggest(e.currentTarget, true);
    } else if (isCommand && e.key === 'Enter') {
      e.preventDefault();
      setPopup(null);
      onRun();
    } else if (isCommand && e.shiftKey && e.key.toLowerCase() === 'f') {
      e.preventDefault();
      setPopup(null);
      onSqlChange(formatSqlBasic(sql));
    } else if (e.key === 'Tab' && !e.shiftKey && !leavesOnTab) {
      e.preventDefault();
      document.execCommand('insertText', false, '  ');
    }
  };

  return (
    <div className="editor-wrap">
      <div className="line-numbers" ref={lineNumsRef} aria-hidden="true">
        {Array.from({ length: lineCount }, (_, i) => (
          <div key={i}>{i + 1}</div>
        ))}
      </div>
      <textarea
        ref={textareaRef}
        className="sql-textarea"
        aria-label="SQL"
        aria-autocomplete="list"
        aria-controls={popup ? LIST_ID : undefined}
        aria-activedescendant={popup ? optionId(popup.active) : undefined}
        spellCheck={false}
        value={sql}
        onChange={(e) => {
          onSqlChange(e.target.value);
          const { inputType, isComposing } = e.nativeEvent as InputEvent;
          if (isComposing || inputType === 'insertFromPaste' || inputType?.startsWith('history')) setPopup(null);
          else suggest(e.target);
        }}
        onKeyDown={handleKeyDown}
        onClick={() => setPopup(null)}
        onBlur={() => setPopup(null)}
        onSelect={(e) => {
          // Text is selected, or the cursor left the word
          const { selectionStart: start, selectionEnd: end } = e.currentTarget;
          if (popup && (start !== end || start < popup.completion.from || start > popup.completion.to)) {
            setPopup(null);
          }
        }}
        onScroll={(e) => {
          setPopup(null);
          if (lineNumsRef.current) lineNumsRef.current.scrollTop = e.currentTarget.scrollTop;
        }}
        placeholder="-- Write a read-only SELECT, WITH, EXPLAIN, or PRAGMA query..."
      />
      <span className="sql-measure" ref={measureRef} aria-hidden="true" />
      {popup && (
        <ul
          id={LIST_ID}
          ref={listRef}
          className="completion-list"
          role="listbox"
          aria-label="Suggestions"
          style={{ ...position, width: LIST_WIDTH }}
        >
          {popup.completion.items.map((item, i) => (
            <li
              key={item.insert}
              id={optionId(i)}
              role="option"
              aria-selected={i === popup.active}
              className="completion-item"
              // Keeps the focus in the editor
              onMouseDown={(e) => {
                e.preventDefault();
                accept(i);
              }}
            >
              <span className={`pill ${KIND_BADGE[item.kind].className}`}>{KIND_BADGE[item.kind].text}</span>
              <span className="completion-label">{item.label}</span>
              <span className="meta-text">{item.detail}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
};
