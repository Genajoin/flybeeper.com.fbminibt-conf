import { execFileSync } from 'node:child_process'
import { copyFileSync } from 'node:fs'
import path from 'node:path'
import VueI18n from '@intlify/unplugin-vue-i18n/vite'
import Shiki from '@shikijs/markdown-it'
import { unheadVueComposablesImports } from '@unhead/vue'
import Vue from '@vitejs/plugin-vue'
import LinkAttributes from 'markdown-it-link-attributes'
import Unocss from 'unocss/vite'
import AutoImport from 'unplugin-auto-import/vite'
import Components from 'unplugin-vue-components/vite'
import Markdown from 'unplugin-vue-markdown/vite'
import { VitePWA } from 'vite-plugin-pwa'
import VueDevTools from 'vite-plugin-vue-devtools'
import Layouts from 'vite-plugin-vue-layouts-next'
import WebfontDownload from 'vite-plugin-webfont-dl'
import generateSitemap from 'vite-ssg-sitemap'
import { defineConfig } from 'vitest/config'
import { VueRouterAutoImports } from 'vue-router/unplugin'
import VueRouter from 'vue-router/vite'
import { vitePluginFirmwareIndex } from './scripts/vite-firmware-index'

/**
 * Build identity shown in the footer and asked for by support.
 *
 * There are no release tags and no `version` field in package.json, so the
 * commit hash is the only thing that identifies a build unambiguously. A
 * trailing `+` marks a build made from a dirty working tree (local/preview),
 * so a screenshot from a user can never be mistaken for a released build.
 */
function buildVersion(): string {
  try {
    const git = (...args: string[]) =>
      execFileSync('git', args, { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim()
    const hash = git('rev-parse', '--short', 'HEAD')
    // Tracked sources only — CI grows untracked files while installing and
    // building, and counting those marked every release build dirty.
    const dirty = git('status', '--porcelain', '--untracked-files=no') !== ''
    return dirty ? `${hash}+` : hash
  }
  catch {
    // Building outside a git checkout (tarball, CI without history).
    return 'unknown'
  }
}

export default defineConfig(({ command }) => {
  return {
    define: {
      __DEBUG__: `${command !== 'build'}`,
      __APP_VERSION__: JSON.stringify(buildVersion()),
      __BUILD_DATE__: JSON.stringify(new Date().toISOString().slice(0, 10)),
    },
    resolve: {
      alias: {
        '~/': `${path.resolve(import.meta.dirname, 'src')}/`,
      },
    },

    plugins: [
      vitePluginFirmwareIndex(),

      Vue({
        include: [/\.vue$/, /\.md$/],
        template: {
          compilerOptions: {
            isCustomElement: tag => ['stripe-buy-button'].includes(tag),
          },
        },
      }),

      // https://router.vuejs.org/file-based-routing/
      VueRouter({
        extensions: ['.vue', '.md'],
        dts: 'src/typed-router.d.ts',
      }),

      // https://github.com/loicduong/vite-plugin-vue-layouts-next
      Layouts(),

      // https://github.com/antfu/unplugin-auto-import
      AutoImport({
        imports: [
          'vue',
          'vue-i18n',
          unheadVueComposablesImports,
          '@vueuse/core',
          VueRouterAutoImports,
        ],
        dts: 'src/auto-imports.d.ts',
        dirs: [
          'src/composables',
          'src/stores',
        ],
        vueTemplate: true,
      }),

      // https://github.com/antfu/unplugin-vue-components
      Components({
        // allow auto load markdown components under `./src/components/`
        extensions: ['vue', 'md'],
        // allow auto import and register components used in markdown
        include: [/\.vue$/, /\.vue\?vue/, /\.md$/],
        dts: 'src/components.d.ts',
      }),

      // https://github.com/antfu/unocss
      // see uno.config.ts for config
      Unocss(),

      // https://github.com/unplugin/unplugin-vue-markdown
      // Don't need this? Try vitesse-lite: https://github.com/antfu/vitesse-lite
      Markdown({
        wrapperClasses: 'prose prose-sm m-auto text-left',
        headEnabled: true,
        async markdownItSetup(md) {
          md.use(LinkAttributes as any, {
            matcher: (link: string) => /^https?:\/\//.test(link),
            attrs: {
              target: '_blank',
              rel: 'noopener',
            },
          })
          md.use(await Shiki({
            defaultColor: false,
            themes: {
              light: 'vitesse-light',
              dark: 'vitesse-dark',
            },
          }) as any)
        },
      }),

      // https://github.com/antfu/vite-plugin-pwa
      VitePWA({
        registerType: 'prompt',
        workbox: {
          // vue-3d-loader ships a loader per 3D format; ours are all STL. The
          // others are never requested, so keep their 2 MB out of the offline cache.
          globIgnores: ['**/node_modules/**/*', '**/{Collada,DDS,DRACO,FBX,GLTF,MTL}Loader-*.js'],
        },
        includeAssets: ['favicon.svg', 'safari-pinned-tab.svg'],
        manifest: {
          name: 'FlyBeeperMiniBT',
          short_name: 'FBminiBT',
          theme_color: '#ffffff',
          icons: [
            {
              src: '/pwa-192x192.png',
              sizes: '192x192',
              type: 'image/png',
            },
            {
              src: '/pwa-512x512.png',
              sizes: '512x512',
              type: 'image/png',
            },
            {
              src: '/pwa-512x512.png',
              sizes: '512x512',
              type: 'image/png',
              purpose: 'any maskable',
            },
          ],
        },
      }),

      // https://github.com/intlify/bundle-tools/tree/main/packages/unplugin-vue-i18n
      VueI18n({
        runtimeOnly: true,
        compositionOnly: true,
        fullInstall: true,
        include: [path.resolve(import.meta.dirname, 'locales/**')],
      }),

      // https://github.com/feat-agency/vite-plugin-webfont-dl
      WebfontDownload(),

      // https://github.com/webfansplz/vite-plugin-vue-devtools
      VueDevTools(),
    ],

    // https://github.com/vitest-dev/vitest
    test: {
      include: ['test/**/*.test.ts'],
      environment: 'jsdom',
    },

    // https://github.com/antfu/vite-ssg
    ssgOptions: {
      script: 'async',
      formatting: 'minify',
      beastiesOptions: {
        reduceInlineStyles: false,
      },
      onFinished() {
        generateSitemap({
          hostname: 'https://config.flybeeper.com/',
          // Only a shell for /update/firmware/<sku>, see public/_redirects.
          exclude: ['/update/firmware'],
        })
        // Cloudflare Pages serves dist/404.html for anything it cannot match.
        // Handing it the prerendered shell keeps the pages/[...all].vue screen
        // (and the app chrome) on unknown URLs while the status stays an
        // honest 404 — which is also what makes a missing /assets/* bundle
        // fail loudly instead of masquerading as HTML. See public/_redirects.
        copyFileSync('dist/index.html', 'dist/404.html')
      },
    },

    ssr: {
      // TODO: workaround until they support native ESM
      noExternal: ['workbox-window', /vue-i18n/],
    },
  }
})
