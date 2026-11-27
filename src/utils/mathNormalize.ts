interface MarkdownSegment {
  isCode: boolean;
  text: string;
}

/**
 * Splits markdown into code (fenced backtick/tilde blocks including unclosed
 * streaming fences, and multi-backtick inline code spans) and non-code segments.
 */
function splitMarkdownCodeSegments(markdown: string): MarkdownSegment[] {
  const segments: MarkdownSegment[] = [];
  const len = markdown.length;
  let i = 0;
  let textStart = 0;

  const flushText = (end: number) => {
    if (end > textStart) {
      segments.push({ isCode: false, text: markdown.slice(textStart, end) });
    }
  };

  while (i < len) {
    // Check for fenced code block at line start (up to 3 leading spaces)
    const atLineStart = i === 0 || markdown[i - 1] === '\n';
    if (atLineStart) {
      let j = i;
      let spaces = 0;
      while (j < len && markdown[j] === ' ' && spaces < 3) {
        j++;
        spaces++;
      }
      const ch = markdown[j];
      if (ch === '`' || ch === '~') {
        let fenceLen = 0;
        while (j + fenceLen < len && markdown[j + fenceLen] === ch) {
          fenceLen++;
        }
        if (fenceLen >= 3) {
          const lineEndIdx = markdown.indexOf('\n', j + fenceLen);
          const infoStr =
            lineEndIdx === -1
              ? markdown.slice(j + fenceLen)
              : markdown.slice(j + fenceLen, lineEndIdx);
          // CommonMark: backtick fence info strings cannot contain backticks
          if (ch === '~' || !infoStr.includes('`')) {
            flushText(i);
            let scan = lineEndIdx === -1 ? len : lineEndIdx + 1;
            let closeEnd = len; // Unclosed streaming fence extends to EOF
            while (scan < len) {
              const nextNl = markdown.indexOf('\n', scan);
              const rawLine =
                nextNl === -1 ? markdown.slice(scan) : markdown.slice(scan, nextNl);
              const trimmedLine = rawLine.replace(/\r$/, '');
              let k = 0;
              let closeSpaces = 0;
              while (k < trimmedLine.length && trimmedLine[k] === ' ' && closeSpaces < 3) {
                k++;
                closeSpaces++;
              }
              let closeFenceLen = 0;
              while (k + closeFenceLen < trimmedLine.length && trimmedLine[k + closeFenceLen] === ch) {
                closeFenceLen++;
              }
              const rest = trimmedLine.slice(k + closeFenceLen);
              if (closeFenceLen >= fenceLen && /^[ \t]*$/.test(rest)) {
                closeEnd = nextNl === -1 ? len : nextNl + 1;
                break;
              }
              scan = nextNl === -1 ? len : nextNl + 1;
            }
            segments.push({ isCode: true, text: markdown.slice(i, closeEnd) });
            i = closeEnd;
            textStart = i;
            continue;
          }
        }
      }
    }

    // Check for inline code span (one or more backticks)
    if (markdown[i] === '`') {
      let tickCount = 0;
      while (i + tickCount < len && markdown[i + tickCount] === '`') {
        tickCount++;
      }
      // Search for matching closing sequence of exact length `tickCount`
      let search = i + tickCount;
      let matchEnd = -1;
      while (search < len) {
        const nextTick = markdown.indexOf('`', search);
        if (nextTick === -1) break;
        let run = 0;
        while (nextTick + run < len && markdown[nextTick + run] === '`') {
          run++;
        }
        if (run === tickCount) {
          matchEnd = nextTick + run;
          break;
        }
        search = nextTick + run;
      }
      if (matchEnd !== -1) {
        flushText(i);
        segments.push({ isCode: true, text: markdown.slice(i, matchEnd) });
        i = matchEnd;
        textStart = i;
        continue;
      }
      // No matching closing ticks -> literal text
      i += tickCount;
      continue;
    }

    i++;
  }

  flushText(len);
  return segments;
}

/**
 * Returns true if the character at `index` is preceded by an odd number of backslashes.
 */
function isEscaped(str: string, index: number): boolean {
  let backslashes = 0;
  for (let i = index - 1; i >= 0 && str[i] === '\\'; i--) {
    backslashes++;
  }
  return backslashes % 2 === 1;
}

function findUnescaped(str: string, needle: string, fromIndex: number): number {
  let idx = str.indexOf(needle, fromIndex);
  while (idx !== -1) {
    if (!isEscaped(str, idx)) return idx;
    idx = str.indexOf(needle, idx + 1);
  }
  return -1;
}

/**
 * Strips one balanced pair of outer LaTeX math delimiters (`$$...$$`, `$...$`,
 * `\[...\]`, `\(...\)`) if present, returning the raw inner TeX expression.
 */
export function stripOuterMathDelimiters(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';

  if (trimmed.startsWith('$$') && trimmed.endsWith('$$') && trimmed.length > 4) {
    const endIdx = trimmed.length - 2;
    if (!isEscaped(trimmed, endIdx)) {
      const inner = trimmed.slice(2, endIdx);
      if (findUnescaped(inner, '$$', 0) === -1) {
        return inner.trim();
      }
    }
  }
  if (trimmed.startsWith('\\[') && trimmed.endsWith('\\]') && trimmed.length > 4) {
    const endIdx = trimmed.length - 2;
    if (!isEscaped(trimmed, endIdx)) {
      const inner = trimmed.slice(2, endIdx);
      if (findUnescaped(inner, '\\]', 0) === -1) {
        return inner.trim();
      }
    }
  }
  if (trimmed.startsWith('\\(') && trimmed.endsWith('\\)') && trimmed.length > 4) {
    const endIdx = trimmed.length - 2;
    if (!isEscaped(trimmed, endIdx)) {
      const inner = trimmed.slice(2, endIdx);
      if (findUnescaped(inner, '\\)', 0) === -1) {
        return inner.trim();
      }
    }
  }
  if (
    trimmed.startsWith('$') &&
    trimmed.endsWith('$') &&
    !trimmed.startsWith('$$') &&
    trimmed.length > 2
  ) {
    const endIdx = trimmed.length - 1;
    if (!isEscaped(trimmed, endIdx)) {
      const inner = trimmed.slice(1, endIdx);
      if (findUnescaped(inner, '$', 0) === -1) {
        return inner.trim();
      }
    }
  }
  return trimmed;
}

/**
 * Counts explicit LaTeX math expressions (`$$...$$`, `$...$`, `\[...\]`, `\(...\)`)
 * outside fenced/inline code spans, guarding against currency (`$5 and $10`) and escaped `\$`.
 */
export function countMathExpressions(markdown: string): number {
  if (!markdown) return 0;
  const segments = splitMarkdownCodeSegments(markdown);
  let count = 0;

  for (const seg of segments) {
    if (seg.isCode) continue;
    const text = seg.text;
    const len = text.length;
    let i = 0;

    while (i < len) {
      // Display $$...$$
      if (text[i] === '$' && text[i + 1] === '$' && !isEscaped(text, i)) {
        const close = findUnescaped(text, '$$', i + 2);
        if (close !== -1) {
          if (text.slice(i + 2, close).trim().length > 0) count++;
          i = close + 2;
          continue;
        }
      }

      // Display \[...\]
      if (text[i] === '\\' && text[i + 1] === '[' && !isEscaped(text, i)) {
        const close = findUnescaped(text, '\\]', i + 2);
        if (close !== -1) {
          if (text.slice(i + 2, close).trim().length > 0) count++;
          i = close + 2;
          continue;
        }
      }

      // Inline \(...\)
      if (text[i] === '\\' && text[i + 1] === '(' && !isEscaped(text, i)) {
        const close = findUnescaped(text, '\\)', i + 2);
        if (close !== -1) {
          if (text.slice(i + 2, close).trim().length > 0) count++;
          i = close + 2;
          continue;
        }
      }

      // Inline $...$ (Pandoc-style currency guards: no space after opening $, no space before closing $, closing $ not followed by digit)
      if (
        text[i] === '$' &&
        text[i + 1] !== '$' &&
        !isEscaped(text, i) &&
        i + 1 < len &&
        !/\s/.test(text[i + 1])
      ) {
        const lineEnd = text.indexOf('\n', i + 1);
        const limit = lineEnd === -1 ? len : lineEnd;
        let close = -1;
        let search = i + 1;
        while (search < limit) {
          const cand = text.indexOf('$', search);
          if (cand === -1 || cand >= limit) break;
          if (!isEscaped(text, cand)) {
            if (text[cand + 1] === '$') {
              search = cand + 2;
              continue;
            }
            const prevChar = text[cand - 1];
            const nextChar = text[cand + 1];
            if (
              cand > i + 1 &&
              !/\s/.test(prevChar) &&
              !(nextChar && /[0-9]/.test(nextChar))
            ) {
              close = cand;
              break;
            }
          }
          search = cand + 1;
        }
        if (close !== -1) {
          count++;
          i = close + 1;
          continue;
        }
      }

      i++;
    }
  }

  return count;
}

function getLinePrefixBefore(text: string, idx: number): string | null {
  const lastNl = text.lastIndexOf('\n', idx - 1);
  const before = text.slice(lastNl + 1, idx);
  return /^[ \t]*(?:>[ \t]*)*$/.test(before) ? before : null;
}

function normalizeNonCodeSegment(seg: string): string {
  const len = seg.length;
  let out = '';
  let i = 0;

  while (i < len) {
    // 1. Existing $$...$$ block: preserve inner TeX untouched (never corrupt \\[6pt] inside $$...$$)
    if (seg[i] === '$' && seg[i + 1] === '$' && !isEscaped(seg, i)) {
      const close = findUnescaped(seg, '$$', i + 2);
      if (close !== -1) {
        const inner = seg.slice(i + 2, close);
        const isSingleLine = !inner.includes('\n');
        const trimmed = inner.trim();
        if (isSingleLine && trimmed) {
          const linePrefix = getLinePrefixBefore(seg, i);
          const nextNl = seg.indexOf('\n', close + 2);
          const afterOnLine =
            nextNl === -1 ? seg.slice(close + 2) : seg.slice(close + 2, nextNl);
          if (linePrefix !== null && /^[ \t]*\r?$/.test(afterOnLine)) {
            out += `$$\n${linePrefix}${trimmed}\n${linePrefix}$$`;
            i = close + 2;
            continue;
          }
        }
        out += seg.slice(i, close + 2);
        i = close + 2;
        continue;
      }
    }

    // 2. Display math \[ ... \] (only when backslash itself is not escaped)
    if (seg[i] === '\\' && seg[i + 1] === '[' && !isEscaped(seg, i)) {
      const close = findUnescaped(seg, '\\]', i + 2);
      if (close !== -1) {
        const trimmed = seg.slice(i + 2, close).trim();
        if (!trimmed) {
          i = close + 2;
          continue;
        }
        const linePrefix = getLinePrefixBefore(seg, i);
        if (linePrefix && linePrefix.length > 0) {
          const prefixedInner = trimmed
            .split(/\r?\n/)
            .map((line) => `${linePrefix}${line}`)
            .join('\n');
          out += `$$\n${prefixedInner}\n${linePrefix}$$`;
        } else {
          out += `\n\n$$\n${trimmed}\n$$\n\n`;
        }
        i = close + 2;
        continue;
      }
    }

    // 3. Inline math \( ... \) (only when backslash itself is not escaped)
    if (seg[i] === '\\' && seg[i + 1] === '(' && !isEscaped(seg, i)) {
      const close = findUnescaped(seg, '\\)', i + 2);
      if (close !== -1) {
        const cleaned = seg.slice(i + 2, close).replace(/\s*\r?\n\s*/g, ' ').trim();
        out += cleaned ? `$${cleaned}$` : '';
        i = close + 2;
        continue;
      }
    }

    out += seg[i];
    i++;
  }

  return out;
}

/**
 * Normalizes LaTeX math delimiters so `remark-math` + `rehype-katex` render
 * all Gemini math formulas identically to Gemini Chatbot:
 * - Converts `\[ ... \]` display blocks to `$$\n...\n$$` (preserving indent/blockquote prefix)
 * - Converts `\( ... \)` inline math to `$...$`
 * - Expands standalone single-line `$$ ... $$` lines into multi-line `$$\n...\n$$`
 *   so `remark-math` renders them in centered display mode (`katex-display`)
 * - Preserves fenced code blocks (backtick/tilde, including unclosed streaming fences),
 *   multi-backtick inline code spans, existing `$$...$$` contents, and escaped `\\[`/`\\(` untouched
 */
export function normalizeMathDelimiters(markdown: string): string {
  if (
    !markdown ||
    (!markdown.includes('\\(') && !markdown.includes('\\[') && !markdown.includes('$$'))
  ) {
    return markdown;
  }

  const segments = splitMarkdownCodeSegments(markdown);
  return segments
    .map((seg) => (seg.isCode ? seg.text : normalizeNonCodeSegment(seg.text)))
    .join('');
}
