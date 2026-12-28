// BleCharacteristic.ts

import log from 'loglevel'
import { VIRTUAL_CPF_FORMAT } from '~/composables/useDemoSnapshot'
import { gattOp } from '~/utils/gattQueue'
import { DeviceRejectedWriteError, outOfRangeDetail } from '~/utils/write-errors'

/**
 * Device-key signature (FBFANET/src/devkey/devkey.h, fw 0.32+). It sits in the
 * settings service but is not a setting: write a nonce, get a signature. Until
 * then a read legitimately returns 0 bytes.
 */
export const DEVKEY_SIGN_UUID = '904baf04-5814-11ee-8c99-0242ac120302'

/**
 * Canonicalise a BLE UUID to the spec form: lowercase, 128-bit.
 *
 * Conformant browsers (desktop Chrome) already hand us lowercase 128-bit
 * UUIDs, but iOS WebBluetooth shims (Bluefy / WebBLE) violate the spec and
 * return standard services/characteristics in SHORT 16/32-bit form (`180F`)
 * and custom ones in UPPERCASE (`904BAF04-…`). Every UUID comparison in the
 * app is written against lowercase 128-bit constants, so without this the
 * device looks connected but no characteristic ever matches — empty settings
 * AND no live sensor data. Normalising at the wrapper boundary fixes every
 * comparison site at once.
 */
export function normalizeUuid(raw: string): string {
  const s = String(raw).toLowerCase().replace(/^0x/, '')
  if (/^[0-9a-f]{4}$/.test(s)) // 16-bit alias → 0000XXXX-0000-1000-8000-00805f9b34fb
    return `0000${s}-0000-1000-8000-00805f9b34fb`
  if (/^[0-9a-f]{8}$/.test(s)) // 32-bit alias → XXXXXXXX-0000-1000-8000-00805f9b34fb
    return `${s}-0000-1000-8000-00805f9b34fb`
  return s
}

/**
 * Wrap a native GATT characteristic (or service) so reads of `.uuid` — and,
 * for characteristics, `.service.uuid` — come back canonicalised, while every
 * method (readValue, startNotifications, addEventListener, …) and getter
 * (value, properties) still runs against the real native object. Lets the rest
 * of the codebase keep doing `c.characteristic.uuid === '…'` unchanged.
 */
function uuidNormalizingProxy<T extends object>(target: T): T {
  return new Proxy(target, {
    get(t, prop, _recv) {
      if (prop === 'uuid')
        return normalizeUuid((t as any).uuid)
      if (prop === 'service' && (t as any).service)
        return uuidNormalizingProxy((t as any).service)
      // Read against the real object as receiver so native getters work, and
      // bind methods to it so `this` is the native target, not the proxy.
      const v = Reflect.get(t, prop, t)
      return typeof v === 'function' ? v.bind(t) : v
    },
  })
}

function bytesToHex(v: DataView): string {
  return [...new Uint8Array(v.buffer, v.byteOffset, v.byteLength)]
    .map(b => b.toString(16).padStart(2, '0'))
    .join('')
}

export interface LogEntry {
  timestamp: number // Метка времени
  value: any // Значение
}

/** Grace period before an unused notification stream is switched off on the device. */
export const NOTIFY_OFF_DELAY_MS = 2000

export interface BleCharacteristic {
  characteristic: BluetoothRemoteGATTCharacteristic
  descriptors: BluetoothRemoteGATTDescriptor[]
  value: any
  formattedValue: any
  userFormatDescriptor: string | null
  isBlockNotify: boolean
  isNotified: boolean
  isInitialized: boolean
  entryArray: LogEntry[]
  presentationFormatDescriptor: {
    format: number
    exponent: number
    unit: string
    namespace: number
    description?: string
  } | null
  /** Last initialize()/read failure, kept so callers can retry or surface it. */
  initError?: unknown
  getValue: () => Promise<any>
  subscribeToNotifications: () => Promise<void>
  unsubscribeFromNotifications: () => Promise<void>
  setFormattedValue: () => Promise<void>
  initialize: () => Promise<void>
  subscribe: (callback: (value: any) => void) => void
  unsubscribe: (callback: (value: any) => void) => void
}

export class BleCharacteristicImpl implements BleCharacteristic {
  characteristic: BluetoothRemoteGATTCharacteristic
  descriptors: BluetoothRemoteGATTDescriptor[] = []
  value: any = null
  formattedValue: any = null
  userFormatDescriptor: string | null = null
  isBlockNotify: boolean = false
  isNotified: boolean = false
  isInitialized: boolean = false
  entryArray: LogEntry[] = []
  presentationFormatDescriptor: {
    format: number
    exponent: number
    unit: string
    namespace: number
    description?: string
  } | null = null

  initError: unknown = null

  /** Can the app write this characteristic — i.e. is it a setting? */
  get isWritable(): boolean {
    const p = this.characteristic.properties
    return !!(p?.write || p?.writeWithoutResponse)
  }

  // Список подписчиков
  private subscribers: ((value: any) => void)[] = []

  constructor(characteristic: BluetoothRemoteGATTCharacteristic) {
    // Wrap so `.uuid` / `.service.uuid` are canonical (lowercase 128-bit) no
    // matter how the browser's WebBluetooth implementation formats them. See
    // normalizeUuid — iOS shims (Bluefy) return short/uppercase UUIDs.
    this.characteristic = uuidNormalizingProxy(characteristic)
  }

  private onNotification = async (event: Event) => {
    const characteristic = event.target as BluetoothRemoteGATTCharacteristic
    if (!characteristic.value)
      return
    this.value = characteristic.value
    this.formattedValue = this.formatValue(characteristic.value)
    if (!this.isBlockNotify) {
      this.notifySubscribers(this.formattedValue)
      this.entryArray.push({ timestamp: Date.now(), value: this.formattedValue })
      // log.debug('new val ', this.formattedValue)
    }
  }

  async subscribeToNotifications(): Promise<void> {
    if (this.isNotified || !this.characteristic.properties.notify)
      return

    await gattOp('notify on', () => this.characteristic.startNotifications())
    log.debug('start notify', this.characteristic.uuid)
    this.characteristic.addEventListener('characteristicvaluechanged', this.onNotification)
    this.isNotified = true
  }

  async unsubscribeFromNotifications(): Promise<void> {
    if (!this.characteristic.properties.notify) {
      // Характеристика не поддерживает уведомления, нечего отписываться
      return
    }

    this.characteristic.removeEventListener('characteristicvaluechanged', this.onNotification)

    this.isNotified = false
    log.debug('stop notify', this.characteristic.uuid)
    // When called from the gattserverdisconnected handler the link is
    // already torn down; stopNotifications() then throws a NetworkError
    // that's just noise. Bail out cleanly if the GATT server is gone.
    if (!this.characteristic.service.device.gatt?.connected)
      return
    try {
      await this.characteristic.stopNotifications()
    }
    catch (err) {
      // Race: link dropped between the guard above and the call. Swallow —
      // notifications are dead with the link anyway.
      log.debug('stopNotifications swallowed', err)
    }
  }

  // Метод для добавления подписчика
  public subscribe(callback: (value: any) => void) {
    this.subscribers.push(callback)
  }

  // Метод для удаления подписчика
  public unsubscribe(callback: (value: any) => void) {
    const index = this.subscribers.indexOf(callback)
    if (index === -1)
      return
    this.subscribers.splice(index, 1)
    if (this.subscribers.length === 0)
      this.scheduleNotifyOff()
  }

  /**
   * Nobody listens any more — turn the notifications off on the device too
   * (CCC write), not only in JS. Otherwise the firmware keeps its sensor
   * running for a stream nobody reads until the link drops: /cockpit left
   * SunVario's barometer on after the pilot navigated away (~0.13 mA, a lot
   * for a capacitor-powered device). Delayed so a page switch that
   * re-subscribes the same characteristic does not flap the CCC.
   */
  private notifyOffTimer: ReturnType<typeof setTimeout> | null = null

  private scheduleNotifyOff() {
    if (this.notifyOffTimer)
      clearTimeout(this.notifyOffTimer)
    this.notifyOffTimer = setTimeout(() => {
      this.notifyOffTimer = null
      if (this.subscribers.length || !this.isNotified)
        return
      void gattOp('notify off', () => this.unsubscribeFromNotifications())
        .catch(err => log.debug('notify off failed', this.characteristic.uuid, err))
    }, NOTIFY_OFF_DELAY_MS)
  }

  // Метод для оповещения всех подписчиков об изменении значения
  private notifySubscribers(value: any) {
    this.subscribers.forEach((callback) => {
      callback(value)
    })
  }

  async getUserFormatDescriptor(): Promise<void> {
    if (!this.userFormatDescriptor) {
      if (this.descriptors.length) {
        const userFormatDescriptor = this.descriptors.find(
          descriptor => normalizeUuid(descriptor.uuid) === '00002901-0000-1000-8000-00805f9b34fb',
        )

        if (userFormatDescriptor) {
          const val = await gattOp('readCUD', () => userFormatDescriptor.readValue())
          const enc = new TextDecoder('utf-8')
          this.userFormatDescriptor = enc.decode(val.buffer)
          log.debug('Characteristic User Format Descriptor:', this.userFormatDescriptor)
        }
        else {
          log.debug('Characteristic User Format Descriptor не найден.')
          this.userFormatDescriptor = this.getUserFormatDescriptorByUUID()
        }
      }
      else {
        this.userFormatDescriptor = this.getUserFormatDescriptorByUUID()
      }
    }
  }

  private getUserFormatDescriptorByUUID() {
    switch (this.characteristic.uuid) {
      case '00002a6d-0000-1000-8000-00805f9b34fb': // pressure
        return 'Pressure, Pa'
      case '00002a19-0000-1000-8000-00805f9b34fb': // battery
        return 'Battery level, %'
      case '00002a6e-0000-1000-8000-00805f9b34fb': // temperature
        return 'Temperature, °C'
      case '00002a6c-0000-1000-8000-00805f9b34fb': // elevation
        return 'Elevation, m'
      default:
        return null
    }
  }

  private getUnitString(unitCode: number): string {
    switch (unitCode) {
      case 0x2700: return 'unit less'
      case 0x2712: return 'm/s'
      case 0x2724: return 'Pa'
      case 0x27A6: return 'km/h'
      case 0x2728: return 'V'
      case 0x2703: return 'sec'
      case 0x2761: return 'hour'
      // Добавьте другие соответствия по необходимости
      default: return `Unknown Unit (${unitCode.toString(16)})`
    }
  }

  /**
   * Static CPF for this UUID, used when the device's own descriptor could not
   * be read. Without it the characteristic stays format-less, and a
   * format-less characteristic used to make every subsequent write a silent
   * no-op — the root of "Apply does nothing on the device" (settings looked
   * applied in the UI, reconnect showed them as unsaved again).
   */
  private applyFallbackCpf(reason: string): void {
    if (this.presentationFormatDescriptor)
      return
    const fallback = VIRTUAL_CPF_FORMAT[this.characteristic.uuid]
    if (!fallback) {
      // Only a writable characteristic needs a format — for the read/notify
      // ones (pressure, battery, the firmware's placeholder characteristics)
      // there is nothing to reject, and the warning was pure noise in every
      // support log.
      if (this.isWritable)
        log.warn(`no CPF for ${this.characteristic.uuid} (${reason}) and no static fallback — writes will be rejected`)
      else
        log.debug(`no CPF for read-only ${this.characteristic.uuid} (${reason})`)
      return
    }
    this.presentationFormatDescriptor = {
      format: fallback.format,
      exponent: fallback.exponent,
      unit: fallback.unit ?? '',
      namespace: 1,
    }
    log.warn(`CPF fallback applied for ${this.characteristic.uuid} (${reason})`)
  }

  async readPresentationFormatDescriptor(): Promise<void> {
    if (this.descriptors.length === 0) {
      this.applyFallbackCpf('no descriptors')
      return
    }
    const presentationFormatDescriptor = this.descriptors.find(
      descriptor => normalizeUuid(descriptor.uuid) === '00002904-0000-1000-8000-00805f9b34fb',
    )

    if (presentationFormatDescriptor) {
      const value = await gattOp('readCPF', () => presentationFormatDescriptor.readValue())
      const dataView = new DataView(value.buffer)

      // Распаковка значений CPFD
      const format = dataView.getUint8(0)
      const exponent = dataView.getInt8(1)
      const unitCode = dataView.getUint16(2, true) // Little-endian
      const namespace = dataView.getUint8(4)

      // Декодирование unitCode в строку
      const unit = this.getUnitString(unitCode)

      this.presentationFormatDescriptor = {
        format,
        exponent,
        unit,
        namespace,
      }

      log.debug('Characteristic Presentation Format Descriptor:', this.presentationFormatDescriptor)
    }
    else {
      log.debug('Characteristic Presentation Format Descriptor не найден.')
      this.applyFallbackCpf('descriptor absent')
    }
  }

  // Добавлены функции для декодирования IEEE-11073 форматов SFLOAT и FLOAT
  private decodeSFloat(rawValue: number): number {
    const exponent = rawValue >> 11
    const mantissa = rawValue & 0x7FF

    if (exponent === 0)
      return (-1) ** exponent * (mantissa / 100.0)
    else if (exponent === 0x1F)
      return mantissa ? Number.NaN : Number.POSITIVE_INFINITY
    else
      return (-1) ** exponent * (1 + mantissa / 2048.0) * 2 ** (exponent - 15)
  }

  private decodeFloat(rawValue: number): number {
    const exponent = rawValue >> 23
    const mantissa = rawValue & 0x7FFFFF

    if (exponent === 0)
      return (-1) ** exponent * (mantissa / 2 ** 23)
    else if (exponent === 0xFF)
      return mantissa ? Number.NaN : Number.POSITIVE_INFINITY
    else
      return (-1) ** exponent * (1 + mantissa / 2 ** 23) * 2 ** (exponent - 127)
  }

  private exponentFormat(exponent: number | null, value: number): number {
    switch (exponent) {
      case null:
      case 0:
        return value
      case -1:
        return value / 10
      case -2:
        return value / 100
      case -3:
        return value / 1000
      default:
        return value * 10 ** exponent
    }
  }

  formatValueByFormat(value: DataView, format: number, exponent: number | null): any {
    const dots: number[] = []

    switch (format) {
      case 0x01: // bool
        return value.getUint8(0) === 1
      case 0x04: // uint8
        return this.exponentFormat(exponent, value.getUint8(0))
      case 0x06: // uint16
        return this.exponentFormat(exponent, value.getUint16(0, true))
      case 0x08: // uint32
        return this.exponentFormat(exponent, value.getUint32(0, true))
      case 0x0C: // sint8
        return this.exponentFormat(exponent, value.getInt8(0))
      case 0x0E: // sint16
        return this.exponentFormat(exponent, value.getInt16(0, true))
      case 0x10: // sint32
        return this.exponentFormat(exponent, value.getInt32(0, true))
      case 0x12: // sint64
        return this.exponentFormat(exponent, Number(value.getBigInt64(0, true)))
      case 0x14: // float32
        return this.exponentFormat(exponent, value.getFloat32(0, true))
      case 0x15: // float64
        return this.exponentFormat(exponent, value.getFloat64(0, true))
      case 0x16: // EE 11073-20601 16-bit SFLOAT
        return this.exponentFormat(exponent, this.decodeSFloat(value.getUint16(0, true)))
      case 0x17: // IEEE 11073-20601 32-bit FLOAT
        return this.exponentFormat(exponent, this.decodeFloat(value.getUint32(0, true)))
      case 0x18: // duint16  IEEE 11073-20601 nomenclature code
        return this.exponentFormat(exponent, value.getUint16(0, true) / 65536)
      case 0x19: // utf8s
        return new TextDecoder('utf-8').decode(value.buffer)
      case 0x1A: // utf16s
        return new TextDecoder('utf-16').decode(value.buffer)

      case 0x1B: // struct
        for (let i = 0; i < 12; i++)
          dots[i] = value.getInt16(i * 2, true)

        return dots

      default:
        log.error(`Unsupported value format: ${format}`)
        return value
    }
  }

  formatValueByUUID(val: DataView, uuid: string): number | null {
    switch (uuid) {
      case '00002a6d-0000-1000-8000-00805f9b34fb': // pressure
        return val.getUint32(0, true) / 10
      case '234337bf-f931-4d2d-a13c-07e2f06a0249': // tas
      case '234337bf-f931-4d2d-a13c-07e2f06a0248': // ias
      case 'ed3f945f-061e-45f3-ae59-1b26249ea7f4': // eas
      case '234337bf-f931-4d2d-a13c-07e2f06a0240': // dp
        return val.getInt16(0, true) / 10
      case '00002a19-0000-1000-8000-00805f9b34fb': // battery
      case '00002a56-0000-1000-8000-00805f9b34fb': // buttons
        return val.getUint8(0)
      case '00002a6e-0000-1000-8000-00805f9b34fb': // temperature
      case '00002a6c-0000-1000-8000-00805f9b34fb': // elevation
        return val.getInt16(0, true) / 100
      default:
        return null
    }
  }

  formatValue(value: DataView): any {
    const valByUUID = this.formatValueByUUID(value, this.characteristic.uuid)
    if (valByUUID !== null)
      return valByUUID

    if (this.presentationFormatDescriptor) {
      return this.formatValueByFormat(value, this.presentationFormatDescriptor.format, this.presentationFormatDescriptor.exponent)
    }
    else {
      log.debug('Presentation format descriptor is missing — keeping raw bytes', this.characteristic.uuid)
      return value
    }
  }

  async getValue(): Promise<any> {
    if (!this.characteristic.properties.read)
      return null
    try {
      this.value = await gattOp(`read ${this.characteristic.uuid}`, () => this.characteristic.readValue())
      this.initError = null
      return this.value
    }
    catch (error) {
      // Remembered, not swallowed: initialize() leaves the characteristic
      // un-initialised so the connect path can retry it. A characteristic
      // that never yields a value is what leaves the device snapshot with
      // holes, and holes are what made Apply skip fields.
      this.initError = error
      log.error('Error reading value:', this.characteristic.uuid, error)
      return null
    }
  }

  async getFormattedValue() {
    this.value = await this.getValue()
    if (this.value !== null) {
      this.formattedValue = this.formatValue(this.value)
      return this.formattedValue
    }
    else {
      return null
    }
  }

  /**
   * Write `formattedValue` to the device and CONFIRM it landed.
   *
   * Every failure mode here used to be silent: no CPF → early return, write
   * rejection → an unhandled `.then()` chain, characteristic gone → nothing.
   * The caller then marked the settings as synced, so the UI claimed success
   * while the device kept its old value — exactly the bug Lennart reported.
   * Now anything that prevents the value from reaching the device throws.
   */
  async setFormattedValue(): Promise<void> {
    if (this.formattedValue === null || this.formattedValue === undefined)
      throw new Error(`${this.characteristic.uuid}: no value to write`)
    if (this.presentationFormatDescriptor === null)
      throw new Error(`${this.characteristic.uuid}: no presentation format — cannot encode value`)
    if (!this.characteristic.properties?.write && !this.characteristic.properties?.writeWithoutResponse)
      throw new Error(`${this.characteristic.uuid}: characteristic is not writable`)

    const value = this.convertFormattedValueToDataView(
      this.formattedValue,
      this.presentationFormatDescriptor.format,
      this.presentationFormatDescriptor.exponent,
    )
    // An identical payload is a no-op by definition — but only when we know
    // what the device currently holds (this.value populated by a real read).
    if (this.value && this.compareValues(value, this.value))
      return

    await gattOp(`write ${this.characteristic.uuid}`, () => this.characteristic.writeValue(value))

    // Read back: a write can be ACKed by the stack and still not stick (wrong
    // length, firmware clamping, characteristic write silently ignored). The
    // read is the only honest confirmation we can give the user.
    if (this.characteristic.properties?.read) {
      const readBack = await gattOp(`verify ${this.characteristic.uuid}`, () => this.characteristic.readValue())
      if (!this.compareValues(value, readBack)) {
        // Snapshot what we tried to write BEFORE formattedValue is rewound to
        // the device's answer — the out-of-range check needs the rejected
        // value, not the factory curve that came back.
        const attempted = this.formattedValue
        this.value = readBack
        this.formattedValue = this.formatValue(readBack)
        throw new DeviceRejectedWriteError(
          this.characteristic.uuid,
          bytesToHex(value),
          bytesToHex(readBack),
          outOfRangeDetail(this.characteristic.uuid, attempted),
        )
      }
      this.value = readBack
    }
    else {
      this.value = value
    }
  }

  /**
   * Возвращает true если два DataView равны по данным
   * @param value1
   * @param value2
   * @private
   */
  private compareValues(value1: DataView, value2: DataView): boolean {
    if (value1.byteLength !== value2.byteLength)
      return false

    for (let i = 0; i < value1.byteLength; i++) {
      const val1 = value1.getUint8(i)
      const val2 = value2.getUint8(i)
      if (val1 !== val2)
        return false
    }
    return true
  }

  /**
   * Undo the CPF exponent. Must round, not truncate: `1.15 / 10**-2` is
   * 114.99999999999999 in IEEE-754, and DataView.setInt16 truncates toward
   * zero — so 1.15 m/s used to reach the device as 1.14 m/s (and 0.29 as
   * 0.28). Every affected value was a user-visible off-by-one-hundredth.
   */
  private scaleForWire(value: number, exponent: number): number {
    return Math.round(value / (10 ** exponent))
  }

  private convertFormattedValueToDataView(_formattedValue: any, format: number, exponent: number): DataView<ArrayBuffer> {
    let dataView: DataView<ArrayBuffer>

    switch (format) {
      case 0x01: // bool
        dataView = new DataView(new ArrayBuffer(1))
        dataView.setUint8(0, _formattedValue ? 0x01 : 0x00)
        break

      case 0x04: // uint8
        // Преобразовать 8-битное целое значение
        dataView = new DataView(new ArrayBuffer(1))
        dataView.setUint8(0, this.scaleForWire(_formattedValue, exponent))
        break

      case 0x0C: // sint8
        // Преобразовать 8-битное целое значение
        dataView = new DataView(new ArrayBuffer(1))
        dataView.setInt8(0, this.scaleForWire(_formattedValue, exponent))
        break

      case 0x0E: // sint16
        // Преобразовать 16-битное целое значение
        dataView = new DataView(new ArrayBuffer(2))
        dataView.setInt16(0, this.scaleForWire(_formattedValue, exponent), true) // true для little-endian
        break

      case 0x08: // uint32
        // Преобразовать 32-битное беззнаковое значение
        dataView = new DataView(new ArrayBuffer(4))
        dataView.setUint32(0, this.scaleForWire(_formattedValue, exponent), true) // true для little-endian
        break

      case 0x1B: // structure (array)
        // Преобразовать _formattedValue как массив int16 в dataView
        if (Array.isArray(_formattedValue) && _formattedValue.every((value: any) => typeof value === 'number')) {
          // Создаем новый буфер, в который будем записывать int16 значения
          const buffer = new ArrayBuffer(_formattedValue.length * 2)
          const view = new DataView(buffer)

          // Записываем каждое значение int16 в буфер
          for (let i = 0; i < _formattedValue.length; i++)
            view.setInt16(i * 2, _formattedValue[i], true) // Little-endian

          dataView = view
        }
        else {
          throw new Error('Invalid Value for structure (array)')
        }
        break

      default:
        throw new Error(`Unsupported format: ${format}`)
    }

    return dataView
  }

  private async getDescriptors(): Promise<any> {
    try {
      this.descriptors = await gattOp(`descriptors ${this.characteristic.uuid}`, () => this.characteristic.getDescriptors())
    }
    catch (error) {
      this.descriptors = []
      // A characteristic with no descriptors at all is legal — Chrome reports
      // it as NotFoundError. Only a real failure counts against the read.
      if ((error as DOMException | undefined)?.name === 'NotFoundError') {
        log.debug('no descriptors', this.characteristic.uuid)
        return
      }
      this.initError = error
      log.warn('Descriptors is missing', this.characteristic.uuid, error)
    }
  }

  /**
   * Read descriptors + current value. `isInitialized` flips to true ONLY when
   * the characteristic is actually usable — it has a presentation format and,
   * for readable characteristics, a value read off the device. A half-baked
   * characteristic stays un-initialised so `connectToDevice` can retry it
   * instead of silently shipping an incomplete device snapshot.
   */
  async initialize(): Promise<void> {
    if (this.isInitialized)
      return
    this.initError = null
    await this.getDescriptors()
    await this.getUserFormatDescriptor()
    try {
      await this.readPresentationFormatDescriptor()
    }
    catch (error) {
      this.initError = error
      log.warn('CPF read failed', this.characteristic.uuid, error)
      this.applyFallbackCpf('CPF read failed')
    }
    await this.getFormattedValue()

    const needsValue = !!this.characteristic.properties?.read
    // A format is required only to WRITE. Read/notify characteristics decoded
    // by UUID (pressure, battery…) or kept as raw bytes (FBminiBT's placeholder
    // 0x0001–0x0003) are complete once their value is in; demanding a CPF
    // made the connect path retry them twice and report them as settings
    // "without a device value".
    const usable = (this.presentationFormatDescriptor !== null || !this.isWritable)
      && (!needsValue || (this.value !== null && this.formattedValue !== null))
    this.isInitialized = usable
    if (usable)
      log.debug('характеристика инициализирована', this.characteristic.uuid)
    else
      log.warn('характеристика инициализирована ЧАСТИЧНО', this.characteristic.uuid, this.initError)
  }
}
