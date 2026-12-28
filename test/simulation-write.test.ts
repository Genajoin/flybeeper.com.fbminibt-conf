import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, expect, it, vi } from 'vitest'
import { useSimulation } from '../src/composables/useSimulation'
import { useBluetoothStore } from '../src/stores/bluetooth'

beforeEach(() => setActivePinia(createPinia()))

it('a simulator write refused because the link is busy is sent again', async () => {
  const sent: number[] = []
  let refuse = true
  const writeValue = vi.fn(async (b: ArrayBuffer) => {
    if (refuse) {
      refuse = false
      throw Object.assign(new Error('GATT operation already in progress.'), { name: 'NetworkError' })
    }
    sent.push(new DataView(b).getInt16(0, true))
  })
  const bt = useBluetoothStore()
  bt.isConnected = true
  bt.bleCharacteristics = [{
    formattedValue: 0,
    characteristic: { uuid: '904baf04-5814-11ee-8c99-0242ac120002', writeValue, service: { device: { gatt: { connected: true } } } },
  }] as any
  useSimulation().setValueCmS(150)
  await vi.waitFor(() => expect(sent).toEqual([150]))
})
