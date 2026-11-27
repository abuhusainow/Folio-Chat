import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import rehypeKatex from 'rehype-katex';
import {
  countMathExpressions,
  normalizeMathDelimiters,
  stripOuterMathDelimiters,
} from './mathNormalize';
import { StreamingText } from '../components/StreamingText';
import { folioUrlTransform } from '../components/MarkdownRenderers';
import { parseFolioAudioBlock, parseFolioVideoBlock } from '../components/GeminiMedia';

describe('normalizeMathDelimiters & KaTeX rendering', () => {
  it('converts \\(...\\) and \\[...\\] into KaTeX-ready $ and $$ delimiters', () => {
    const input =
      'Bei \\(x^2 + px + q = 0\\) gilt:\n\\[a_{1,2} = \\frac{p}{2} \\pm \\sqrt{\\left(\\frac{p}{2}\\right)^2 - q}\\]';
    const out = normalizeMathDelimiters(input);
    assert.ok(out.includes('$x^2 + px + q = 0$'));
    assert.ok(out.includes('$$\na_{1,2} = \\frac{p}{2} \\pm \\sqrt{\\left(\\frac{p}{2}\\right)^2 - q}\n$$'));
  });

  it('expands standalone single-line $$...$$ into centered multi-line display blocks', () => {
    const input = 'Formel:\n$$x = -\\frac{b}{2} \\pm u$$\n- Punkt:\n  $$x_1 + x_2 = -b$$';
    const out = normalizeMathDelimiters(input);
    assert.ok(out.includes('$$\nx = -\\frac{b}{2} \\pm u\n$$'));
    assert.ok(out.includes('  $$\n  x_1 + x_2 = -b\n  $$'));

    const html = renderToStaticMarkup(
      React.createElement(
        ReactMarkdown,
        {
          remarkPlugins: [remarkGfm, remarkMath],
          rehypePlugins: [[rehypeKatex, { strict: false, throwOnError: false }]],
        },
        out
      )
    );
    assert.ok(html.includes('katex-display'), 'standalone $$...$$ must render in display mode');
    assert.ok(!html.includes('katex-error'), 'must render without KaTeX parse errors');
  });

  it('does not touch fenced code blocks or inline code spans', () => {
    const input = 'Code: `\\(x+1\\)` und `$$a$$` und\n```tex\n\\[a+b\\]\n$$c+d$$\n```';
    assert.equal(normalizeMathDelimiters(input), input);
  });

  it('preserves multi-backtick fences, tilde fences, unclosed streaming fences, and multi-backtick inline code', () => {
    const fourTick = '````md\n```\n\\[a+b\\]\n```\n````';
    assert.equal(normalizeMathDelimiters(fourTick), fourTick);

    const tildeFence = '~~~tex\n\\(x+1\\)\n\\[y+2\\]\n$$z$$\n~~~';
    assert.equal(normalizeMathDelimiters(tildeFence), tildeFence);

    const unclosedStreamingFence = 'Text \\(a\\)\n```tex\n\\[x+1\\]\n$$y$$';
    assert.equal(
      normalizeMathDelimiters(unclosedStreamingFence),
      'Text $a$\n```tex\n\\[x+1\\]\n$$y$$'
    );

    const multiBacktickInline = 'Use `` `\\(x+1\\)` `` and ``` ``\\[y\\]`` ``` outside \\(z\\).';
    assert.equal(
      normalizeMathDelimiters(multiBacktickInline),
      'Use `` `\\(x+1\\)` `` and ``` ``\\[y\\]`` ``` outside $z$.'
    );
  });

  it('preserves existing $$...$$ blocks and ignores escaped \\\\[6pt] and \\\\(', () => {
    const alignedBlock = '$$\n\\begin{aligned}\na &= b \\\\[6pt]\nc &= d\n\\end{aligned}\n$$';
    assert.equal(normalizeMathDelimiters(alignedBlock), alignedBlock);

    const escapedDelims = 'Literal \\\\[6pt] and \\\\(not math\\\\) and \\(real\\)';
    assert.equal(
      normalizeMathDelimiters(escapedDelims),
      'Literal \\\\[6pt] and \\\\(not math\\\\) and $real$'
    );
  });

  it('preserves list indentation and blockquote prefixes for \\[...\\] and $$...$$', () => {
    const indentedList = '- Item:\n  \\[x = 1\\]';
    assert.equal(normalizeMathDelimiters(indentedList), '- Item:\n  $$\n  x = 1\n  $$');

    const blockquoteDisplay = '> \\[a + b\n+ c\\]';
    assert.equal(normalizeMathDelimiters(blockquoteDisplay), '> $$\n> a + b\n> + c\n> $$');

    const blockquoteDoubleDollar = '> $$E = mc^2$$';
    assert.equal(normalizeMathDelimiters(blockquoteDoubleDollar), '> $$\n> E = mc^2\n> $$');
  });

  it('handles multi-line \\(...\\), empty delimiters, dual $$a$$ $$b$$ on one line, and empty/whitespace inputs', () => {
    assert.equal(normalizeMathDelimiters(''), '');
    assert.equal(normalizeMathDelimiters('   \n\t '), '   \n\t ');
    assert.equal(normalizeMathDelimiters('Plain text without math'), 'Plain text without math');

    assert.equal(normalizeMathDelimiters('Inline \\(a +\n  b\\) end'), 'Inline $a + b$ end');
    assert.equal(normalizeMathDelimiters('Empty \\(  \\) and \\[ \n \\] done'), 'Empty  and  done');

    const dualLine = '$$a$$ $$b$$';
    assert.equal(normalizeMathDelimiters(dualLine), dualLine);
  });

  it('strips one balanced outer math delimiter pair cleanly and leaves unbalanced/multi expressions intact', () => {
    assert.equal(stripOuterMathDelimiters('$x^2 + 1$'), 'x^2 + 1');
    assert.equal(stripOuterMathDelimiters('$$\\frac{a}{b}$$'), '\\frac{a}{b}');
    assert.equal(stripOuterMathDelimiters('\\(x_1\\)'), 'x_1');
    assert.equal(stripOuterMathDelimiters('\\[x_1 + x_2\\]'), 'x_1 + x_2');
    assert.equal(stripOuterMathDelimiters('x^2 + bx + c = 0'), 'x^2 + bx + c = 0');

    // Multiple separate expressions must NOT have outer delimiters stripped
    assert.equal(stripOuterMathDelimiters('$a$ + $b$'), '$a$ + $b$');
    assert.equal(stripOuterMathDelimiters('$$a$$ + $$b$$'), '$$a$$ + $$b$$');
    assert.equal(stripOuterMathDelimiters('\\(a\\) + \\(b\\)'), '\\(a\\) + \\(b\\)');
    assert.equal(stripOuterMathDelimiters('\\[a\\] + \\[b\\]'), '\\[a\\] + \\[b\\]');

    // Empty / whitespace inputs and minimal empty delimiters
    assert.equal(stripOuterMathDelimiters(''), '');
    assert.equal(stripOuterMathDelimiters('   '), '');
    assert.equal(stripOuterMathDelimiters('$$'), '$$');
    assert.equal(stripOuterMathDelimiters('$$$$'), '$$$$');
    assert.equal(stripOuterMathDelimiters('\\(\\)'), '\\(\\)');
    assert.equal(stripOuterMathDelimiters('\\[\\]'), '\\[\\]');
    assert.equal(stripOuterMathDelimiters('$ $'), '');
  });

  it('counts math expressions outside code blocks accurately and guards currency / escaped \\$', () => {
    const md =
      'Gleichung $x^2 + bx + c = 0$ mit $x_1$ und $x_2$, Mittelwert $-\\frac{b}{2}$ und\n\n$$\nx = -\\frac{b}{2} \\pm u\n$$\n\nCode: `$not_math$`';
    assert.equal(countMathExpressions(md), 5);
    assert.equal(countMathExpressions('x2+bx+c=0x^2 + bx + c = 0'), 0);
    assert.equal(countMathExpressions(''), 0);
    assert.equal(countMathExpressions('   '), 0);

    // Currency and escaped dollar signs
    assert.equal(countMathExpressions('Costs $5 and $10 total.'), 0);
    assert.equal(countMathExpressions('Price is \\$5 and formula is $x$'), 1);
    assert.equal(countMathExpressions('Escaped \\$a\\$ and \\$b\\$'), 0);

    // Code fences (tilde, unclosed streaming, multi-backtick inline) excluded
    assert.equal(countMathExpressions('~~~tex\n$x$\n$$y$$\n~~~'), 0);
    assert.equal(countMathExpressions('```tex\n\\[x+1\\]\n$y$'), 0);
    assert.equal(countMathExpressions('`` `$x$` `` and \\(y\\)'), 1);
  });

  it('renders StreamingText cleanly in thinking, streaming, and streamed-math states without hook errors', () => {
    const emptyThinkingHtml = renderToStaticMarkup(
      React.createElement(StreamingText, {
        text: '',
        isStreaming: true,
        phase: 'thinking',
      })
    );
    assert.ok(emptyThinkingHtml.includes('Denkt kurz nach'));

    const emptyStreamingHtml = renderToStaticMarkup(
      React.createElement(StreamingText, {
        text: '',
        isStreaming: true,
        phase: 'streaming',
      })
    );
    assert.ok(emptyStreamingHtml.includes('Antwortet'));

    const mathHtml = renderToStaticMarkup(
      React.createElement(StreamingText, {
        text: 'Die Gleichung $x^2 + bx + c = 0$ hat Mittelwert $-\\frac{b}{2}$:\n\n$$\nx_{1,2} = -\\frac{b}{2} \\pm u\n$$',
        isStreaming: false,
      })
    );
    assert.ok(mathHtml.includes('class="katex"'));
    assert.ok(mathHtml.includes('class="katex-display"'));
    assert.ok(!mathHtml.includes('katex-error'));
  });

  it('enforces safe URL schemes in folioUrlTransform and media block parsers', () => {
    assert.equal(folioUrlTransform('javascript:alert(1)', 'href'), '');
    assert.equal(folioUrlTransform('data:text/html,<script>alert(1)</script>', 'src'), '');
    assert.equal(folioUrlTransform('data:image/svg+xml;base64,PHN2Zz4=', 'src'), '');
    assert.equal(
      folioUrlTransform('data:image/png;base64,iVBORw0KGgo=', 'src'),
      'data:image/png;base64,iVBORw0KGgo='
    );
    assert.equal(
      folioUrlTransform('blob:https://gemini.google.com/abc-123', 'src'),
      'blob:https://gemini.google.com/abc-123'
    );
    assert.equal(folioUrlTransform('#folio-prompt:Hello', 'href'), '#folio-prompt:Hello');

    assert.equal(parseFolioVideoBlock(JSON.stringify({ src: 'javascript:alert(1)' })), null);
    assert.equal(parseFolioAudioBlock(JSON.stringify({ src: 'javascript:alert(1)' })), null);
    const validVideo = parseFolioVideoBlock(
      JSON.stringify({
        src: 'https://example.com/v.mp4',
        poster: 'javascript:alert(1)',
        title: 'Demo',
      })
    );
    assert.ok(validVideo);
    assert.equal(validVideo.src, 'https://example.com/v.mp4');
    assert.equal(validVideo.poster, undefined);
  });
});
