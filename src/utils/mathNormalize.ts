/**
 * Strips one balanced pair of outer LaTeX math delimiters (`$$...$$`, `$...$`,
 * `\[...\]`, `\(...\)`) if present, returning the raw inner TeX expression.
 */
export function stripOuterMathDelimiters(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';

  if (trimmed.startsWith('$$') && trimmed.endsWith('$$') && trimmed.length > 4) {
    return trimmed.slice(2, -2).trim();
  }
  if (trimmed.startsWith('\\[') && trimmed.endsWith('\\]') && trimmed.length > 4) {
    return trimmed.slice(2, -2).trim();
  }
  if (trimmed.startsWith('\\(') && trimmed.endsWith('\\)') && trimmed.length > 4) {
    return trimmed.slice(2, -2).trim();
  }
  if (
    trimmed.startsWith('$') &&
    trimmed.endsWith('$') &&
    !trimmed.startsWith('$$') &&
    trimmed.length > 2
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

/**
 * Counts explicit LaTeX math expressions (`$$...$$`, `$...$`, `\[...\]`, `\(...\)`)
 * outside fenced/inline code spans.
 */
export function countMathExpressions(markdown: string): number {
  if (!markdown) return 0;
  const segments = markdown.split(/(```[\s\S]*?```|`[^`\n]+`)/g);
  let count = 0;
  const mathRe =
    /\$\$[\s\S]+?\$\$|\\\[[\s\S]+?\\\]|\\\([\s\S]+?\\\)|(?<!\$)\$(?!\$)([^$\n]+?)(?<!\\)\$/g;

  for (let i = 0; i < segments.length; i += 2) {
    const matches = segments[i].match(mathRe);
    if (matches) count += matches.length;
  }
  return count;
}

/**
 * Normalizes LaTeX math delimiters so `remark-math` + `rehype-katex` render
 * all Gemini math formulas identically to Gemini Chatbot:
 * - Converts `\[ ... \]` display blocks to `$$\n...\n$$`
 * - Converts `\( ... \)` inline math to `$...$`
 * - Expands standalone single-line `$$ ... $$` lines into multi-line `$$\n...\n$$`
 *   so `remark-math` renders them in centered display mode (`katex-display`)
 * - Preserves fenced code blocks (```...```) and inline code spans (`...`) untouched
 */
export function normalizeMathDelimiters(markdown: string): string {
  if (
    !markdown ||
    (!markdown.includes('\\(') && !markdown.includes('\\[') && !markdown.includes('$$'))
  ) {
    return markdown;
  }

  // Split by fenced code blocks and inline code spans so we never alter code
  const segments = markdown.split(/(```[\s\S]*?```|`[^`\n]+`)/g);
  return segments
    .map((seg, idx) => {
      // Odd indices are code segments -> keep verbatim
      if (idx % 2 === 1) return seg;

      // Display math: \[ ... \] -> $$\n...\n$$
      let out = seg.replace(/\\\[([\s\S]*?)\\\]/g, (_m, inner: string) => {
        const trimmed = inner.trim();
        return trimmed ? `\n\n$$\n${trimmed}\n$$\n\n` : '';
      });

      // Inline math: \( ... \) -> $...$ (single-line so remark-math always parses it inline)
      out = out.replace(/\\\(([\s\S]*?)\\\)/g, (_m, inner: string) => {
        const cleaned = inner.replace(/\s*\r?\n\s*/g, ' ').trim();
        return cleaned ? `$${cleaned}$` : '';
      });

      // Standalone single-line $$ ... $$ -> multi-line display block (preserving list indent)
      out = out.replace(/^([ \t]*)\$\$([^\n]+?)\$\$[ \t]*$/gm, (full, indent: string, inner: string) => {
        const trimmed = inner.trim();
        if (!trimmed || trimmed.includes('$$')) return full;
        return `${indent}$$\n${indent}${trimmed}\n${indent}$$`;
      });

      return out;
    })
    .join('');
}
