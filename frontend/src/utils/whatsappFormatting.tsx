import React from 'react';

export type WhatsAppFormatType = 'bold' | 'italic' | 'strikethrough' | 'monospace';

const FORMAT_MARKERS: Record<WhatsAppFormatType, { marker: string; placeholder: string }> = {
  bold: { marker: '*', placeholder: 'bold text' },
  italic: { marker: '_', placeholder: 'italic text' },
  strikethrough: { marker: '~', placeholder: 'strikethrough' },
  monospace: { marker: '```', placeholder: 'monospace' },
};

function wrapOrToggleSingleLine(segment: string, marker: string): string {
  const mLen = marker.length;
  // Preserve leading/trailing whitespace outside markers (WhatsApp requires no spaces right inside *...*)
  const leadMatch = segment.match(/^\s*/);
  const trailMatch = segment.match(/\s*$/);
  const lead = leadMatch ? leadMatch[0] : '';
  const trail = trailMatch ? trailMatch[0] : '';
  const core = segment.slice(lead.length, segment.length - trail.length);
  if (!core) return segment;

  if (core.length > mLen * 2 && core.startsWith(marker) && core.endsWith(marker)) {
    return `${lead}${core.slice(mLen, core.length - mLen)}${trail}`;
  }
  return `${lead}${marker}${core}${marker}${trail}`;
}

/**
 * Wraps or toggles WhatsApp markdown formatting (*bold*, _italic_, ~strike~, ```mono```)
 * around the current selection in a textarea, returning the updated string and next selection range.
 */
export function applyWhatsAppFormat(
  value: string,
  selectionStart: number,
  selectionEnd: number,
  format: WhatsAppFormatType
): { nextValue: string; nextSelectionStart: number; nextSelectionEnd: number } {
  const { marker, placeholder } = FORMAT_MARKERS[format];
  const mLen = marker.length;

  const start = Math.max(0, Math.min(selectionStart, value.length));
  const end = Math.max(start, Math.min(selectionEnd, value.length));

  // Case 1: Collapsed cursor (no selection)
  if (start === end) {
    const inserted = `${marker}${placeholder}${marker}`;
    const nextValue = value.slice(0, start) + inserted + value.slice(end);
    return {
      nextValue,
      nextSelectionStart: start + mLen,
      nextSelectionEnd: start + mLen + placeholder.length,
    };
  }

  const selected = value.slice(start, end);

  // Case 2: Markers sit immediately outside the selection (toggle off)
  const beforeMarkers = start >= mLen ? value.slice(start - mLen, start) : '';
  const afterMarkers = value.slice(end, end + mLen);
  if (!selected.includes('\n') && beforeMarkers === marker && afterMarkers === marker) {
    const nextValue = value.slice(0, start - mLen) + selected + value.slice(end + mLen);
    return {
      nextValue,
      nextSelectionStart: start - mLen,
      nextSelectionEnd: end - mLen,
    };
  }

  // Case 3: Selection covers multiple lines — WhatsApp requires per-line markers
  if (selected.includes('\n')) {
    const lines = selected.split('\n');
    const nonEmptyLines = lines.filter((line) => line.trim().length > 0);
    const allWrapped =
      nonEmptyLines.length > 0 &&
      nonEmptyLines.every((line) => {
        const trimmed = line.trim();
        return trimmed.length > mLen * 2 && trimmed.startsWith(marker) && trimmed.endsWith(marker);
      });

    const transformed = lines
      .map((line) => {
        if (!line.trim()) return line;
        const lead = (line.match(/^\s*/) || [''])[0];
        const trail = (line.match(/\s*$/) || [''])[0];
        const core = line.slice(lead.length, line.length - trail.length);
        if (allWrapped) {
          return `${lead}${core.slice(mLen, core.length - mLen)}${trail}`;
        }
        if (core.length > mLen * 2 && core.startsWith(marker) && core.endsWith(marker)) {
          return line;
        }
        return `${lead}${marker}${core}${marker}${trail}`;
      })
      .join('\n');

    const nextValue = value.slice(0, start) + transformed + value.slice(end);
    return {
      nextValue,
      nextSelectionStart: start,
      nextSelectionEnd: start + transformed.length,
    };
  }

  // Case 4: Single-line selection (wrap or unwrap)
  const replaced = wrapOrToggleSingleLine(selected, marker);
  const nextValue = value.slice(0, start) + replaced + value.slice(end);
  return {
    nextValue,
    nextSelectionStart: start,
    nextSelectionEnd: start + replaced.length,
  };
}

/**
 * Safely parses a single line of WhatsApp formatted text into React nodes
 * without using dangerouslySetInnerHTML.
 * Supports: *bold*, _italic_, ~strikethrough~, ```monospace``` (including nested styles).
 */
function parseInlineWhatsApp(text: string, keyPrefix: string, depth = 0): React.ReactNode[] {
  if (!text || depth > 4) return [text];

  const nodes: React.ReactNode[] = [];
  let i = 0;
  let plainStart = 0;
  let partIdx = 0;

  const flushPlain = (upTo: number) => {
    if (upTo > plainStart) {
      nodes.push(text.slice(plainStart, upTo));
    }
  };

  const isBoundaryBefore = (pos: number) => {
    if (pos === 0) return true;
    const ch = text[pos - 1];
    return /[\s([{"'.,!?;:\-*_~`]/.test(ch);
  };

  const isBoundaryAfter = (pos: number) => {
    if (pos >= text.length) return true;
    const ch = text[pos];
    return /[\s)\]}"'.,!?;:\-*_~`]/.test(ch);
  };

  while (i < text.length) {
    // 1. Monospace: ```text```
    if (text.startsWith('```', i)) {
      const closeIdx = text.indexOf('```', i + 3);
      if (closeIdx > i + 3) {
        flushPlain(i);
        const inner = text.slice(i + 3, closeIdx);
        nodes.push(
          <code
            key={`${keyPrefix}-m-${partIdx++}`}
            style={{
              fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
              fontSize: '0.9em',
              backgroundColor: 'rgba(15, 23, 42, 0.06)',
              padding: '1px 4px',
              borderRadius: '4px',
            }}
          >
            {inner}
          </code>
        );
        i = closeIdx + 3;
        plainStart = i;
        continue;
      }
    }

    // 2. Bold (*), Italic (_), Strikethrough (~)
    const ch = text[i];
    if ((ch === '*' || ch === '_' || ch === '~') && isBoundaryBefore(i)) {
      // Opening marker cannot be followed immediately by whitespace or another identical marker
      if (i + 1 < text.length && !/\s/.test(text[i + 1]) && text[i + 1] !== ch) {
        let closeIdx = -1;
        let searchFrom = i + 1;
        while (searchFrom < text.length) {
          const candidate = text.indexOf(ch, searchFrom);
          if (candidate === -1) break;
          // Closing marker cannot be preceded by whitespace and must sit on a valid boundary
          if (
            candidate > i + 1 &&
            !/\s/.test(text[candidate - 1]) &&
            isBoundaryAfter(candidate + 1)
          ) {
            closeIdx = candidate;
            break;
          }
          searchFrom = candidate + 1;
        }

        if (closeIdx !== -1) {
          flushPlain(i);
          const innerText = text.slice(i + 1, closeIdx);
          const children = parseInlineWhatsApp(innerText, `${keyPrefix}-${partIdx}`, depth + 1);
          if (ch === '*') {
            nodes.push(
              <strong key={`${keyPrefix}-b-${partIdx++}`} style={{ fontWeight: 700 }}>
                {children}
              </strong>
            );
          } else if (ch === '_') {
            nodes.push(<em key={`${keyPrefix}-i-${partIdx++}`}>{children}</em>);
          } else {
            nodes.push(<s key={`${keyPrefix}-s-${partIdx++}`}>{children}</s>);
          }
          i = closeIdx + 1;
          plainStart = i;
          continue;
        }
      }
    }

    i++;
  }

  flushPlain(text.length);
  return nodes;
}

/**
 * Renders WhatsApp-formatted text (*bold*, _italic_, ~strikethrough~, ```monospace```)
 * line by line as clean React elements.
 */
export function renderWhatsAppFormattedText(text?: string | null): React.ReactNode {
  if (!text) return null;
  const lines = String(text).split('\n');
  return lines.map((line, lineIdx) => (
    <React.Fragment key={`wa-line-${lineIdx}`}>
      {parseInlineWhatsApp(line, `l${lineIdx}`)}
      {lineIdx < lines.length - 1 && '\n'}
    </React.Fragment>
  ));
}
