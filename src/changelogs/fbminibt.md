## Changelog

**Version:** x.xx | **Date:** in the future | Use [polling](https://t.me/flybeeperchat/32) to vote for your favorite new feature

- _Bluetooth never sleep:_ Config option allowing the application to connect at any time without touch interaction with the device. The device switches to active mode after Bluetooth connection and goes back to passive mode after disconnection. It sends advertising every 5 seconds in passive mode. Battery life is 4 years in passive mode. The device is always ready.
- _Decrease pressure sensor polling frequency:_ In silent mode to increase battery life.
- _Automatically reduce the buzzer volume:_ When the ambient temperature drops to zero to reduce current consumption and prevent shutdown.
- _Set correction factor for ambient temperature:_ For correct calculation of residual battery capacity.
- _Multi-connection:_ Allow 2 and more BLE connections.
- _System update:_ The operating system update. Oh yes, a RTOS operates inside this small device.

**Version:** 0.22.0 | **Date:** 24.12.2026 | [**Download**](/firmware/fbminibt/app_update.0.22.0.bin)

- _Reliable connection:_ a short radio gap no longer drops the Bluetooth link. Previously the connection could break right after it was made.
- _Easier to find:_ the device advertises quickly after power-on, after a disconnect and after a press of any button, and always at full strength. If the app does not see it, just press a button.
- _Quiet on the ground, reworked:_ the reference pressure is re-taken every 10 seconds while you stand, so barometer drift no longer looks like a take-off. A take-off is a climb or descent of 2 metres from that reference; a landing is a minute of stillness within half a metre. The device plays a short signal when it goes quiet and when it wakes up. The square button switches the mode on and off, and the choice is remembered.
- _True m/s at any altitude:_ the vario now reads correctly at any altitude — before, it over-read by 8 % at sea level and under-read by 20 % at 3000 m. Small values are no longer lost to rounding.
- _Power saving:_ the pressure sensor sleeps while the volume is 0 and no phone is connected, and the chip now runs from its more efficient DC/DC converter.
- _Auto power-off counts from the last activity:_ the timer restarts on a button press, a disconnect or a landing, and does not run in flight or while a phone is connected.
- _Settings are safer:_ the volume set with the buttons is saved within seconds instead of only at power-off, and out-of-range values sent over Bluetooth are corrected.

**Version:** 0.21 | **Date:** 13.08.2024 | [**Download**](https://flybeeper.com/minibt/app_update.0.21.bin)

- _Power off bug fw version 0.20:_ fixed
- _Default curve change:_ Added weak climb mode. This is a replacement for the climb_tone_off_threshold setting. Fast short tones from 0 to 0.4 m/s. Only applies to new devices. Does not change existing curves in the device's memory.

**Version:** 0.20 | **Date:** 09.08.2024 | has **bug**

- _Unique device name:_ for device search when scanning Bluetooth. Added serial number and hardware revision to DIS service.
- _OTA DFU upgrade:_ Improved compatibility with the OTA SMP protocol. Now you can use a simpler and more intuitive application - [nRF Connect Device Manager](https://www.nordicsemi.com/Products/Development-tools/nRF-Connect-Device-Manager) - to update the firmware.
- _Remove unused settings:_ serial_duplication_on, climb_tone_off_threshold, sink_tone_off_threshold was removed. You can set up a similar near-zero vario mode by adjusting the curves. Simply reduce the Cycle and Duty values below the desired threshold for the short signals at the very beginning of the climb.
- _Vario hysteresis:_ Config option. The difference between the response set point at the beginning of the climb and the set point at the end of the climb. Allows to quickly turn off the sound when the climb ends. 0.25 m/s by default. 0.01 m/s minimum.
- _Adaptation of the internal vario frequency:_ Config option. The frequency of the sound adapted within the vario cycle instead of being fixed at the start of the cycle. Just makes the sound similar to other variometers. For greater similarity, increase the duty.
- _Adaptation of the internal vario cycle:_ The duration of the pauses are adapted within the vario cycle instead of being fixed at the start of the cycle. This reduces delays in completing the climb.

**Version:** 0.19 | **Date:** 29.05.2024 | [**Download**](https://flybeeper.com/minibt/app_update.0.19.bin)

- _Dynamic Tx power control:_ The application implements a peripheral advertising with varying Tx power. It is a repeatedly descending staircase pattern ranging from -4 dBm to -20 dBm where the Tx power levels decrease every 5s. Upon successful connection, the connection RSSI strength is being monitored and the Tx power of the peripheral device is modulated per connection accordingly such that energy is being saved depending on how powerful the RSSI of the connection is.
- _Increased battery life:_ Reduced the number of Bluetooth advertising packets sent. The total battery life according to the real test is more than 200 hours at maximum volume and without BLE connection.

**Version:** 0.18 | **Date:** 02.05.2024 | [**Download**](https://flybeeper.com/minibt/app_update.0.18.bin)

- _BLE connect mode:_ Faster Bluetooth connection immediately after turning on the power or after disconnecting the connection. The mode is active for 5 minutes. Allows you to quickly find a device or reconnect.
- _Bugfix led blinky:_ When turned on, both LED flashing modes are activated simultaneously. Fixed.
- _Bugfix pressure sensor:_ The device turns on, but the pressure is read as 0. Added delay for sensor preparation.

**Version:** 0.17 | **Date:** 23.03.2024 | [**Download**](https://flybeeper.com/minibt/app_update.0.17.bin)

- _Optimization of the buzzer volume setting mode:_ Reducing battery consumption by 20% during pauses between beeps.
- _Increasing battery life:_ - disabling unused MC features.
- _Duplication pressure data via UART emulation:_ New config option. Pressure data is transmitted through two BLE characteristics. The main characteristic is the ESS service. Reserve - emulation UART. If an application subscribes to both characteristics, then no data is sent through the UART emulation to avoid data duplication. However, some applications subscribe to all possible data transfer characteristics, but only use data from the UART emulation characteristic. For such programs, you must activate this option. The default is disabled.

**Version:** 0.16 | **Date:** 19.02.2024 | [**Download**](https://flybeeper.com/minibt/app_update.0.16.bin)

- _Battery voltage by bluetooth:_ New battery characteristic available to notify.
- _Stop battery charge measurement:_ Reduce power consumption in off mode and bluetooth disconnected mode.
- _Double filtration:_ The first filter on pressure, the second on vario. The result is a smoother pressure output via Bluetooth.
- _Vario by bluetooth:_ New vario characteristic available to notify.
- _Vario averaging time:_ Config option. Smoothing response vario to pressure changes. Has no effect on pressure data (vario only).
- _Power off timeout:_ Config option. The time after which the device will automatically turn off.
- _New settings storage:_ A unified settings system for all FlyBeeper devices.
- _Deactivate HID keyboard:_ Config option. Highly recommend set this checkbox if you not use buttons now. HID keyboard is deprecated.
- _Default buzzer curves changed:_ More duty in sinking.
- _Fix duplication data:_ Stopping data transfer via Nordic UART service if app subscribe to ESS. Eliminates duplication of data in xcTrack. Reduces energy consumption.

**Version:** 0.15 | **Date:** -- | beta testing fail

**Version:** 0.14 | **Date:** 28.12.2023 | [**Download**](https://flybeeper.com/minibt/app_update.0.14.bin)

- _Play power on sound immediately after timeout:_ Not wait button release.
- _Silent on ground mode:_ Config option. Change altitude on 1.5 meters activate vario sound.
- _Led blinking frequency by vario:_ Config option.

**Version:** 0.13 | **Date:** 15.12.2023 | [**Download**](https://flybeeper.com/minibt/app_update.0.13.bin)

- _Support SPL06 pressure sensor:_ For hardware version 1.6. Precision 2 cm.
- _Fast method of altitude calculation:_ By table.
- _Block hardware buttons normal functionality:_ Only if BT paired and HID keyboard active; BT connected and AIO service notification started.
- _Long press 3 second power on:_ Instead of double click and hold. To easily turn on the power. Fix power on by click once.

**Version:** 0.12 | **Date:** 12.11.2023 | [**Download**](https://flybeeper.com/minibt/app_update.0.12.bin)

- _Bluetooth pairing process fix:_ The device is paired once. To pair with another device, you need to remove and reinsert the battery.
- _Buttons press:_ Beep.

**Version:** 0.11 | **Date:** 11.10.2023 | [**Download**](https://flybeeper.com/minibt/app_update.0.11.bin)

- _Battery discharge curve fix._
- _Buttons freeze fix._

**Version:** 0.10 | **Date:** 30.09.2023 | [**Download**](https://flybeeper.com/minibt/app_update.0.10.bin)

- _Turn on the power with a round button:_ Short press, pause for 1 second until the LED goes out, press again and hold for more than 1 second until the sound signal sounds.
- _Turn off the power by holding the round button:_ For more than 2.5 seconds until the sound signal.
- _LED indication of Power On/Off mode._
- _Saving pairing information._

**Version:** 0.09 | **Date:** 28.09.2023 | [**Download**](https://flybeeper.com/minibt/app_update.0.9.bin)

- _HID keyboard._
- _Keyless authorization by power button._
- _Ringtones:_ Connected, disconnected, paired, cancel.
- _Volume control by buttons:_ Up and down.

**Version:** 0.08 | **Date:** 26.09.2023 | [**Download**](https://flybeeper.com/minibt/app_update.0.8.bin)

- _Zero mode climb and sink._
- _Set volume via web-app fix._

**Version:** 0.07 | **Date:** 23.09.2023 | [**Download**](https://flybeeper.com/minibt/app_update.0.7.bin)

- _Settings structure._
- _Table approximation fix._
- _POV format fix._

**Version:** 0.06 | **Date:** 20.09.2023 | [**Download**](https://flybeeper.com/minibt/app_update.0.6.bin)

- _BLE settings._
- _MD filter._
- _Simulation._
