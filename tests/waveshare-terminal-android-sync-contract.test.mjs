import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('MINI recovery keeps the canonical MEL avatar and second-press voice stop', async () => {
  const [canonical, android, main, runtime] = await Promise.all([
    readFile(new URL('../dist/assets/avatars/mel-full.webp', import.meta.url)),
    readFile(new URL('../android-companion/app/src/main/res/drawable-nodpi/mel_futuristic_new.webp', import.meta.url)),
    readFile(new URL('../firmware/waveshare-terminal/main/main.cpp', import.meta.url), 'utf8'),
    readFile(new URL('../firmware/waveshare-terminal/main/mel_terminal.cpp', import.meta.url), 'utf8'),
  ]);
  assert.equal(Buffer.compare(canonical, android), 0);
  assert.match(main, /lv_img_set_src\(avatar_obj,\s*&mel_avatar_mode_complet\)/);
  assert.match(runtime, /g_voice_stop_requested = true/);
  assert.match(runtime, /VOICE STOP requested by second press/);
});

test('MINI recovery uses Link V2 peripheral/server instead of the legacy central bridge', async () => {
  const [cmake, server, workflow] = await Promise.all([
    readFile(new URL('../firmware/waveshare-terminal/main/CMakeLists.txt', import.meta.url), 'utf8'),
    readFile(new URL('../firmware/waveshare-terminal/main/mel_link_v2_server.cpp', import.meta.url), 'utf8'),
    readFile(new URL('../.github/workflows/waveshare-terminal-firmware.yml', import.meta.url), 'utf8'),
  ]);
  assert.match(cmake, /mel_mobile_bridge_v2\.cpp/);
  assert.match(cmake, /mel_link_v2_protocol\.cpp/);
  assert.match(cmake, /mel_link_v2_server\.cpp/);
  assert.match(cmake, /mel_link_v2_transport\.cpp/);
  assert.doesNotMatch(cmake, /"mel_mobile_bridge\.cpp"/);
  assert.match(server, /BLE_GATT_SVC_TYPE_PRIMARY/);
  assert.match(server, /ble_gap_adv_start/);
  assert.doesNotMatch(server, /ble_gap_disc\(/);
  assert.match(workflow, /set_cfg_n CONFIG_BT_NIMBLE_ROLE_CENTRAL/);
  assert.match(workflow, /set_cfg_y CONFIG_BT_NIMBLE_ROLE_PERIPHERAL/);
  assert.match(workflow, /set_cfg_n CONFIG_BT_NIMBLE_GATT_CLIENT/);
  assert.match(workflow, /set_cfg_y CONFIG_BT_NIMBLE_GATT_SERVER/);
});

test('MINI ES8311 bus is created at the same 48 kHz the codec is opened with', async () => {
  const port = await readFile(
    new URL('../firmware/waveshare-terminal/vendor/esp_es8311_port.cpp', import.meta.url),
    'utf8'
  );
  assert.match(port, /#define MEL_ES8311_RATE_HZ 48000/);
  assert.match(port, /I2S_STD_CLK_DEFAULT_CONFIG\(MEL_ES8311_RATE_HZ\)/);
  assert.match(port, /fs\.sample_rate = MEL_ES8311_RATE_HZ/);
  assert.match(port, /fs\.channel = 1/);
  assert.match(port, /fs\.bits_per_sample = 16/);
  assert.doesNotMatch(port, /I2S_STD_CLK_DEFAULT_CONFIG\(16000\)/);
  assert.match(port, /use_mclk = true/);
  assert.match(port, /pa_pin = GPIO_NUM_NC/);
  assert.match(port, /reset_value = 0x1F/);
});

test('MINI recovery keeps 48 kHz ES8311 playback and 16 kHz STT decimation', async () => {
  const [runtime, transport] = await Promise.all([
    readFile(new URL('../firmware/waveshare-terminal/main/mel_terminal.cpp', import.meta.url), 'utf8'),
    readFile(new URL('../firmware/waveshare-terminal/main/mel_link_v2_transport.cpp', import.meta.url), 'utf8'),
  ]);
  assert.match(runtime, /VOICE_CAPTURE_RATE = 48000/);
  assert.match(runtime, /VOICE_STT_RATE = 16000/);
  assert.match(runtime, /decimate_48k_to_16k/);
  assert.match(runtime, /sample_rate != 48000/);
  assert.match(runtime, /bits_per_sample != 16/);
  assert.match(transport, /MEL_LINK_V2_AUDIO_BEGIN/);
  assert.match(transport, /MEL_LINK_V2_AUDIO_DATA/);
  assert.match(transport, /MEL_LINK_V2_AUDIO_END/);
  const [android, worker] = await Promise.all([
    readFile(new URL('../android-companion/app/src/main/java/fr/veriteinterdite/mel/MelBleBridgeService.kt', import.meta.url), 'utf8'),
    readFile(new URL('../src/devices/waveshare-terminal-api.js', import.meta.url), 'utf8'),
  ]);
  assert.match(android, /fun relayTtsWav48k\(/);
  assert.match(android, /"audioRate", 48000/);
  assert.doesNotMatch(android, /relayTtsWav48kTo16k|audioRate", 16000/);
  assert.match(worker, /sample_rate: 48000/);
  assert.doesNotMatch(worker, /sample_rate: 16000/);
});

test('MINI recovery keeps hardware diagnostics, camera bring-up and Bluetooth-first transport', async () => {
  const [main, workflow] = await Promise.all([
    readFile(new URL('../firmware/waveshare-terminal/main/main.cpp', import.meta.url), 'utf8'),
    readFile(new URL('../.github/workflows/waveshare-terminal-firmware.yml', import.meta.url), 'utf8'),
  ]);
  assert.match(main, /STEP 4\.5: CAMERA DVP EARLY/);
  assert.match(main, /camera_probe_once\("EARLY"\)/);
  assert.match(main, /sensor->id\.PID == OV5640_PID \|\| sensor->id\.PID == OV2640_PID/);
  assert.match(main, /"TEST MICRO \+ HP"/);
  assert.match(main, /"TEST CAMERA"/);
  // The old TEST VOIX / STT control was replaced with an explicit voice-output
  // toggle. Assert the real button wiring and that enabling it exercises speech.
  assert.match(main, /mel_terminal_voice_output_enabled\(\)\s*\?\s*"VOIX : ON"\s*:\s*"VOIX : OFF",\s*406,\s*settings_voice_output_clicked/);
  assert.match(main, /mel_terminal_set_voice_output_enabled\(enabled\)/);
  assert.match(main, /if \(enabled\)\s*\{[\s\S]*?mel_terminal_test_voice_output\(\);/);
  assert.match(main, /TRANSPORT SELECTED: Android Bluetooth; Wi-Fi manual only/);
  assert.match(main, /MEL MOBILE waiting for Bluetooth reconnection/);
  assert.doesNotMatch(main, /wifi_fallback_after_ble_task|mini_transport_select|mini_wifi_recovery/);
  assert.match(main, /xTaskCreatePinnedToCore\(wifi_connect_task, "mini_wifi_connect"/);
  assert.match(workflow, /set_cfg_y CONFIG_OV5640_SUPPORT/);
  assert.match(workflow, /set_cfg_y CONFIG_OV2640_SUPPORT/);
  assert.match(workflow, /set_cfg_y CONFIG_SCCB_HARDWARE_I2C_PORT0/);
  assert.match(workflow, /set_cfg_n CONFIG_SCCB_HARDWARE_I2C_PORT1/);
});

test('MINI BLE TTS playback is reserved once at boot in PSRAM, never per utterance', async () => {
  const runtime = await readFile(
    new URL('../firmware/waveshare-terminal/main/mel_terminal.cpp', import.meta.url), 'utf8'
  );
  assert.match(runtime, /MOBILE_TTS_QUEUE_DEPTH = 6/);
  // Field log 18/10: after STT+chat, largest internal block was 1536 bytes, so
  // a per-utterance queue could not be created and MEL stayed silent.
  assert.match(runtime, /xQueueCreateWithCaps\(MOBILE_TTS_QUEUE_DEPTH, sizeof\(MobileTtsPacket\), MALLOC_CAP_SPIRAM/);
  assert.match(runtime, /xTaskCreatePinnedToCoreWithCaps\(\s*mobile_tts_playback_task/);
  assert.match(runtime, /xSemaphoreCreateBinaryStatic\(&g_tts_drained_buf\)/);
  assert.match(runtime, /mel_terminal_prepare_tts_playback\(\);\r?\n    return true;/);
  assert.match(runtime, /TTS PLAYBACK %s queue=%d semaphore=%d task=%d/);
  assert.match(runtime, /xQueueSend\(ctx->queue, &packet, pdMS_TO_TICKS\(1000\)\)/);
  const finish = runtime.slice(runtime.indexOf('static bool mobile_tts_finish'), runtime.indexOf('static bool mobile_tts_chunk'));
  assert.doesNotMatch(finish, /vQueueDelete|vSemaphoreDelete/);
  assert.doesNotMatch(runtime, /xQueueCreate\(24, sizeof\(MobileTtsPacket\)\)/);
});
