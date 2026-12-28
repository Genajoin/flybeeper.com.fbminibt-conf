const CPF_BUZZER_VOLUME_UUID = '67f82d94-2b2a-4123-81c9-058e460c3d01'
const CPF_SILENT_ON_GROUND_UUID = 'daadb8a9-a566-450e-97d0-990a0c8487dd'

/** Device settings that keep its buzzer quiet. */
export function useDeviceMute() {
  const bt = useBluetoothStore()
  const settings = useSettingsStore()
  const read = (uuid: string) =>
    bt.bleCharacteristics.find(c => c.characteristic.uuid === uuid)?.formattedValue ?? settings.local?.[uuid]
  const volumeZero = computed(() => read(CPF_BUZZER_VOLUME_UUID) === 0)
  const silentOnGround = computed(() => Boolean(read(CPF_SILENT_ON_GROUND_UUID)))
  return { volumeZero, silentOnGround }
}
