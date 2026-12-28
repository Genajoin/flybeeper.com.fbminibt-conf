// Shared plumbing for the headless-Chrome checks: a static server that answers
// like Cloudflare Pages and a virtual FlyBeeper built on CDP BluetoothEmulation.
import { Buffer } from 'node:buffer'
import { existsSync } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import http from 'node:http'
import path from 'node:path'
import process from 'node:process'
import puppeteer from 'puppeteer-core'
import { DEMO_SETTINGS, VIRTUAL_CPF_FORMAT } from '../../src/composables/useDemoSnapshot.ts'

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.xml': 'application/xml',
}

/** Static server with Cloudflare Pages' rules: `/x` → x.html, miss → 404.html + 404. */
export async function serve(dist) {
  const root = path.resolve(dist)
  const isFile = async f => existsSync(f) && (await stat(f)).isFile()
  const server = http.createServer(async (req, res) => {
    const url = decodeURIComponent(new URL(req.url, 'http://x').pathname)
    const base = path.join(root, path.normalize(url))
    let file = null
    // public/_redirects: /update/firmware/* is served by its shell.
    if (/^\/update\/firmware\/./.test(url))
      file = path.join(root, 'update/firmware.html')
    for (const f of file ? [] : url === '/' ? [path.join(root, 'index.html')] : [base, `${base}.html`, path.join(base, 'index.html')]) {
      if (f.startsWith(root) && await isFile(f)) {
        file = f
        break
      }
    }
    res.writeHead(file ? 200 : 404, { 'content-type': MIME[path.extname(file ?? '404.html')] ?? 'application/octet-stream' })
    res.end(await readFile(file ?? path.join(root, '404.html')))
  })
  await new Promise(r => server.listen(0, '127.0.0.1', r))
  return { url: `http://localhost:${server.address().port}`, close: () => server.close() }
}

/** Never hang a CI job: a wedged browser ends the run instead. */
export function watchdog(ms) {
  setTimeout(() => {
    console.error(`timed out after ${ms / 1000} s`)
    process.exit(1)
  }, ms).unref()
}

export function launch() {
  const executablePath = process.env.CHROME_PATH
    ?? ['/usr/bin/google-chrome', '/usr/bin/chromium', '/snap/bin/chromium'].find(p => existsSync(p))
  return puppeteer.launch({ executablePath, headless: true, protocolTimeout: 15000, args: ['--no-first-run', '--mute-audio', '--enable-unsafe-swiftshader', '--enable-features=WebBluetooth,WebBluetoothNewPermissionsBackend'] })
}

/** Everything a page complains about: exceptions, console errors, failed loads. */
export function watchErrors(page) {
  const errors = []
  page.on('pageerror', e => errors.push(`exception: ${e?.message ?? e}`))
  page.on('console', (m) => {
    if (m.type() === 'error')
      errors.push(`console: ${m.text()}`)
  })
  page.on('requestfailed', (r) => {
    // Navigating away aborts in-flight loads; that is not a defect.
    if (r.failure()?.errorText !== 'net::ERR_ABORTED')
      errors.push(`request: ${r.url()} ${r.failure()?.errorText}`)
  })
  return errors
}

const full = short => `0000${short}-0000-1000-8000-00805f9b34fb`
const FSS = '904baf04-5814-11ee-8c99-0242ac120000'
export const DEVKEY_SIGN = '904baf04-5814-11ee-8c99-0242ac120302'
export const VARIO = 'b4df8385-16d2-4037-b2ed-2e14e1f4fa27'
export const SIM = '904baf04-5814-11ee-8c99-0242ac120002'
const FANET_OR_TAS = /^(?:8d8e8809|f19422e2|108b855f|17a95752|8ef0c42e|9d9a9cd9|904baf04)/
const UNITS = { 'm/s': 0x2712, 'sec': 0x2703, 'Hz': 0x2722, 'Pa': 0x2724 }

function encode(value, { format, exponent }) {
  if (format === 0x1B)
    return Buffer.from(new Int16Array(value).buffer)
  const n = Math.round(Number(value) / 10 ** exponent)
  const b = Buffer.alloc({ 0x01: 1, 0x04: 1, 0x0C: 1, 0x0E: 2, 0x08: 4 }[format])
  if (format === 0x0E)
    b.writeInt16LE(n)
  else if (format === 0x08)
    b.writeUInt32LE(n)
  else
    b.writeInt8(n)
  return b
}

/**
 * A mini BT that lives in the browser's Bluetooth stack: real chooser, real
 * GATT calls, our answers. `hooks.onRead/onWrite(uuid, data)` may return a
 * Buffer (answer / stored value) or a number (ATT error code).
 */
export async function virtualDevice(page, { name = 'FBminiBT.E2E1', firmware = '0.22.0', address = '09:09:09:09:09:09' } = {}) {
  // The emulation domain lives on the browser target, not the page: it replaces
  // the adapter for the whole process, so use one browser per device.
  const cdp = await page.browser().target().createCDPSession()
  const send = (m, p) => cdp.send(`BluetoothEmulation.${m}`, p)
  const chars = new Map()
  const descriptors = new Map()
  const dev = { name, address, writes: [], reads: [], subscribed: new Set(), values: new Map(), hooks: {}, connects: 0 }

  await send('enable', { state: 'powered-on', leSupported: true })
  await send('simulatePreconnectedPeripheral', { address, name, manufacturerData: [], knownServiceUuids: [] })

  const safe = p => p.catch((e) => {
    // The page may be gone or the link down by the time we answer.
    if (process.env.E2E_DEBUG)
      console.error('[ble]', e.message)
  })

  cdp.on('BluetoothEmulation.gattOperationReceived', ({ type }) => {
    if (type === 'connection')
      dev.connects++
    safe(send('simulateGATTOperationResponse', { address, type, code: 0 }))
  })
  cdp.on('BluetoothEmulation.characteristicOperationReceived', async ({ characteristicId, type, data }) => {
    const uuid = chars.get(characteristicId)
    let code = 0
    let out
    if (type === 'read') {
      dev.reads.push(uuid)
      const r = await dev.hooks.onRead?.(uuid)
      if (typeof r === 'number')
        code = r
      out = (Buffer.isBuffer(r) ? r : dev.values.get(uuid) ?? Buffer.alloc(1)).toString('base64')
    }
    else if (type === 'write') {
      const bytes = Buffer.from(data ?? '', 'base64')
      dev.writes.push({ uuid, bytes })
      const r = await dev.hooks.onWrite?.(uuid, bytes)
      if (typeof r === 'number')
        code = r
      else
        dev.values.set(uuid, Buffer.isBuffer(r) ? r : bytes)
    }
    else if (type === 'subscribe-to-notifications') {
      dev.subscribed.add(uuid)
    }
    else {
      dev.subscribed.delete(uuid)
    }
    safe(send('simulateCharacteristicOperationResponse', { characteristicId, type, code, ...(out && code === 0 ? { data: out } : {}) }))
  })
  cdp.on('BluetoothEmulation.descriptorOperationReceived', ({ descriptorId, type }) => {
    const data = (descriptors.get(descriptorId) ?? Buffer.alloc(2)).toString('base64')
    safe(send('simulateDescriptorOperationResponse', { descriptorId, type, code: 0, ...(type === 'read' ? { data } : {}) }))
  })

  async function addService(serviceUuid, list) {
    const { serviceId } = await send('addService', { address, serviceUuid })
    for (const { uuid, value, props = { read: true }, cpf } of list) {
      const { characteristicId } = await send('addCharacteristic', { serviceId, characteristicUuid: uuid, properties: props })
      chars.set(characteristicId, uuid)
      if (value)
        dev.values.set(uuid, value)
      if (props.notify)
        await send('addDescriptor', { characteristicId, descriptorUuid: full('2902') })
      if (cpf) {
        const { descriptorId } = await send('addDescriptor', { characteristicId, descriptorUuid: full('2904') })
        const d = Buffer.alloc(7)
        d.writeUInt8(cpf.format, 0)
        d.writeInt8(cpf.exponent, 1)
        d.writeUInt16LE(UNITS[cpf.unit] ?? 0x2700, 2)
        d.writeUInt8(1, 4)
        descriptors.set(descriptorId, d)
      }
    }
  }

  await addService(full('180a'), [
    { uuid: full('2a24'), value: Buffer.from('FBminiBT') },
    { uuid: full('2a26'), value: Buffer.from(firmware) },
    { uuid: full('2a29'), value: Buffer.from('FlyBeeper') },
  ])
  const pressure = Buffer.alloc(4)
  pressure.writeUInt32LE(1013250)
  await addService(full('181a'), [{ uuid: full('2a6d'), value: pressure, props: { read: true, notify: true } }])
  await addService(full('1819'), [{ uuid: VARIO, props: { notify: true }, cpf: { format: 0x0E, exponent: -2, unit: 'm/s' } }])
  await addService(full('180f'), [{ uuid: full('2a19'), value: Buffer.from([87]), props: { read: true, notify: true } }])
  await addService(FSS, [
    ...Object.entries(VIRTUAL_CPF_FORMAT)
      .filter(([uuid]) => !FANET_OR_TAS.test(uuid))
      .map(([uuid, cpf]) => ({ uuid, cpf, value: encode(DEMO_SETTINGS[uuid], cpf), props: { read: true, write: true } })),
    { uuid: SIM, cpf: VIRTUAL_CPF_FORMAT[SIM], value: Buffer.alloc(2), props: { read: true, write: true } },
    // Device key (fw 0.32+): the signature is empty until a nonce is written.
    { uuid: '904baf04-5814-11ee-8c99-0242ac120301', value: Buffer.alloc(78, 3), props: { read: true } },
    { uuid: DEVKEY_SIGN, value: Buffer.alloc(0), props: { read: true, write: true, notify: true } },
  ])

  dev.encode = (uuid, v) => encode(v, VIRTUAL_CPF_FORMAT[uuid])
  dev.drop = () => send('simulateGATTDisconnection', { address })
  /** Click `trigger` and pick this device in the browser's chooser. */
  dev.pick = async (trigger) => {
    const [prompt] = await Promise.all([page.waitForDevicePrompt({ timeout: 8000 }), trigger()])
    const found = await prompt.waitForDevice(d => d.id === address, { timeout: 8000 })
    await prompt.select(found)
  }
  return dev
}
