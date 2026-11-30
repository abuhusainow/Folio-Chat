import {cloudflare} from '@cloudflare/vite-plugin';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import {defineConfig} from 'vite';

const rootDir = path.dirname(fileURLToPath(import.meta.url));

// Ensure Vite bundles the EXACT KaTeX stylesheet version used by rehype-katex at runtime
// (avoids CSS/HTML class-name mismatch when katex 0.19 is at root and 0.16 is nested in rehype-katex).
function resolveMatchingKatexCss(): string {
  const nested = path.resolve(
    rootDir,
    'node_modules/rehype-katex/node_modules/katex/dist/katex.min.css'
  );
  if (fs.existsSync(nested)) return nested;
  return path.resolve(rootDir, 'node_modules/katex/dist/katex.min.css');
}

export default defineConfig(() => {
  const isCloudflareBuild =
    process.env.CLOUDFLARE_VITE_FORCE_BUILD_OUTPUT === 'true' ||
    process.env.CLOUDFLARE_BUILD === 'true';

  return {
    base: isCloudflareBuild ? '/' : './',
    plugins: [
      react(),
      tailwindcss(),
      ...(isCloudflareBuild ? [cloudflare()] : []),
      // Copies src/assets into dist/ so root-relative URLs like
      // "/src/assets/images/..." (e.g. generate_image output) still resolve
      // in production builds. Do not remove.
      {
        name: 'copy-unbundled-src-assets',
        apply: 'build',
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          const distDir = path.resolve(rootDir, 'dist');
          const srcAssets = path.resolve(rootDir, 'src/assets');
          const distAssets = path.resolve(distDir, 'src/assets');
          if (fs.existsSync(distDir) && fs.existsSync(srcAssets)) {
            fs.cpSync(srcAssets, distAssets, {recursive: true, force: true});
          }
        },
      },
    ],
    resolve: {
      alias: {
        '@': path.resolve(rootDir, '.'),
        'katex/dist/katex.min.css': resolveMatchingKatexCss(),
      },
    },
    server: {
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
