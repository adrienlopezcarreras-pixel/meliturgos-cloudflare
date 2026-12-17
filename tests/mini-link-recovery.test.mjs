import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync, spawnSync } from 'node:child_process';

const root = fileURLToPath(new URL('../firmware/waveshare-terminal/main/', import.meta.url));
const read = file => readFileSync(join(root, file), 'utf8');
function section(source, from, until) {
  const pos = source.indexOf(from), end = source.indexOf(until, pos + from.length);
  assert.ok(pos >= 0 && end > pos, from);
  return source.slice(pos, end);
}

test('MINI guards optional Wi-Fi, cancels duplicate authentication timers and blocks private USB captures', () => {
  const main = read('main.cpp');
  const wifi = section(main, 'static esp_err_t mini_wifi_stack_init() {', 'static esp_err_t mini_wifi_sta_connect');
  assert.doesNotMatch(wifi, /ESP_ERROR_CHECK/);
  const watch = section(main, 'static void mobile_bridge_watch_task(void *) {', 'extern "C" void app_main');
  assert.equal(watch.match(/revalidate_seconds >= 5/g)?.length, 1);
  assert.doesNotMatch(watch, /keepalive_seconds % 5/);
  assert.match(main, /wifi_connect_task, "mini_wifi_connect"[\s\S]*?!= pdPASS\) \{[\s\S]*?free\(payload\);[\s\S]*?lv_obj_clear_flag\(wifi_connect_btn/);
  const shot = section(main, 'lv_img_dsc_t *mini_capture_screen_rgb565() {', 'static void mini_capture_usb_task(void *) {');
  assert.match(shot, /active_view == MINI_VIEW_MAIN && requested_view == MINI_VIEW_MAIN/);
  assert.match(shot, /pairing_passkey_label && lv_obj_has_flag\(pairing_passkey_label, LV_OBJ_FLAG_HIDDEN\)/);
  assert.match(shot, /!mel_link_v2_server_pairing_passkey\(&passkey\)/);
  assert.match(shot, /safe \? lv_snapshot_take\(.*\) : nullptr/);
});

test('MINI retains the OTA version, refuses ambiguous formatting and never truncates an existing probe', () => {
  const source = read('mel_terminal.cpp');
  const ota = section(source, 'const std::string ver = cJSON_IsString(version)', 'if (ota_download(update_key, update_sha256))');
  assert.match(ota, /ver\.empty\(\)/);
  assert.match(ota, /cJSON_Delete\(root\);[\s\S]*?\+ ver \+/);
  assert.match(source, /esp_partition_read\(storage, offset, bytes, count\) == ESP_OK/);
  assert.match(source, /\.format_if_mount_failed = blank/);
  assert.doesNotMatch(source, /\.format_if_mount_failed = true|fopen\(probe_path, "wb"\)/);
  assert.match(source, /open\(probe_path, O_WRONLY \| O_CREAT \| O_EXCL/);
});

// Compile the actual transmission and callback code. Only radio, time and RTOS
// primitives are provided by this host fixture. No physical link is claimed.
test('MINI host execution covers confirmation, timeout, reconnection, memory pressure and unreadable FAT', t => {
  const compiler = spawnSync('g++', ['--version']);
  if (compiler.error?.code === 'ENOENT') return t.skip('Host C++ compiler unavailable');
  assert.equal(compiler.status, 0);
  const dir = mkdtempSync(join(tmpdir(), 'mel-mini-link-'));
  t.after(() => rmSync(dir, { recursive:true, force:true }));
  const server = read('mel_link_v2_server.cpp');
  const tx = section(server, 'static size_t tx_payload_limit()', 'esp_err_t mel_link_v2_server_notify(');
  const callback = section(server, 'case BLE_GAP_EVENT_NOTIFY_TX:', 'case BLE_GAP_EVENT_ADV_COMPLETE:');
  const abort = section(server, 'static void abort_pending_indication()', '// Keep decoding');
  const code = readFileSync(new URL('./fixtures/mini-link-host.cpp.in', import.meta.url),'utf8')
    .replace('// @abort', () => abort).replace('// @tx', () => tx).replace('// @event', () => callback);
  const binary = join(dir, process.platform === 'win32' ? 'link.exe' : 'link');
  writeFileSync(join(dir,'link.cpp'), code);
  execFileSync('g++', ['-std=c++17','-Wall','-Wextra','-Werror','-I',root,join(dir,'link.cpp'),'-o',binary], { timeout:30000 });
  execFileSync(binary, [], {timeout:10000});
});
