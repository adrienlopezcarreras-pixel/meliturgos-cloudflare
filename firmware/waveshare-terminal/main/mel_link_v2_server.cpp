#include "mel_link_v2_server.h"
#include "mel_link_v2_protocol.h"

#include <atomic>
#include <cstring>

#include "esp_log.h"
#include "esp_random.h"
#include "esp_heap_caps.h"
#include "host/ble_att.h"
#include "host/ble_gap.h"
#include "host/ble_sm.h"
#include "host/ble_gatt.h"
#include "host/ble_hs.h"
#include "host/ble_uuid.h"
#include "host/util/util.h"
#include "store/config/ble_store_config.h"

// ESP-IDF NimBLE exports this from the C store/config component but does not
// declare it in its public config header for C++ translation units.
extern "C" void ble_store_config_init(void);
#include "nimble/nimble_port.h"
#include "nimble/nimble_port_freertos.h"
#include "os/os_mbuf.h"
#include "services/gap/ble_svc_gap.h"
#include "services/gatt/ble_svc_gatt.h"
#include "freertos/FreeRTOS.h"
#include "freertos/semphr.h"
#include "freertos/queue.h"
#include "freertos/task.h"

static const char *TAG = "MEL_LINK_V2";

static const ble_uuid16_t UUID_SERVICE = BLE_UUID16_INIT(0xabf0);
static const ble_uuid16_t UUID_CONTROL_RX = BLE_UUID16_INIT(0xabf1);
static const ble_uuid16_t UUID_EVENT_TX = BLE_UUID16_INIT(0xabf2);
static const ble_uuid16_t UUID_BULK_RX = BLE_UUID16_INIT(0xabf3);

static std::atomic<bool> g_started{false};
static std::atomic<bool> g_ready{false};
static std::atomic<bool> g_link_encrypted{false};
static std::atomic<bool> g_pairing_passkey_visible{false};
static std::atomic<uint32_t> g_pairing_passkey{0};
static uint16_t g_conn = BLE_HS_CONN_HANDLE_NONE;
static uint16_t g_control_handle = 0;
static uint16_t g_event_handle = 0;
static uint16_t g_bulk_handle = 0;
static uint16_t g_mtu = 23;
static uint8_t g_own_addr_type = 0;
static bool g_event_subscribed = false;
static mel_link_v2_rx_cb g_rx_cb = nullptr;
static void *g_rx_ctx = nullptr;
static mel_link_v2_state_cb g_state_cb = nullptr;
static void *g_state_ctx = nullptr;
static SemaphoreHandle_t g_tx_mutex = nullptr;
static SemaphoreHandle_t g_tx_done = nullptr;
// A successful submission is not an ATT confirmation. Keep a timed-out
// indication pending until NimBLE reports its terminal event or the link ends.
static constexpr int TX_IDLE = -2;
static constexpr int TX_PENDING = -1;
static std::atomic<int> g_tx_status{TX_IDLE};

static void finish_indication(int status) {
    int pending = TX_PENDING;
    if (g_tx_status.compare_exchange_strong(pending, status) && g_tx_done) {
        xSemaphoreGive(g_tx_done);
    }
}

// Keep decoding, JSON parsing and PCM writes off nimble_host.
// The bounded queue preserves frame order without blocking a GATT callback.
struct LinkRxFrame {
    uint32_t generation;
    uint16_t length;
    uint8_t data[512];
};
static QueueHandle_t g_rx_queue = nullptr;
static TaskHandle_t g_rx_task = nullptr;
static std::atomic<uint32_t> g_link_generation{0};
static std::atomic<uint32_t> g_rx_dropped{0};
static constexpr UBaseType_t RX_QUEUE_DEPTH = 12;

static void link_rx_worker(void *) {
    LinkRxFrame frame = {};
    for (;;) {
        if (xQueueReceive(g_rx_queue, &frame, portMAX_DELAY) != pdTRUE) continue;
        // Reject packets left over from previous encrypted BLE connections.
        if (frame.generation != g_link_generation.load()) continue;
        if (g_rx_cb) g_rx_cb(frame.data, frame.length, g_rx_ctx);
        const UBaseType_t free_bytes = uxTaskGetStackHighWaterMark(nullptr);
        if (free_bytes < 1024) {
            ESP_LOGW(TAG, "LINK RX STACK LOW: remaining_bytes=%u", (unsigned)free_bytes);
        }
    }
}

static int gap_event(struct ble_gap_event *event, void *arg);
static void start_advertising();

static bool frame_header_valid(const uint8_t *data, size_t len) {
    // Validate the complete Link V2 frame, including its CRC, before
    // acknowledging a BLE GATT write or enqueueing any device action.
    // The shared decoder copies the packed header safely rather than
    // reinterpreting a potentially unaligned BLE byte buffer as a struct.
    return mel_link_v2_decode(data, len, nullptr, nullptr);
}

static int access_cb(
    uint16_t conn_handle,
    uint16_t attr_handle,
    struct ble_gatt_access_ctxt *ctxt,
    void *arg
) {
    (void)arg;
    if (!ctxt || ctxt->op != BLE_GATT_ACCESS_OP_WRITE_CHR) {
        return BLE_ATT_ERR_UNLIKELY;
    }

    if (attr_handle != g_control_handle && attr_handle != g_bulk_handle) {
        return BLE_ATT_ERR_UNLIKELY;
    }

    const uint16_t len = OS_MBUF_PKTLEN(ctxt->om);
    if (len < MEL_LINK_V2_HEADER_SIZE || len > 512) {
        return BLE_ATT_ERR_INVALID_ATTR_VALUE_LEN;
    }

    if (!g_rx_queue) return BLE_ATT_ERR_UNLIKELY;
    LinkRxFrame frame = {};
    frame.generation = g_link_generation.load();
    frame.length = len;
    if (os_mbuf_copydata(ctxt->om, 0, len, frame.data) != 0) {
        return BLE_ATT_ERR_UNLIKELY;
    }
    if (!frame_header_valid(frame.data, len)) {
        ESP_LOGW(TAG, "Rejected malformed V2 frame len=%u", (unsigned)len);
        return BLE_ATT_ERR_UNLIKELY;
    }
    // A full queue returns an error; never ACK traffic we cannot process.
    if (xQueueSend(g_rx_queue, &frame, 0) != pdTRUE) {
        const uint32_t count = g_rx_dropped.fetch_add(1) + 1;
        if (count == 1 || (count % 64) == 0) {
            ESP_LOGE(TAG, "LINK RX QUEUE FULL: dropped=%lu", (unsigned long)count);
        }
        return BLE_ATT_ERR_UNLIKELY;
    }
    const UBaseType_t free_bytes = uxTaskGetStackHighWaterMark(nullptr);
    if (free_bytes < 1024) {
        ESP_LOGW(TAG, "NIMBLE HOST STACK LOW: remaining_bytes=%u", (unsigned)free_bytes);
    }
    return 0;
}

static const struct ble_gatt_svc_def g_services[] = {
    {
        .type = BLE_GATT_SVC_TYPE_PRIMARY,
        .uuid = &UUID_SERVICE.u,
        .characteristics = (struct ble_gatt_chr_def[]) {
            {
                .uuid = &UUID_CONTROL_RX.u,
                .access_cb = access_cb,
                .flags = BLE_GATT_CHR_F_WRITE | BLE_GATT_CHR_F_WRITE_ENC,
                .val_handle = &g_control_handle,
            },
            {
                .uuid = &UUID_EVENT_TX.u,
                .access_cb = access_cb,
                .flags = BLE_GATT_CHR_F_NOTIFY | BLE_GATT_CHR_F_INDICATE,
                .val_handle = &g_event_handle,
            },
            {
                .uuid = &UUID_BULK_RX.u,
                .access_cb = access_cb,
                .flags = BLE_GATT_CHR_F_WRITE | BLE_GATT_CHR_F_WRITE_NO_RSP | BLE_GATT_CHR_F_WRITE_ENC,
                .val_handle = &g_bulk_handle,
            },
            {0}
        }
    },
    {0}
};

static void start_advertising() {
    if (!g_started.load() || g_conn != BLE_HS_CONN_HANDLE_NONE) return;

    struct ble_hs_adv_fields fields = {};
    fields.flags = BLE_HS_ADV_F_DISC_GEN | BLE_HS_ADV_F_BREDR_UNSUP;
    fields.uuids16 = const_cast<ble_uuid16_t *>(&UUID_SERVICE);
    fields.num_uuids16 = 1;
    fields.uuids16_is_complete = 1;

    int rc = ble_gap_adv_set_fields(&fields);
    if (rc != 0) {
        ESP_LOGE(TAG, "adv fields failed rc=%d", rc);
        return;
    }

    struct ble_gap_adv_params params = {};
    params.conn_mode = BLE_GAP_CONN_MODE_UND;
    params.disc_mode = BLE_GAP_DISC_MODE_GEN;
    params.itvl_min = BLE_GAP_ADV_ITVL_MS(100);
    params.itvl_max = BLE_GAP_ADV_ITVL_MS(150);

    rc = ble_gap_adv_start(g_own_addr_type, nullptr, BLE_HS_FOREVER, &params, gap_event, nullptr);
    if (rc != 0 && rc != BLE_HS_EALREADY) {
        ESP_LOGE(TAG, "advertising failed rc=%d", rc);
        return;
    }
    ESP_LOGI(TAG, "MEL Link V2 advertising");
}

static int gap_event(struct ble_gap_event *event, void *arg) {
    (void)arg;
    switch (event->type) {
        case BLE_GAP_EVENT_CONNECT:
            if (event->connect.status == 0) {
                g_conn = event->connect.conn_handle;
                g_link_generation.fetch_add(1);
                g_ready.store(false);
                g_link_encrypted.store(false);
                g_pairing_passkey_visible.store(false);
                g_pairing_passkey.store(0);
                g_event_subscribed = false;
                g_mtu = ble_att_mtu(g_conn);
                ESP_LOGI(TAG, "Android connected conn=%u mtu=%u", g_conn, g_mtu);
                // Without actively initiating security, both ends can wait
                // forever: MINI withholds HELLO until encrypted, while Android
                // awaits HELLO before sending any encrypted application write.
                const int security_rc = ble_gap_security_initiate(g_conn);
                if (security_rc != 0 && security_rc != BLE_HS_EALREADY) {
                    ESP_LOGE(TAG, "BLE security initiate failed rc=%d", security_rc);
                    ble_gap_terminate(g_conn, BLE_ERR_REM_USER_CONN_TERM);
                }
            } else {
                g_conn = BLE_HS_CONN_HANDLE_NONE;
                start_advertising();
            }
            return 0;

        case BLE_GAP_EVENT_DISCONNECT: {
            ESP_LOGW(TAG, "Android disconnected reason=%d", event->disconnect.reason);
            g_conn = BLE_HS_CONN_HANDLE_NONE;
            g_link_generation.fetch_add(1);
            finish_indication(BLE_HS_ENOTCONN);
            g_mtu = 23;
            g_link_encrypted.store(false);
            g_pairing_passkey_visible.store(false);
            g_pairing_passkey.store(0);
            g_event_subscribed = false;
            const bool was_ready = g_ready.exchange(false);
            if (g_state_cb && was_ready) g_state_cb(false, g_state_ctx);
            start_advertising();
            return 0;
        }

        case BLE_GAP_EVENT_SUBSCRIBE:
            if (event->subscribe.attr_handle == g_event_handle) {
                g_event_subscribed = event->subscribe.cur_notify || event->subscribe.cur_indicate;
                const bool now_ready = g_event_subscribed && g_link_encrypted.load();
                const bool was_ready = g_ready.exchange(now_ready);
                ESP_LOGI(TAG, "event subscription notify=%d indicate=%d ready=%d",
                         event->subscribe.cur_notify, event->subscribe.cur_indicate,
                         now_ready ? 1 : 0);
                if (g_state_cb && was_ready != now_ready) g_state_cb(now_ready, g_state_ctx);
            }
            return 0;

        case BLE_GAP_EVENT_PASSKEY_ACTION: {
            if (event->passkey.conn_handle != g_conn) return 0;
            // Display a random passkey on MINI and require Android's native
            // passkey-entry sheet; every other pairing IO mode is rejected.
            if (event->passkey.params.action != BLE_SM_IOACT_DISP) {
                g_pairing_passkey_visible.store(false);
                g_pairing_passkey.store(0);
                ESP_LOGW(TAG, "Unsupported BLE MITM pairing IO action=%d",
                         event->passkey.params.action);
                ble_gap_terminate(g_conn, BLE_ERR_REM_USER_CONN_TERM);
                return 0;
            }
            const uint32_t passkey = esp_random() % 1000000U;
            struct ble_sm_io io = {};
            io.action = BLE_SM_IOACT_DISP;
            io.passkey = passkey;
            g_pairing_passkey.store(passkey);
            g_pairing_passkey_visible.store(true);
            const int rc = ble_sm_inject_io(event->passkey.conn_handle, &io);
            if (rc != 0) {
                g_pairing_passkey_visible.store(false);
                g_pairing_passkey.store(0);
                ESP_LOGE(TAG, "BLE passkey injection failed rc=%d", rc);
                ble_gap_terminate(g_conn, BLE_ERR_REM_USER_CONN_TERM);
                return 0;
            }
            // Never log the numeric passkey; the MINI display is its only source.
            ESP_LOGI(TAG, "BLE MITM passkey displayed on MINI; awaiting Android entry");
            return 0;
        }

        case BLE_GAP_EVENT_ENC_CHANGE: {
            if (event->enc_change.conn_handle != g_conn) return 0;
            struct ble_gap_conn_desc desc = {};
            bool encrypted = false;
            bool authenticated = false;
            bool bonded = false;
            if (event->enc_change.status == 0 && ble_gap_conn_find(g_conn, &desc) == 0) {
                encrypted = desc.sec_state.encrypted;
                authenticated = desc.sec_state.authenticated;
                bonded = desc.sec_state.bonded;
            }
            const bool secure = encrypted && authenticated && bonded;
            g_link_encrypted.store(secure);
            if (!secure) {
                g_pairing_passkey_visible.store(false);
                g_pairing_passkey.store(0);
                g_ready.store(false);
                ESP_LOGW(TAG, "BLE security rejected: encrypted=%d authenticated=%d bonded=%d status=%d",
                         encrypted ? 1 : 0, authenticated ? 1 : 0, bonded ? 1 : 0,
                         event->enc_change.status);
                ble_gap_terminate(g_conn, BLE_ERR_REM_USER_CONN_TERM);
            } else {
                g_pairing_passkey_visible.store(false);
                g_pairing_passkey.store(0);
                ESP_LOGI(TAG, "Link V2 BLE authenticated, encrypted and bonded");
            }
            const bool now_ready = secure && g_event_subscribed;
            const bool was_ready = g_ready.exchange(now_ready);
            if (g_state_cb && was_ready != now_ready) g_state_cb(now_ready, g_state_ctx);
            return 0;
        }

        case BLE_GAP_EVENT_MTU:
            if (event->mtu.conn_handle == g_conn) {
                g_mtu = event->mtu.value;
                ESP_LOGI(TAG, "MTU=%u", g_mtu);
            }
            return 0;

        case BLE_GAP_EVENT_NOTIFY_TX:
            if (event->notify_tx.conn_handle == g_conn && event->notify_tx.attr_handle == g_event_handle) {
                if (event->notify_tx.indication) {
                    // status=0 reports transmission, not the peer's ATT CONFIRM.
                    // EDONE is the only successful terminal indication event.
                    if (event->notify_tx.status != 0) {
                        finish_indication(event->notify_tx.status);
                    }
                } else if (event->notify_tx.status != 0) {
                    ESP_LOGW(TAG, "notification tx status=%d", event->notify_tx.status);
                }
            }
            return 0;

        case BLE_GAP_EVENT_ADV_COMPLETE:
            if (g_conn == BLE_HS_CONN_HANDLE_NONE) start_advertising();
            return 0;

        default:
            return 0;
    }
}

static void on_reset(int reason) {
    ESP_LOGW(TAG, "NimBLE reset reason=%d", reason);
    g_conn = BLE_HS_CONN_HANDLE_NONE;
    g_link_generation.fetch_add(1);
    finish_indication(BLE_HS_ENOTCONN);
    g_mtu = 23;
    g_event_subscribed = false;
    g_link_encrypted.store(false);
    g_ready.store(false);
    if (g_state_cb) g_state_cb(false, g_state_ctx);
}

static void on_sync() {
    int rc = ble_hs_util_ensure_addr(0);
    if (rc != 0) {
        ESP_LOGE(TAG, "No BLE identity rc=%d", rc);
        return;
    }
    rc = ble_hs_id_infer_auto(0, &g_own_addr_type);
    if (rc != 0) {
        ESP_LOGE(TAG, "Address type failed rc=%d", rc);
        return;
    }
    start_advertising();
}

static void host_task(void *arg) {
    (void)arg;
    nimble_port_run();
    nimble_port_freertos_deinit();
}

esp_err_t mel_link_v2_server_start(void) {
    bool expected = false;
    if (!g_started.compare_exchange_strong(expected, true)) return ESP_OK;

    g_tx_mutex = xSemaphoreCreateMutex();
    g_tx_done = xSemaphoreCreateBinary();
    if (!g_tx_mutex || !g_tx_done) {
        g_started.store(false);
        return ESP_ERR_NO_MEM;
    }

    // The Wi-Fi driver needs contiguous internal RAM later in app_main().
    // The original #2773 worker reserved an 8 KiB internal stack plus ~6 KiB
    // of internal queue storage before esp_wifi_init(), starving Wi-Fi.
    // This Link V2 worker handles RAM-based session, audio and JSON frames;
    // firmware/flash operations must NOT be executed on its PSRAM stack.
    const size_t internal_before = heap_caps_get_free_size(MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT);
    const size_t largest_before = heap_caps_get_largest_free_block(MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT);
    g_rx_queue = xQueueCreateWithCaps(
        RX_QUEUE_DEPTH, sizeof(LinkRxFrame), MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT
    );
    const BaseType_t worker_created = g_rx_queue
        ? xTaskCreateWithCaps(
            link_rx_worker, "mel_link_rx", 8192, nullptr, 5, &g_rx_task,
            MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT
          )
        : pdFAIL;
    if (worker_created != pdPASS) {
        const bool queue_was_reserved = g_rx_queue != nullptr;
        if (g_rx_queue) vQueueDeleteWithCaps(g_rx_queue);
        g_rx_queue = nullptr;
        ESP_LOGE(TAG, "LINK RX PSRAM reservation failed queue=%d worker=%d",
                 queue_was_reserved ? 1 : 0, worker_created == pdPASS ? 1 : 0);
        g_started.store(false);
        return ESP_ERR_NO_MEM;
    }
    ESP_LOGI(TAG,
             "LINK RX PSRAM RESERVED queue_bytes=%u stack_bytes=8192 internal_before=%u largest_before=%u internal_after=%u largest_after=%u",
             (unsigned)(RX_QUEUE_DEPTH * sizeof(LinkRxFrame)),
             (unsigned)internal_before, (unsigned)largest_before,
             (unsigned)heap_caps_get_free_size(MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT),
             (unsigned)heap_caps_get_largest_free_block(MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT));

    esp_err_t err = nimble_port_init();
    if (err != ESP_OK) {
        g_started.store(false);
        return err;
    }

    ble_svc_gap_init();
    ble_svc_gatt_init();
#if CONFIG_BT_NIMBLE_GAP_SERVICE
    ble_svc_gap_device_name_set("MEL MINI");
#endif

    int rc = ble_gatts_count_cfg(g_services);
    if (rc == 0) rc = ble_gatts_add_svcs(g_services);
    if (rc != 0) {
        ESP_LOGE(TAG, "GATT service init failed rc=%d", rc);
        g_started.store(false);
        return ESP_FAIL;
    }

    // Require LE Secure Connections with MITM-authenticated passkey pairing.
    // Just Works is never accepted as a ready Link V2 session.
    ble_hs_cfg.sm_bonding = 1;
    ble_hs_cfg.sm_sc = 1;
    ble_hs_cfg.sm_mitm = 1;
    ble_hs_cfg.sm_io_cap = BLE_SM_IO_CAP_DISP_ONLY;
    ble_hs_cfg.sm_our_key_dist |= BLE_SM_PAIR_KEY_DIST_ENC | BLE_SM_PAIR_KEY_DIST_ID;
    ble_hs_cfg.sm_their_key_dist |= BLE_SM_PAIR_KEY_DIST_ENC | BLE_SM_PAIR_KEY_DIST_ID;
    ble_hs_cfg.reset_cb = on_reset;
    ble_hs_cfg.store_status_cb = ble_store_util_status_rr;
    // Register NimBLE's persistent bond-store callbacks before starting host.
    ble_store_config_init();
    ble_hs_cfg.sync_cb = on_sync;
    ble_att_set_preferred_mtu(MEL_LINK_V2_DEFAULT_MTU);
    nimble_port_freertos_init(host_task);
    return ESP_OK;
}

bool mel_link_v2_server_ready(void) {
    return g_ready.load() && g_link_encrypted.load() &&
        g_conn != BLE_HS_CONN_HANDLE_NONE && g_event_subscribed;
}

bool mel_link_v2_server_pairing_passkey(uint32_t *passkey_out) {
    if (!passkey_out || !g_pairing_passkey_visible.load()) return false;
    const uint32_t passkey = g_pairing_passkey.load();
    if (!g_pairing_passkey_visible.load()) return false;
    *passkey_out = passkey;
    return true;
}

uint16_t mel_link_v2_server_mtu(void) {
    return g_mtu;
}

void mel_link_v2_server_set_rx_callback(mel_link_v2_rx_cb cb, void *ctx) {
    g_rx_cb = cb;
    g_rx_ctx = ctx;
}

void mel_link_v2_server_set_state_callback(mel_link_v2_state_cb cb, void *ctx) {
    g_state_cb = cb;
    g_state_ctx = ctx;
}

static esp_err_t send_frame(const uint8_t *frame, size_t len, bool indicate) {
    if (!mel_link_v2_server_ready() || !frame || !frame_header_valid(frame, len)) {
        return ESP_ERR_INVALID_STATE;
    }
    const uint32_t generation = g_link_generation.load();
    const size_t max_value = g_mtu > 3 ? g_mtu - 3 : 20;
    if (len > max_value) return ESP_ERR_INVALID_SIZE;

    if (!g_tx_mutex || !g_tx_done) return ESP_ERR_INVALID_STATE;
    if (xSemaphoreTake(g_tx_mutex, pdMS_TO_TICKS(5000)) != pdTRUE) return ESP_ERR_TIMEOUT;

    // A queued send must not cross a disconnect/reconnect while waiting
    // for the previous TX. Revalidate the authenticated link and MTU.
    if (generation != g_link_generation.load() || !mel_link_v2_server_ready()) {
        xSemaphoreGive(g_tx_mutex);
        return ESP_ERR_INVALID_STATE;
    }
    const uint16_t conn = g_conn;
    if (len > (g_mtu > 3 ? g_mtu - 3 : 20)) {
        xSemaphoreGive(g_tx_mutex);
        return ESP_ERR_INVALID_SIZE;
    }
    // Never submit a second confirmed frame while an earlier accepted one
    // remains unresolved, including after a caller timeout. Notifications
    // still flow independently through their existing CREDIT mechanism.
    if (indicate && g_tx_status.load() == TX_PENDING) {
        xSemaphoreGive(g_tx_mutex);
        return ESP_ERR_TIMEOUT;
    }

    // NimBLE may temporarily exhaust an ATT mbuf or GATT procedure.
    // Retry only a synchronous resource refusal, never an accepted indication
    // whose acknowledgement could have been lost. The host consumes the mbuf
    // on every call (including failure), so allocate a fresh one each attempt.
    constexpr unsigned max_attempts = 4;
    int rc = BLE_HS_ENOMEM;
    for (unsigned attempt = 0; attempt < max_attempts; ++attempt) {
        if (generation != g_link_generation.load() || !mel_link_v2_server_ready() ||
            conn != g_conn) {
            xSemaphoreGive(g_tx_mutex);
            return ESP_ERR_INVALID_STATE;
        }
        if (len > (g_mtu > 3 ? g_mtu - 3 : 20)) {
            xSemaphoreGive(g_tx_mutex);
            return ESP_ERR_INVALID_SIZE;
        }
        if (indicate) {
            while (xSemaphoreTake(g_tx_done, 0) == pdTRUE) {}
            g_tx_status.store(TX_PENDING);
        }

        struct os_mbuf *om = ble_hs_mbuf_from_flat(frame, len);
        const bool mbuf_allocated = om != nullptr;
        rc = om ? (indicate
            ? ble_gatts_indicate_custom(conn, g_event_handle, om)
            : ble_gatts_notify_custom(conn, g_event_handle, om))
            : BLE_HS_ENOMEM;
        if (rc == 0) break;
        // A synchronous refusal did not accept the indication; no ACK is due.
        if (indicate) g_tx_status.store(TX_IDLE);
        if (rc == BLE_HS_ENOMEM) {
            ESP_LOGW(TAG, "GATT TX ENOMEM source=%s attempt=%u",
                     mbuf_allocated ? "host" : "mbuf", attempt + 1);
        }
        if (rc != BLE_HS_ENOMEM || attempt + 1 == max_attempts) break;
        ESP_LOGW(TAG, "GATT TX resource retry attempt=%u generation=%u",
                 attempt + 1, (unsigned)generation);
        vTaskDelay(pdMS_TO_TICKS(40 * (attempt + 1)));
    }
    if (rc != 0) {
        ESP_LOGW(TAG, "GATT TX rejected rc=%d indicate=%d len=%u mtu=%u generation=%u",
                 rc, indicate ? 1 : 0, (unsigned)len, (unsigned)g_mtu,
                 (unsigned)generation);
        xSemaphoreGive(g_tx_mutex);
        return rc == BLE_HS_ENOMEM ? ESP_ERR_NO_MEM : ESP_FAIL;
    }

    if (!indicate) {
        // Notifications are already flow-controlled by Link V2 CREDIT frames.
        // Do not serialize every packet on BLE_GAP_EVENT_NOTIFY_TX: that made
        // multi-second STT uploads stall for seconds per ADPCM block.
        xSemaphoreGive(g_tx_mutex);
        return ESP_OK;
    }

    // The semaphore is only a wake-up hint: a delayed signal from the
    // previous indication must never be mistaken for this frame's ACK.
    const TickType_t started = xTaskGetTickCount();
    const TickType_t budget = pdMS_TO_TICKS(5000);
    while (g_tx_status.load() == TX_PENDING &&
           generation == g_link_generation.load()) {
        const TickType_t elapsed = xTaskGetTickCount() - started;
        if (elapsed >= budget) break;
        xSemaphoreTake(g_tx_done, budget - elapsed);
    }
    const int status = g_tx_status.load();
    const bool completed = status != TX_PENDING;
    const bool same_link = generation == g_link_generation.load() &&
                           conn == g_conn && mel_link_v2_server_ready();
    xSemaphoreGive(g_tx_mutex);
    if (!same_link) return ESP_ERR_INVALID_STATE;
    if (!completed) return ESP_ERR_TIMEOUT;
    return status == BLE_HS_EDONE ? ESP_OK : ESP_FAIL;
}

esp_err_t mel_link_v2_server_notify(const uint8_t *frame, size_t len) {
    return send_frame(frame, len, false);
}

esp_err_t mel_link_v2_server_indicate(const uint8_t *frame, size_t len) {
    return send_frame(frame, len, true);
}
