<script setup lang="ts">
import type { BleCharacteristic } from '~/utils/BleCharacteristic'
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { formatSpanSec, sparkGeometry, traceStats, trimTrace } from '~/utils/traceStats'

const bt = useBluetoothStore()
const { t } = useI18n()

// Map standard BLE UUIDs to dashboard cells.
const ALT_UUID = '00002a6c-0000-1000-8000-00805f9b34fb'
const PRESS_UUID = '00002a6d-0000-1000-8000-00805f9b34fb'
const TEMP_UUID = '00002a6e-0000-1000-8000-00805f9b34fb'
const BAT_UUID = 'b0c889e8-16d2-45ef-b615-387f6bca2370'
const BAT_LVL_UUID = '00002a19-0000-1000-8000-00805f9b34fb'

const WANT_UUIDS = [ALT_UUID, PRESS_UUID, TEMP_UUID, BAT_UUID, BAT_LVL_UUID]

interface CellState {
  /** Live value pushed by the GATT notification subscriber. */
  value: number | null
  /** Trace behind the per-cell sparkline — last TRACE_MAX_POINTS samples. */
  trace: { t: number, v: number }[]
}

const cells = ref<Record<string, CellState>>(
  Object.fromEntries(WANT_UUIDS.map(u => [u, { value: null, trace: [] }])),
)

const subs = new Map<string, { ch: BleCharacteristic, cb: (v: unknown) => void }>()

function pushTrace(uuid: string, v: number) {
  const c = cells.value[uuid]
  const now = performance.now()
  c.value = v
  c.trace.push({ t: now, v })
  trimTrace(c.trace, now)
}

async function attach(ch: BleCharacteristic) {
  const uuid = ch.characteristic.uuid
  if (subs.has(uuid))
    return
  const cb = (v: unknown) => {
    if (typeof v === 'number')
      pushTrace(uuid, v)
  }
  ch.subscribe(cb)
  subs.set(uuid, { ch, cb })
  if (!ch.isNotified && !ch.isBlockNotify && ch.characteristic.properties?.notify) {
    try {
      await ch.initialize()
      await ch.subscribeToNotifications()
    }
    catch { /* best-effort */ }
  }
  if (typeof ch.formattedValue === 'number')
    pushTrace(uuid, ch.formattedValue)
}

function detach(uuid: string) {
  const s = subs.get(uuid)
  if (!s)
    return
  s.ch.unsubscribe(s.cb)
  subs.delete(uuid)
}

// Resolve each wanted UUID to a live BleCharacteristic (or undefined).
// A getter over the raw bleCharacteristics array doesn't fire when the store
// pushes new chars onto it (same array reference) — using a computed that
// runs .find() per UUID registers per-element deps via the proxy, so the
// computed re-evaluates whenever the store adds, replaces, or removes a
// characteristic. This is the same pattern VarioReading uses.
const wantedChars = computed<(BleCharacteristic | undefined)[]>(() =>
  WANT_UUIDS.map(
    u => bt.bleCharacteristics.find(c => c.characteristic.uuid === u) as BleCharacteristic | undefined,
  ),
)

watch(wantedChars, (chars) => {
  for (let i = 0; i < WANT_UUIDS.length; i++) {
    const uuid = WANT_UUIDS[i]
    const ch = chars[i]
    const existing = subs.get(uuid)
    if (ch) {
      // Reconnect can produce a new BleCharacteristic instance for the same
      // UUID; detach the stale subscriber before re-attaching.
      if (existing && existing.ch !== ch) {
        existing.ch.unsubscribe(existing.cb)
        subs.delete(uuid)
      }
      void attach(ch)
    }
    else if (existing) {
      detach(uuid)
    }
  }
}, { immediate: true })

onBeforeUnmount(() => {
  for (const uuid of [...subs.keys()])
    detach(uuid)
})

// Barometric altitude from pressure (ISA, sea-level 1013.25 hPa).
function altFromPressurePa(pa: number): number {
  return 44330 * (1 - (pa / 101325) ** (1 / 5.255))
}

const altDirect = computed(() => cells.value[ALT_UUID].value)
const pressPa = computed(() => cells.value[PRESS_UUID].value)
const alt = computed(() => {
  if (altDirect.value !== null)
    return altDirect.value
  if (pressPa.value !== null)
    return altFromPressurePa(pressPa.value)
  return null
})
const temp = computed(() => cells.value[TEMP_UUID].value)
// Voltage where the device reports it, the standard level in percent otherwise.
const batIsVolts = computed(() => cells.value[BAT_UUID].value !== null)
const bat = computed(() => batIsVolts.value ? cells.value[BAT_UUID].value : cells.value[BAT_LVL_UUID].value)

function fmt(v: number | null, digits = 1): string {
  return v === null ? '—' : v.toFixed(digits)
}

// Scale of the sparkline, pinned to three corners of the cell instead of a row
// under the readout: the sparkline auto-fits its own min/max, so the same-
// looking wiggle can be 0.2 Pa or 40 Pa. A single row does not fit a
// half-width cell once the numbers get as long as pressure in pascals — it
// wrapped and squeezed the readout. In the corners each number keeps its own
// space: max top-right, min bottom-right, window length bottom-left.
interface Corners { min: string, max: string, span: string }
function traceCorners(trace: { t: number, v: number }[], digits: number): Corners | null {
  const st = traceStats(trace)
  if (!st)
    return null
  return {
    min: `${t('dashboard.trace-min')} ${st.min.toFixed(digits)}`,
    max: `${t('dashboard.trace-max')} ${st.max.toFixed(digits)}`,
    span: `${t('dashboard.trace-span')} ${formatSpanSec(st.spanSec)}`,
  }
}

const cellViews = computed(() => [
  {
    label: t('dashboard.alt'),
    value: fmt(alt.value, 0),
    unit: 'M',
    digits: 0,
    trace: cells.value[ALT_UUID].trace.length > 1
      ? cells.value[ALT_UUID].trace
      : cells.value[PRESS_UUID].trace.map(p => ({ t: p.t, v: altFromPressurePa(p.v) })),
  },
  {
    label: t('dashboard.press'),
    value: fmt(pressPa.value, 1),
    unit: 'PA',
    digits: 1,
    trace: cells.value[PRESS_UUID].trace,
  },
  {
    label: t('dashboard.temp'),
    value: fmt(temp.value, 0),
    unit: '°C',
    digits: 0,
    trace: cells.value[TEMP_UUID].trace,
  },
  {
    label: t('dashboard.bat'),
    value: fmt(bat.value, batIsVolts.value ? 2 : 0),
    unit: batIsVolts.value ? 'V' : '%',
    digits: batIsVolts.value ? 2 : 0,
    trace: cells.value[batIsVolts.value ? BAT_UUID : BAT_LVL_UUID].trace,
  },
].map(c => ({ ...c, spark: sparkGeometry(c.trace), corners: traceCorners(c.trace, c.digits) })))
</script>

<template>
  <div class="stats">
    <div
      v-for="(s, i) in cellViews"
      :key="s.label"
      class="stats__cell"
      :class="{
        'stats__cell--bordr': i % 2 === 0,
        'stats__cell--bordb': i < 2,
      }"
    >
      <svg
        v-if="s.spark"
        class="stats__spark"
        viewBox="0 0 100 100"
        preserveAspectRatio="none"
        aria-hidden="true"
      >
        <path :d="s.spark.path" />
      </svg>
      <!-- Dots as positioned elements, not <circle>: the svg is stretched by
           preserveAspectRatio="none", which would squash a circle into an
           ellipse. -->
      <template v-if="s.spark">
        <i
          class="stats__dot stats__dot--max"
          :style="{ left: `${s.spark.max.x}%`, top: `${s.spark.max.y}%` }"
        />
        <i
          class="stats__dot stats__dot--min"
          :style="{ left: `${s.spark.min.x}%`, top: `${s.spark.min.y}%` }"
        />
      </template>
      <CkEyebrow color="var(--ck-dim)">
        {{ s.label }}
      </CkEyebrow>
      <div class="stats__value-row">
        <span class="stats__value">{{ s.value }}</span>
        <span class="stats__unit">{{ s.unit }}</span>
      </div>
      <template v-if="s.corners">
        <span class="stats__corner stats__corner--tr">{{ s.corners.max }}</span>
        <span class="stats__corner stats__corner--br">{{ s.corners.min }}</span>
        <span class="stats__corner stats__corner--bl">{{ s.corners.span }}</span>
      </template>
    </div>
  </div>
</template>

<style scoped>
.stats {
  display: grid;
  grid-template-columns: 1fr 1fr;
}

.stats__cell {
  background: var(--ck-paper);
  /* Bottom padding leaves the corner row its own band, so the readout never
     collides with it; min-height keeps that band off the readout in the
     shortest cells. */
  padding: 12px 16px 18px;
  min-height: 96px;
  position: relative;
  overflow: hidden;
}

.stats__cell--bordr {
  border-right: var(--ck-stroke-rule) solid var(--ck-ink);
}

.stats__cell--bordb {
  border-bottom: var(--ck-stroke-rule) solid var(--ck-ink);
}

.stats__spark {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  pointer-events: none;
  opacity: 0.16;
}

.stats__dot {
  position: absolute;
  width: 5px;
  height: 5px;
  margin: -2.5px 0 0 -2.5px;
  border-radius: 50%;
  pointer-events: none;
  opacity: 0.75;
}

.stats__dot--max {
  background: var(--ck-signal);
}

.stats__dot--min {
  background: var(--ck-cold);
}

.stats__spark path {
  fill: none;
  stroke: var(--ck-signal);
  stroke-width: 1.5;
  vector-effect: non-scaling-stroke;
}

.stats__value-row {
  display: flex;
  align-items: baseline;
  gap: 5px;
  margin-top: 4px;
  position: relative;
}

.stats__value {
  font-family: var(--ck-font-display);
  font-weight: 700;
  font-size: 26px;
  letter-spacing: -0.8px;
  line-height: 1;
  font-variant-numeric: tabular-nums;
}

.stats__corner {
  position: absolute;
  font-family: var(--ck-font-mono);
  font-size: 9px;
  font-weight: 700;
  line-height: 1;
  color: var(--ck-dim);
  letter-spacing: 0.3px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.stats__corner--tr {
  top: 4px;
  right: 5px;
}

.stats__corner--br {
  bottom: 4px;
  right: 5px;
}

.stats__corner--bl {
  bottom: 4px;
  left: 5px;
}

.stats__unit {
  font-family: var(--ck-font-mono);
  font-size: 10px;
  color: var(--ck-dim);
  font-weight: 700;
  letter-spacing: 1px;
}
</style>
