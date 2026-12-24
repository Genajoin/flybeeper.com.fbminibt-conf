import type { UserModule } from './types'
import { setupLayouts } from 'virtual:generated-layouts'

import { ViteSSG } from 'vite-ssg'
// import Previewer from 'virtual:vue-component-preview'
import { routes } from 'vue-router/auto-routes'
import App from './App.vue'
import '@unocss/reset/tailwind.css'
import './styles/main.css'
import 'uno.css'

// const routes = setupLayouts(generatedRoutes)
const autoRoutes = setupLayouts(routes)
// const myRoutes = [  ...autoRoutes,  {}]

// https://github.com/antfu/vite-ssg
export const createApp = ViteSSG(
  App,
  {
    routes: autoRoutes,
    base: import.meta.env.BASE_URL,
  },
  async (ctx) => {
    // install all modules under `modules/` — all started in order, and all
    // finished before vite-ssg mounts the app. Without the wait a locale chunk
    // arriving later than the page chunk mounted the app before vue-i18n was
    // installed: useI18n() threw and the page went blank on a slow link.
    // One failing module (say, IndexedDB blocked) must not stop the mount.
    const modules = Object.values(import.meta.glob<{ install: UserModule }>('./modules/*.ts', { eager: true }))
    const results = await Promise.allSettled(modules.map(async m => m.install?.(ctx)))
    for (const r of results) {
      if (r.status === 'rejected')
        console.error('[boot] module install failed', r.reason)
    }
  },
)
