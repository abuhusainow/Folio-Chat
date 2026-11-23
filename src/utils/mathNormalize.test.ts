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

  it('strips one balanced outer math delimiter pair cleanly', () => {
    assert.equal(stripOuterMathDelimiters('$x^2 + 1$'), 'x^2 + 1');
    assert.equal(stripOuterMathDelimiters('$$\\frac{a}{b}$$'), '\\frac{a}{b}');
    assert.equal(stripOuterMathDelimiters('\\(x_1\\)'), 'x_1');
    assert.equal(stripOuterMathDelimiters('\\[x_1 + x_2\\]'), 'x_1 + x_2');
    assert.equal(stripOuterMathDelimiters('x^2 + bx + c = 0'), 'x^2 + bx + c = 0');
  });

  it('counts math expressions outside code blocks accurately', () => {
    const md =
      'Gleichung $x^2 + bx + c = 0$ mit $x_1$ und $x_2$, Mittelwert $-\\frac{b}{2}$ und\n\n$$\nx = -\\frac{b}{2} \\pm u\n$$\n\nCode: `$not_math$`';
    assert.equal(countMathExpressions(md), 5);
    assert.equal(countMathExpressions('x2+bx+c=0x^2 + bx + c = 0'), 0);
  });

  it('renders StreamingText cleanly in both empty-thinking and streamed-math states without hook errors', () => {
    const emptyThinkingHtml = renderToStaticMarkup(
      React.createElement(StreamingText, {
        text: '',
        isStreaming: true,
        phase: 'thinking',
      })
    );
    assert.ok(emptyThinkingHtml.includes('Denkt kurz nach'));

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
});
