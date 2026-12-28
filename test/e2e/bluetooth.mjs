// Drives the built app against a virtual mini BT in headless Chrome.
// Usage: node test/e2e/bluetooth.mjs [dist]
import assert from 'node:assert/strict'
import process from 'node:process'
import { DEVKEY_SIGN, launch, serve, SIM, VARIO, virtualDevice, watchdog, watchErrors } from './harness.mjs'

const SILENT = 'daadb8a9-a566-450e-97d0-990a0c8487dd'
const VOLUME = '67f82d94-2b2a-4123-81c9-058e460c3d01'
const sleep = ms => new Promise(r => setTimeout(r, ms))
const { url, close } = await serve(process.argv[2] ?? 'dist')

const online = page => page.waitForSelector('.pill--on', { timeout: 20000 })
const offline = page => page.waitForSelector('.pill--off', { timeout: 10000 })
const click = (page, sel) => page.waitForSelector(sel, { timeout: 5000 }).then(() => page.$eval(sel, el => el.click()))
const realClick = (page, sel) => page.waitForSelector(sel, { visible: true, timeout: 5000 }).then(el => el.click())
const text = (page, sel) => page.$eval(sel, el => el.textContent.trim()).catch(() => null)
/** Client-side navigation — a reload would drop the emulated link. */
const go = (page, to) => page.evaluate(p => document.querySelector('#app').__vue_app__.config.globalProperties.$router.push(p), to)
const store = (page, id) => page.evaluate(i => JSON.parse(JSON.stringify(document.querySelector('#app').__vue_app__.config.globalProperties.$pinia.state.value[i], (k, v) => ['device', 'bleCharacteristics', 'characteristic'].includes(k) ? undefined : v)), id)

watchdog(90_000)
const browsers = new Set()
async function open(route = '/cockpit', opts) {
  const browser = await launch()
  browsers.add(browser)
  const page = await browser.newPage()
  await page.setViewport({ width: 1100, height: 900 })
  const errors = watchErrors(page)
  const dev = await virtualDevice(page, opts)
  await page.goto(url + route, { waitUntil: 'networkidle0' })
  return { browser, page, errors, dev }
}

const scenarios = {
  'pairing from the home page lands in the cockpit with device data': async function () {
    const s = await open('/')
    await s.dev.pick(() => realClick(s.page, '.wizard__cta-row button'))
    await online(s.page)
    assert.equal(new URL(s.page.url()).pathname, '/cockpit')
    const bt = await store(s.page, 'bluetoothStore')
    assert.equal(bt.dis.firmwareRevisionString.value, '0.22.0')
    assert.deepEqual(bt.incompleteChars, [])
    assert.equal(bt.fetchProgress, bt.fetchTotal)
    assert.ok(!s.dev.reads.includes(DEVKEY_SIGN), 'signature was read as a setting')
    return s
  },
  'live data is subscribed in the cockpit and released after leaving': async function () {
    const s = await open()
    await s.dev.pick(() => realClick(s.page, '.pill'))
    await online(s.page)
    await sleep(500)
    assert.ok([...s.dev.subscribed].some(u => u.startsWith('00002a6d')), 'pressure not subscribed')
    await go(s.page, '/settings/behaviour')
    await sleep(3000)
    // Battery stays on: the diagnostics journal records it for the whole session.
    const left = [...s.dev.subscribed].filter(u => !u.startsWith('00002a19'))
    assert.deepEqual(left, [], 'still subscribed')
    return s
  },
  'a changed setting reaches the device and is confirmed': async function () {
    const s = await open('/settings/behaviour')
    await s.dev.pick(() => realClick(s.page, '.pill'))
    await online(s.page)
    await click(s.page, '.b-row button, .b-row [role=switch]')
    await realClick(s.page, '.panel__btn--signal:not(:disabled)')
    await s.page.waitForSelector('.panel__btn--signal:disabled', { timeout: 5000 })
    const w = s.dev.writes.filter(x => x.uuid === SILENT)
    assert.equal(w.length, 1)
    assert.equal(w[0].bytes[0], 0)
    assert.equal(await text(s.page, '.panel__errors'), null)
    return s
  },
  'a write the device refuses is shown, not reported as applied': async function () {
    const s = await open('/settings/behaviour')
    s.dev.hooks.onWrite = uuid => s.dev.values.get(uuid)
    await s.dev.pick(() => realClick(s.page, '.pill'))
    await online(s.page)
    await click(s.page, '.b-row button, .b-row [role=switch]')
    await realClick(s.page, '.panel__btn--signal:not(:disabled)')
    await s.page.waitForSelector('.panel__errors', { timeout: 5000 })
    s.errors.splice(0, s.errors.length, ...s.errors.filter(e => !/apply failed/.test(e)))
    return s
  },
  'one failed read is retried and leaves no hole': async function () {
    const s = await open()
    let failed = 0
    s.dev.hooks.onRead = uuid => (uuid === VOLUME && failed++ < 1 ? 0x0E : undefined)
    await s.dev.pick(() => realClick(s.page, '.pill'))
    await online(s.page)
    assert.deepEqual((await store(s.page, 'bluetoothStore')).incompleteChars, [])
    s.errors.length = 0
    return s
  },
  'disconnect button and reconnecting afterwards': async function () {
    const s = await open()
    await s.dev.pick(() => realClick(s.page, '.pill'))
    await online(s.page)
    await realClick(s.page, '.pill')
    await offline(s.page)
    // The banner's Reconnect goes through getDevices(), without a chooser.
    await sleep(500)
    await realClick(s.page, '.disc .btn-primary--ink')
    await online(s.page)
    return s
  },
  'link lost while connected: banner, and demo settings come back': async function () {
    const s = await open()
    await s.dev.pick(() => realClick(s.page, '.pill'))
    await online(s.page)
    await s.dev.drop()
    await offline(s.page)
    await sleep(500)
    assert.equal((await store(s.page, 'settingsStore')).currentSlot, '__demo__')
    return s
  },
  'link lost while settings are being read is a clean failure': async function () {
    const s = await open()
    // Chrome's emulation never settles a request that is in flight when the link
    // drops, so drop it in a pause: a value that keeps failing makes the app wait
    // before its retry round.
    s.dev.hooks.onRead = uuid => (uuid === VOLUME ? 0x0E : undefined)
    await s.dev.pick(() => realClick(s.page, '.pill'))
    await s.page.waitForFunction(() => {
      const bt = document.querySelector('#app').__vue_app__.config.globalProperties.$pinia.state.value.bluetoothStore
      return bt.isFetching && bt.fetchTotal > 0 && bt.fetchProgress === bt.fetchTotal
    }, { timeout: 15000, polling: 20 })
    await s.dev.drop()
    await sleep(1500)
    const bt = await store(s.page, 'bluetoothStore')
    const st = await store(s.page, 'settingsStore')
    const bad = []
    if (bt.isConnected)
      bad.push('UI claims to be connected')
    if (bt.isFetching || bt.isConnecting)
      bad.push('stuck in progress')
    if (/undefined|null|Cannot read/.test(bt.errorMessage))
      bad.push(`raw exception shown to the pilot: ${bt.errorMessage}`)
    if (!bt.errorMessage)
      bad.push('no explanation shown')
    if (st.currentSlot !== '__demo__')
      bad.push(`settings slot left at ${st.currentSlot}`)
    if (st.lastDeviceSnapshot)
      bad.push(`partial device snapshot stored in ${st.currentSlot}`)
    assert.deepEqual(bad, [])
    // Retrying from the banner opens the chooser again. (The emulated device
    // itself is gone after a drop, so there is nothing left to pick.)
    const [prompt] = await Promise.all([s.page.waitForDevicePrompt({ timeout: 8000 }), realClick(s.page, '.err .btn-primary--ink')])
    await prompt.cancel()
    s.errors.length = 0
    return s
  },
  'cancel during reading, then a normal connect': async function () {
    const s = await open()
    s.dev.hooks.onRead = () => sleep(60)
    await s.dev.pick(() => realClick(s.page, '.pill'))
    await s.page.waitForFunction(() => document.querySelector('#app').__vue_app__.config.globalProperties.$pinia.state.value.bluetoothStore.fetchProgress > 1, { timeout: 15000 })
    await realClick(s.page, '.pill')
    await offline(s.page)
    await sleep(1500)
    const bt = await store(s.page, 'bluetoothStore')
    assert.equal(bt.isConnected, false)
    assert.equal(bt.errorMessage, '')
    s.dev.hooks.onRead = undefined
    await s.dev.pick(() => realClick(s.page, '.pill'))
    await online(s.page)
    s.errors.length = 0
    return s
  },
  'dismissing the chooser changes nothing': async function () {
    const s = await open()
    const [prompt] = await Promise.all([s.page.waitForDevicePrompt({ timeout: 8000 }), realClick(s.page, '.pill')])
    await prompt.cancel()
    await offline(s.page)
    assert.equal((await store(s.page, 'bluetoothStore')).errorMessage, '')
    return s
  },
  'edits left unapplied are offered again on reconnect': async function () {
    const s = await open('/settings/behaviour')
    await s.dev.pick(() => realClick(s.page, '.pill'))
    await online(s.page)
    await click(s.page, '.b-row button, .b-row [role=switch]')
    await realClick(s.page, '.pill')
    await offline(s.page)
    await sleep(500)
    await realClick(s.page, '.disc .btn-primary--ink')
    await s.page.waitForSelector('.modal-diff__row', { timeout: 10000 })
    assert.equal((await s.page.$$('.modal-diff__row')).length, 1)
    await realClick(s.page, '.modal-btn--signal')
    await s.page.waitForFunction(() => !document.querySelector('.modal-sheet'), { timeout: 5000 })
    assert.equal(s.dev.writes.filter(x => x.uuid === SILENT).at(-1).bytes[0], 0)
    return s
  },
  'simulator drives the device': async function () {
    const s = await open('/settings/audio')
    await s.dev.pick(() => realClick(s.page, '.pill'))
    await online(s.page)
    // Preview source: device
    await click(s.page, '.seg__option[role=radio]')
    const track = await s.page.waitForSelector('.climb-slider__track', { visible: true })
    await track.click()
    await sleep(800)
    assert.ok(s.dev.writes.some(x => x.uuid === SIM && x.bytes.readInt16LE() !== 0), 'nothing written to the simulator')
    return s
  },
  'switching the sound from browser to device and back': async function () {
    const s = await open('/settings/audio')
    await s.dev.pick(() => realClick(s.page, '.pill'))
    await online(s.page)
    const pickSource = n => realClick(s.page, `.seg[aria-label="Audio source"] .seg__option:nth-child(${n})`)
    const lastSim = () => s.dev.writes.filter(x => x.uuid === SIM).at(-1)?.bytes.readInt16LE()
    await pickSource(2)
    const track = await s.page.waitForSelector('.climb-slider__track', { visible: true })
    await track.click()
    await sleep(500)
    assert.equal(lastSim(), undefined, 'browser preview must not touch the device')
    await pickSource(1)
    await sleep(500)
    assert.ok(lastSim() > 0, `device got ${lastSim()} after the switch`)
    await pickSource(2)
    await sleep(500)
    assert.equal(lastSim(), 0, 'device left in simulation')
    return s
  },
  'sound page with the simulation off draws the device vario': async function () {
    const s = await open('/settings/audio')
    await s.dev.pick(() => realClick(s.page, '.pill'))
    await online(s.page)
    await sleep(1000)
    assert.ok(s.dev.subscribed.has(VARIO), 'vario not subscribed')
    // CDP cannot emit notifications: hand the values to the app's own subscribers.
    const notify = v => s.page.evaluate((uuid, x) => document.querySelector('#app').__vue_app__.config.globalProperties.$pinia.state.value.bluetoothStore.bleCharacteristics.find(c => c.characteristic.uuid === uuid).notifySubscribers(x), VARIO, v)
    for (const v of [0.4, 1.2, 1.8]) {
      await notify(v)
      await sleep(200)
    }
    assert.match(await text(s.page, '.lab__vario'), /^\+1\.80/)
    assert.ok(await s.page.$('.ctrl__live'), 'no note that the vario is live')
    assert.ok(!s.dev.writes.some(x => x.uuid === SIM && x.bytes.readInt16LE() !== 0), 'live vario was written to the simulator')
    if (process.env.E2E_SHOT)
      await s.page.screenshot({ path: process.env.E2E_SHOT, fullPage: true })
    // The slider takes over again.
    const track = await s.page.waitForSelector('.climb-slider__track', { visible: true })
    await track.click()
    await sleep(1000)
    assert.equal(await s.page.$('.ctrl__live'), null)
    assert.doesNotMatch(await text(s.page, '.lab__vario'), /1\.80 m/)
    await go(s.page, '/settings/behaviour')
    await sleep(3000)
    assert.ok(!s.dev.subscribed.has(VARIO), 'vario still streaming after leaving')
    return s
  },
}

const only = process.env.E2E_ONLY
const queue = Object.entries(scenarios).filter(([n]) => !only || n.includes(only))
let failures = 0
await Promise.all(Array.from({ length: 4 }, async () => {
  while (queue.length) {
    const [name, run] = queue.shift()
    try {
      const { browser, errors } = await run()
      await browser.close()
      assert.deepEqual([...new Set(errors)], [], 'browser errors')
      console.log(`ok    ${name}`)
    }
    catch (e) {
      failures++
      console.log(`FAIL  ${name}\n      ${String(e.message).split('\n').slice(0, 14).join('\n      ')}`)
    }
  }
}))
await Promise.all([...browsers].map(b => b.close().catch(() => {})))
close()
process.exit(failures ? 1 : 0)
