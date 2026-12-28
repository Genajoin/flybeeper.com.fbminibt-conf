import type { Ref } from 'vue'
import type { BleCharacteristic } from '~/utils/BleCharacteristic'
import { trimTrace } from '~/utils/traceStats'

export const VARIO_UUIDS = [
  'b4df8385-16d2-4037-b2ed-2e14e1f4fa27', // vario by pressure
  '830ff7a0-367a-40e7-9038-4f00bda31f84', // vario by altitude
]
export const PRESSURE_UUID = '00002a6d-0000-1000-8000-00805f9b34fb'

/**
 * Latest number notified by a characteristic, or null without one. Subscribes
 * while the calling component is mounted and lets go afterwards, so the device
 * stops streaming (see BleCharacteristic.unsubscribe).
 *
 * Uses the per-char subscriber pattern (ch.subscribe(cb)) — pushing into a
 * local ref — because writing back to ch.formattedValue inside the GATT
 * notification handler does NOT propagate through Vue reactivity (the
 * handler closes over the raw instance, not the Pinia proxy).
 */
export function useLiveCharacteristic(find: () => BleCharacteristic | undefined): Ref<number | null> {
  const live = ref<number | null>(null)

  watch(find, async (ch, _prev, onCleanup) => {
    live.value = null
    if (!ch)
      return
    let active = true
    const cb = (v: unknown) => {
      live.value = typeof v === 'number' ? v : null
    }
    ch.subscribe(cb)
    onCleanup(() => {
      active = false
      ch.unsubscribe(cb)
    })
    if (!ch.isNotified && !ch.isBlockNotify) {
      try {
        await ch.initialize()
        if (active)
          await ch.subscribeToNotifications()
      }
      catch { /* best-effort */ }
    }
    // Seed from current snapshot in case we connected before mounting.
    if (active && live.value === null && typeof ch.formattedValue === 'number')
      live.value = ch.formattedValue
  }, { immediate: true })

  return live
}

/** Barometric altitude from pressure (ISA, sea-level 1013.25 hPa). */
function altFromPressurePa(pa: number): number {
  return 44330 * (1 - (pa / 101325) ** (1 / 5.255))
}

const DERIV_WINDOW_MS = 1200

/** Vario trace (m/s) derived from pressure: altitude slope over a ~1.2 s sliding window. */
export function usePressureVario(pressure: Ref<number | null>) {
  const samples = ref<{ t: number, h: number, v: number }[]>([])

  watch(pressure, (pa) => {
    if (typeof pa !== 'number')
      return
    const now = performance.now()
    const h = altFromPressurePa(pa)
    // Provisional vario: derivative against the oldest in-window sample.
    let v = 0
    const cutoff = now - DERIV_WINDOW_MS
    const anchor = samples.value.find(s => s.t >= cutoff) ?? samples.value[0]
    if (anchor) {
      const dt = (now - anchor.t) / 1000
      if (dt > 0.2)
        v = (h - anchor.h) / dt
    }
    samples.value.push({ t: now, h, v })
    trimTrace(samples.value, now)
  })

  const vario = computed<number | null>(() =>
    samples.value.length < 2 ? null : samples.value[samples.value.length - 1].v)

  return { samples, vario }
}

/**
 * The connected device's own vario, m/s; null without a device or before its
 * first reading. Pressure is only subscribed on devices with no vario
 * characteristic.
 */
export function useLiveVario() {
  const bt = useBluetoothStore()
  const byUuid = (uuids: string[]) =>
    bt.bleCharacteristics.find(c => uuids.includes(c.characteristic.uuid)) as BleCharacteristic | undefined
  // Not before the settings are read: that burst needs the link to itself.
  const nativeChar = computed(() => (bt.isConnected ? byUuid(VARIO_UUIDS) : undefined))
  const pressureChar = computed(() => (bt.isConnected && !nativeChar.value ? byUuid([PRESSURE_UUID]) : undefined))
  const native = useLiveCharacteristic(() => nativeChar.value)
  const derived = usePressureVario(useLiveCharacteristic(() => pressureChar.value)).vario
  return computed<number | null>(() => {
    if (nativeChar.value)
      return native.value
    return pressureChar.value ? derived.value : null
  })
}
