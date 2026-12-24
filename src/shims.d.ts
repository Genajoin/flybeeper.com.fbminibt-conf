declare interface Window {
  // extend the window
}

/** Injected by vite `define` — true in dev/serve, false in production builds. */
declare const __DEBUG__: boolean

/** Injected by vite `define` — short commit hash of this build, `+` if built dirty. */
declare const __APP_VERSION__: string

/** Injected by vite `define` — build date, YYYY-MM-DD. */
declare const __BUILD_DATE__: string

// with unplugin-vue-markdown, markdown files can be treated as Vue components
declare module '*.md' {
  import type { DefineComponent } from 'vue'

  const component: DefineComponent<object, object, any>
  export default component
}

declare module '*.vue' {
  import type { DefineComponent } from 'vue'

  const component: DefineComponent<object, object, any>
  export default component
}

// Ships no types; only used as a markdown-it plugin in vite.config.ts.
declare module 'markdown-it-link-attributes'
