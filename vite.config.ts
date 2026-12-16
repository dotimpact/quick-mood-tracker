import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function androidInlineBundlePlugin(): Plugin {
  return {
    name: 'android-inline-bundle',
    apply: 'build',
    enforce: 'post',
    generateBundle(_options, bundle) {
      const htmlAsset = bundle['index.html'];
      if (!htmlAsset || htmlAsset.type !== 'asset' || typeof htmlAsset.source !== 'string') {
        return;
      }

      let html = htmlAsset.source;
      const cssTags: string[] = [];
      const jsTags: string[] = [];
      const filesToDelete: string[] = [];

      // Remove web manifest link (not needed in Android WebView and avoids file:// 404).
      html = html.replace(/<link[^>]*rel=["']manifest["'][^>]*>\s*/gi, '');
      // Remove any modulepreload hints.
      html = html.replace(/<link[^>]*rel=["']modulepreload["'][^>]*>\s*/gi, '');

      for (const [fileName, item] of Object.entries(bundle)) {
        if (item.type === 'asset' && fileName.endsWith('.css')) {
          const css = typeof item.source === 'string'
            ? item.source
            : Buffer.from(item.source).toString('utf8');
          const safeCss = css.replace(/<\/(style)/gi, '<\\/$1');
          const linkPattern = new RegExp(
            `<link[^>]*rel=["']stylesheet["'][^>]*href=["'][^"']*${escapeRegExp(fileName)}["'][^>]*>\\s*`,
            'gi',
          );
          html = html.replace(linkPattern, '');
          cssTags.push(`<style>${safeCss}</style>`);
          filesToDelete.push(fileName);
        } else if (item.type === 'chunk' && fileName.endsWith('.js')) {
          const safeJs = item.code.replace(/<\/(script)/gi, '<\\/$1');
          const scriptPattern = new RegExp(
            `<script[^>]*src=["'][^"']*${escapeRegExp(fileName)}["'][^>]*>\\s*</script>\\s*`,
            'gi',
          );
          html = html.replace(scriptPattern, '');
          jsTags.push(`<script>${safeJs}</script>`);
          filesToDelete.push(fileName);
        }
      }

      if (cssTags.length > 0) {
        const styleBlock = `${cssTags.join('\n')}\n  </head>`;
        html = html.replace(/<\/head>/i, () => styleBlock);
      }

      if (jsTags.length > 0) {
        const scriptBlock = `${jsTags.join('\n')}\n  </body>`;
        html = html.replace(/<\/body>/i, () => scriptBlock);
      }

      htmlAsset.source = html;
      for (const fileName of filesToDelete) {
        delete bundle[fileName];
      }
    },
  };
}

const isAndroidInlineBundle = process.env.ANDROID_INLINE_BUNDLE === '1';

export default defineConfig({
  base: './',
  plugins: [react(), ...(isAndroidInlineBundle ? [androidInlineBundlePlugin()] : [])],
  define: {
    __BUILD_VERSION__: JSON.stringify(process.env.BUILD_VERSION ?? 'dev'),
  },
  ...(isAndroidInlineBundle
    ? {
        build: {
          assetsInlineLimit: 100_000_000,
          cssCodeSplit: false,
          modulePreload: false,
          rollupOptions: {
            output: {
              format: 'iife',
              inlineDynamicImports: true,
            },
          },
        },
      }
    : {}),
  server: {
    host: true,
    port: 5173,
  },
});
