/**
 * Simulation-mode helpers shared between the /settings/simulator page and the
 * global SimulationBanner. The simulator characteristic (904baf04-…0002) takes
 * an Int16 cm/s on the wire — same protocol the original legacy
 * SendSimulationVarioValue used. We write the buffer directly because
 * setFormattedValue() silently no-ops when the characteristic has no CPF
 * Presentation Format Descriptor (which the simulator characteristic doesn't
 * always expose), and that was making the page look like it worked while
 * nothing ever reached the device.
 */

import { gattOp } from '~/utils/gattQueue'
import { recordAction } from '~/utils/sessionJournal'

const SIM_UUID = '904baf04-5814-11ee-8c99-0242ac120002'

// Singleton write queue (module-scope so banner + page share state). Web
// Bluetooth rejects a writeValue with "GATT operation already in progress"
// if you fire a new one before the previous resolves. Slider drags can fire
// >50 Hz — way faster than the GATT round-trip — so we serialise writes and
// drop everything except the latest pending value. This is the classic
// "send latest, discard intermediate" pattern; matches the behaviour the
// user said was in the original code.
let writeInFlight = false
let pendingCmS: number | null = null

/**
 * Module-scope reactive ref tracking the simulator's "currently auditioned"
 * position in cm/s — regardless of whether the audio source is the device
 * or the in-browser synth. Set by SimulatorControls whenever the slider
 * moves; consumed by CurveEditor to draw the live position cursor across
 * the chart.
 *
 * Distinct from `valueMs` (which reflects what the device's sim characteristic
 * is set to and stays at 0 in browser mode). 0 means "no simulation".
 */
const previewCmS = ref(0)

/**
 * Simulator position while no device is connected. Module-scope so the banner
 * and the page agree, and deliberately NOT persisted into settings.local —
 * the simulator is a transient audition, not a setting.
 */
const offlineCmS = ref(0)

export function useSimulation() {
  const bt = useBluetoothStore()

  function getSimChar() {
    return bt.bleCharacteristics.find(c => c.characteristic.uuid === SIM_UUID)
  }

  /**
   * Current simulation value in m/s, or 0 if not simulating.
   *
   * Offline the value lives in this module (`offlineCmS`), NOT in
   * `settings.local`. It used to be persisted there under the non-UUID key
   * `buzzer_simulate_vario_value`: the device snapshot can never contain such
   * a key, so it registered as a permanent unsynced change and popped the
   * "unsaved changes" dialog on every single reconnect — with an entry no
   * Apply could ever clear.
   */
  const valueMs = computed<number>(() => {
    const ch = getSimChar()
    if (ch && typeof ch.formattedValue === 'number')
      return ch.formattedValue
    return offlineCmS.value / 100
  })

  const isActive = computed(() => valueMs.value !== 0)

  function dispatchWrite(cmS: number) {
    const ch = getSimChar()
    if (!ch || !ch.characteristic.service.device.gatt?.connected) {
      writeInFlight = false
      pendingCmS = null
      return
    }
    const buffer = new ArrayBuffer(2)
    new DataView(buffer).setInt16(0, cmS, true)
    writeInFlight = true
    // Through the shared queue, with its retries: a write that collides with
    // another request is refused, and switching the sound to the device is a
    // single write — losing it left the device silent.
    gattOp('simulator', () => ch.characteristic.writeValue(buffer))
      .catch(err => console.error('[sim] writeValue failed', err))
      .finally(() => {
        if (pendingCmS !== null && pendingCmS !== cmS) {
          const next = pendingCmS
          pendingCmS = null
          dispatchWrite(next)
        }
        else {
          pendingCmS = null
          writeInFlight = false
        }
      })
  }

  /**
   * Write the simulation value to the device. Always Int16 cm/s little-endian
   * straight to characteristic.writeValue(). Drops to a queue if a write is
   * already in flight so the BLE stack never sees a second writeValue before
   * the first resolves.
   */
  function setValueCmS(cmS: number, log = true) {
    // Reflect locally first so the slider/banner feel instant — UI lag must
    // not depend on BLE round-trip.
    const ch = getSimChar()
    if (ch)
      ch.formattedValue = cmS / 100
    offlineCmS.value = cmS
    // One journal entry per drag, with the range the pilot swept through.
    if (log) {
      const onDevice = bt.isConnected && !!ch
      recordAction(
        'simulator',
        `${onDevice ? 'device plays simulated vario' : 'simulator (no device connected)'}: ${(cmS / 100).toFixed(2)} m/s`,
        onDevice ? 'sim:device' : 'sim:offline',
        { v: cmS / 100, unit: 'm/s' },
      )
    }

    if (!bt.isConnected || !ch)
      return

    if (writeInFlight) {
      // Newest value wins; older pending value is discarded.
      pendingCmS = cmS
      return
    }
    dispatchWrite(cmS)
  }

  function stop() {
    // Its own entry, never folded into the drag before it.
    if (valueMs.value !== 0)
      recordAction('simulator', bt.isConnected ? 'device simulator stopped' : 'simulator stopped')
    setValueCmS(0, false)
  }

  return {
    valueMs,
    isActive,
    setValueCmS,
    stop,
    previewCmS,
  }
}
