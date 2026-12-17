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
  assert.match(src, /const uint16_t mtu = g_mtu\.load\(\);\s*return mtu > 3 \? mtu - 3 : 20;/);
  const lock = tx.indexOf('xSemaphoreTake(g_tx_mutex,');
  const guard = tx.indexOf('generation != g_link_generation.load()');
  const allocation = tx.indexOf('ble_hs_mbuf_from_flat(');
  assert.match(tx, /if \(om && indicate\) g_tx_indication_pending\.store\(true\);\s*rc = om \? \(indicate\s*\? ble_gatts_indicate_custom\(/);
  assert.match(tx, /if \(rc == 0\) break;\s*if \(indicate\) g_tx_indication_pending\.store\(false\);\s*if \(rc != BLE_HS_ENOMEM/);
  assert.ok(lock >= 0 && guard > lock && allocation > guard);
  assert.match(tx, /generation != g_link_generation\.load\(\) \|\| !mel_link_v2_server_ready\(\)/);
  assert.match(tx.slice(guard, allocation), /len > tx_payload_limit\(\)/);
  assert.match(tx, /ble_gatts_notify_custom\(conn, g_event_handle, om\)/);
  assert.match(tx, /GATT TX rejected rc=%d indicate=%d len=%u mtu=%u generation=%u/);
});

test('MINI GATT retries only synchronous resource exhaustion, with fresh mbufs and link guards', async () => {
  const src = await readFile(new URL('../firmware/waveshare-terminal/main/mel_link_v2_server.cpp', import.meta.url), 'utf8');
  const tx = src.slice(src.indexOf('static esp_err_t send_frame('), src.indexOf('esp_err_t mel_link_v2_server_notify('));
  const loop = tx.slice(tx.indexOf('for (unsigned attempt'), tx.indexOf('    if (!indicate) {'));
  assert.match(tx, /constexpr unsigned max_attempts = 4/);
  assert.match(loop, /generation != g_link_generation\.load\(\) \|\| !mel_link_v2_server_ready\(\)/);
  assert.match(loop, /conn != g_conn/);
  assert.match(loop, /len > tx_payload_limit\(\)/);
  assert.ok(loop.indexOf('ble_hs_mbuf_from_flat') > loop.indexOf('conn != g_conn'));
  assert.match(loop, /if \(rc == 0\) break;/);
  assert.match(loop, /if \(rc != BLE_HS_ENOMEM \|\| attempt \+ 1 == max_attempts\) break;/);
  assert.match(loop, /vTaskDelay\(pdMS_TO_TICKS\(40 \* \(attempt \+ 1\)\)\)/);
  assert.doesNotMatch(loop, /os_mbuf_free_chain/);
  assert.match(loop, /rc == BLE_HS_ENOMEM \? ESP_ERR_NO_MEM : ESP_FAIL/);
  assert.match(tx.slice(tx.indexOf('    if (!indicate) {')), /if \(!completed\) return ESP_ERR_TIMEOUT;/);
});

test('MINI GATT indications wait for peer confirmation, not the initial TX event', async () => {
  const src = await readFile(new URL('../firmware/waveshare-terminal/main/mel_link_v2_server.cpp', import.meta.url), 'utf8');
  const event = src.slice(src.indexOf('case BLE_GAP_EVENT_NOTIFY_TX:'), src.indexOf('case BLE_GAP_EVENT_ADV_COMPLETE:'));
  assert.match(event, /if \(event->notify_tx\.status == 0\) return 0;\s*if \(g_tx_indication_pending\.exchange\(false\)\)/);
  assert.match(event, /g_tx_failed\.store\(event->notify_tx.status != BLE_HS_EDONE\)/);
  assert.match(event, /if \(g_tx_done\) xSemaphoreGive\(g_tx_done\)/);
  const tx = src.slice(src.indexOf('static esp_err_t send_frame('), src.indexOf('esp_err_t mel_link_v2_server_notify('));
  assert.ok(tx.indexOf('g_tx_indication_pending.store(true)') < tx.indexOf('ble_gatts_indicate_custom('));
  assert.match(tx, /rc == BLE_HS_ENOMEM \? ESP_ERR_NO_MEM : ESP_FAIL/);
  assert.match(tx, /if \(indicate && g_tx_indication_blocked.load\(\)\)/);
  assert.match(tx, /if \(!completed && same_link\) \{[\s\S]*?g_tx_indication_blocked.store\(true\);[\s\S]*?ble_gap_terminate\(conn,/);
  assert.match(tx, /if \(!same_link\) return ESP_ERR_INVALID_STATE/);
  assert.match(src, /case BLE_GAP_EVENT_DISCONNECT:[\s\S]*?abort_pending_indication\(\)/);
  assert.match(src, /static void on_reset\(int reason\)[\s\S]*?abort_pending_indication\(\)/);
});
