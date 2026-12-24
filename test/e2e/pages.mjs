// Opens every prerendered page in every language and fails on anything the
// browser complains about. Usage: node test/e2e/pages.mjs [dist]
import { readdirSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { launch, serve, watchdog, watchErrors } from './harness.mjs'

const dist = process.argv[2] ?? 'dist'
const routes = readdirSync(dist, { recursive: true })
  .filter(f => f.endsWith('.html') && f !== '404.html')
  .map(f => `/${f.split(path.sep).join('/').replace(/\.html$/, '')}`.replace(/\/index$/, '') || '/')
routes.push('/no-such-page', '/update/firmware/fbminibt', '/update/firmware/fbfv')

watchdog(120_000)
const { url, close } = await serve(dist)
const browser = await launch()
const jobs = ['en', 'ru', 'de'].flatMap(lang => routes.map(route => ({ lang, route })))
const total = jobs.length
const problems = []

async function visit({ lang, route }) {
  const ctx = await browser.createBrowserContext()
  const page = await ctx.newPage()
  try {
    await page.setViewport({ width: 390, height: 844 })
    await page.evaluateOnNewDocument(l => Object.defineProperty(navigator, 'language', { get: () => l }), lang)
    const errors = watchErrors(page)
    await page.goto(url + route, { waitUntil: 'load', timeout: 20000 })
    await page.waitForFunction(() => document.querySelector('#app')?.__vue_app__, { timeout: 10000 })
      .catch(() => errors.push('the app never mounted'))
    await page.waitForNetworkIdle({ idleTime: 300, timeout: 8000 }).catch(() => errors.push('network never went idle'))
    const seen = await page.evaluate(() => ({
      lang: document.documentElement.lang,
      text: document.querySelector('#app')?.textContent ?? '',
      overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      broken: [...document.images].filter(i => i.complete && !i.naturalWidth && i.src).map(i => i.src),
      title: document.title,
    }))
    if (seen.lang !== lang)
      errors.push(`lang is ${seen.lang}`)
    if (seen.text.trim().length < 8)
      errors.push('page is blank')
    const rawKeys = seen.text.match(/\b(?:sett|pair|dashboard|diag|home|msg|local|lab|update)\.[a-z][\w-]+/g)
    if (rawKeys)
      errors.push(`untranslated keys: ${[...new Set(rawKeys)].join(', ')}`)
    if (seen.overflow > 1)
      errors.push(`scrolls sideways by ${seen.overflow}px at 390px`)
    for (const src of seen.broken)
      errors.push(`broken image ${src}`)
    if (!seen.title)
      errors.push('no <title>')
    // The 404 page answering 404 is the correct behaviour.
    const real = errors.filter(e => !(route === '/no-such-page' && /status of 404/.test(e)))
    if (real.length)
      problems.push(`${lang} ${route}\n   ${[...new Set(real)].join('\n   ')}`)
  }
  catch (e) {
    problems.push(`${lang} ${route}\n   ${e.message}`)
  }
  finally {
    await ctx.close()
  }
}

await Promise.all(Array.from({ length: 6 }, async () => {
  while (jobs.length)
    await visit(jobs.shift())
}))

// A translation that arrives late must delay the app, not kill it.
{
  const page = await browser.newPage()
  const errors = watchErrors(page)
  await page.setRequestInterception(true)
  page.on('request', r => /\/(?:en|ru|de)-[^/]*\.js$/.test(r.url()) ? setTimeout(() => r.continue(), 2000) : r.continue())
  await page.goto(url, { waitUntil: 'load' })
  await page.waitForFunction(() => document.querySelector('#app')?.__vue_app__ && document.querySelector('#app').textContent.length > 100, { timeout: 8000 })
    .catch(() => errors.push('the app never mounted'))
  if (errors.length)
    problems.push(`slow translation\n   ${errors.join('\n   ')}`)
}
await browser.close()
close()
console.log(problems.sort().join('\n'))
console.log(`${total} page views, ${problems.length} with problems`)
process.exit(problems.length ? 1 : 0)
