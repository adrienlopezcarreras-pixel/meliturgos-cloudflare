import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

test('MINI GATT refuses corrupt Link V2 CRC before acknowledging writes', async () => {
  const src=await readFile(new URL('../firmware/waveshare-terminal/main/mel_link_v2_server.cpp',import.meta.url),'utf8');
  const begin=src.indexOf('static int access_cb(');
  const end=src.indexOf('static const struct ble_gatt_svc_def',begin);
  assert.ok(begin>=0&&end>begin);
  const ingress=src.slice(begin,end);
  assert.match(src,/return mel_link_v2_decode\(data, len, nullptr, nullptr\)/);
  assert.doesNotMatch(ingress,/reinterpret_cast<const MelLinkV2Header/);
  const verify=ingress.indexOf('if (!frame_header_valid(frame.data, len))');
  const enqueue=ingress.indexOf('xQueueSend(g_rx_queue, &frame, 0)');
  const success=ingress.lastIndexOf('return 0;');
  assert.ok(verify>=0&&enqueue>verify&&success>enqueue);
  assert.match(src, /if \(frame\.generation != g_link_generation\.load\(\)\) continue/);
  assert.match(src, /if \(g_rx_cb\) g_rx_cb\(frame\.data, frame\.length, g_rx_ctx\)/);
  assert.match(src, /LINK RX QUEUE FULL/);
  assert.ok(!ingress.includes('g_rx_cb(frame.data, frame.length, g_rx_ctx)'));
  const stress=await readFile(new URL('./mini-triad-protocol-stress.cpp',import.meta.url),'utf8');
  assert.match(stress,/bad\[MEL_LINK_V2_HEADER_SIZE\] \^= 0x80; \/\/ CRC integrity/);
  assert.match(stress,/assert\(!mel_link_v2_decode\(bad, written, nullptr, nullptr\)\)/);
});


test('MINI queued BLE TX revalidates connection generation and MTU and reports host rejection', async () => {
  const src = await readFile(new URL('../firmware/waveshare-terminal/main/mel_link_v2_server.cpp', import.meta.url), 'utf8');
  const tx = src.slice(src.indexOf('static esp_err_t send_frame('), src.indexOf('esp_err_t mel_link_v2_server_notify('));
  const lock = tx.indexOf('xSemaphoreTake(g_tx_mutex,');
  const guard = tx.indexOf('generation != g_link_generation.load()');
  const allocation = tx.indexOf('ble_hs_mbuf_from_flat(');
  assert.ok(tx.indexOf('const uint32_t generation = g_link_generation.load()') < lock);
  assert.ok(lock >= 0 && guard > lock && allocation > guard);
  assert.match(tx, /generation != g_link_generation\.load\(\) \|\| !mel_link_v2_server_ready\(\)/);
  assert.match(tx.slice(guard, allocation), /len > \(g_mtu > 3 \? g_mtu - 3 : 20\)/);
  assert.match(tx, /ble_gatts_notify_custom\(conn, g_event_handle, om\)/);
  assert.match(tx, /GATT TX rejected rc=%d indicate=%d len=%u mtu=%u generation=%u/);
});

test('MINI GATT indication waits for peer confirmation and bounds retry to immediate ENOMEM', async () => {
  const src = await readFile(new URL('../firmware/waveshare-terminal/main/mel_link_v2_server.cpp', import.meta.url), 'utf8');
  const cb = src.slice(src.indexOf('case BLE_GAP_EVENT_NOTIFY_TX:'), src.indexOf('case BLE_GAP_EVENT_ADV_COMPLETE:'));
  assert.match(cb, /event\.notify_tx\.status != 0 && g_indication_pending\.exchange\(false\)/);
  assert.match(cb, /g_tx_failed\.store\(event\.notify_tx\.status != BLE_HS_EDONE\)/);
  const tx = src.slice(src.indexOf('static esp_err_t send_frame('), src.indexOf('esp_err_t mel_link_v2_server_notify('));
  assert.match(src, /TX_MEMORY_ATTEMPTS = 3/);
  assert.match(tx, /if \(indicate && g_indication_pending\.load\(\)\)/);
  assert.match(tx, /attempt < TX_MEMORY_ATTEMPTS/);
  assert.match(tx, /if \(rc == 0\) break/);
  assert.match(tx, /rc != BLE_HS_ENOMEM \|\| attempt \+ 1 == TX_MEMORY_ATTEMPTS/);
  assert.match(tx, /vTaskDelay\(pdMS_TO_TICKS\(40\)\)/);
  assert.match(tx, /if \(!same_link\) return ESP_ERR_INVALID_STATE/);
  assert.match(src, /revoke_pending_indication\(\);[\s\S]*?g_ready\.exchange\(false\)/);
});
