#pragma once
// Minimale Improv-serial (https://www.improv-wifi.com/serial/): de installatiepagina (ESP Web Tools)
// vraagt na het flashen via USB naar het wifi-netwerk en stuurt het hierheen.

#include <Arduino.h>
#include <WiFi.h>
#include <Preferences.h>

#ifndef FW_VERSION
#define FW_VERSION 0
#endif

namespace improv {

enum : uint8_t { TYPE_STATE = 1, TYPE_ERROR = 2, TYPE_RPC = 3, TYPE_RESULT = 4 };
enum : uint8_t { ST_READY = 2, ST_PROVISIONING = 3, ST_PROVISIONED = 4 };
enum : uint8_t { CMD_WIFI = 1, CMD_STATE = 2, CMD_INFO = 3, CMD_SCAN = 4 };

static uint8_t buf[256];
static size_t len = 0;

inline void sendPkt(uint8_t type, const uint8_t *data, uint8_t n) {
  uint8_t head[9] = {'I', 'M', 'P', 'R', 'O', 'V', 1, type, n};
  uint8_t sum = 0;
  for (uint8_t b : head) sum += b;
  for (uint8_t i = 0; i < n; i++) sum += data[i];
  Serial.write(head, 9);
  Serial.write(data, n);
  Serial.write(sum);
  Serial.write('\n');
}

inline void sendState(uint8_t s) { sendPkt(TYPE_STATE, &s, 1); }
inline void sendError(uint8_t e) { sendPkt(TYPE_ERROR, &e, 1); }

/** RPC-antwoord met een lijst strings. */
inline void sendResult(uint8_t cmd, std::initializer_list<String> strs) {
  uint8_t out[250];
  size_t n = 2;
  for (const String &s : strs) {
    size_t l = min((size_t)s.length(), (size_t)60);
    if (n + 1 + l > sizeof(out)) break;
    out[n++] = l;
    memcpy(out + n, s.c_str(), l);
    n += l;
  }
  out[0] = cmd;
  out[1] = n - 2;
  sendPkt(TYPE_RESULT, out, n);
}


inline bool connect(const String &ssid, const String &pass) {
  WiFi.begin(ssid.c_str(), pass.c_str());
  for (int i = 0; i < 60 && WiFi.status() != WL_CONNECTED; i++) delay(250);
  if (WiFi.status() != WL_CONNECTED) return false;
  Preferences p;
  p.begin("wifi", false);
  p.putString("ssid", ssid);
  p.putString("pass", pass);
  p.end();
  return true;
}

inline void handle(const uint8_t *d, uint8_t n) {
  if (n < 2) return sendError(1);
  uint8_t cmd = d[0];
  if (cmd == CMD_WIFI) {
    if (n < 3) return sendError(1);
    uint8_t sl = d[2];
    if (4 + sl > n) return sendError(1);
    String ssid((const char *)d + 3, sl);
    uint8_t pl = d[3 + sl];
    if (4 + sl + pl > n) return sendError(1);
    String pass((const char *)d + 4 + sl, pl);
    sendState(ST_PROVISIONING);
    if (connect(ssid, pass)) {
      sendState(ST_PROVISIONED);
      sendResult(CMD_WIFI, {});
    } else {
      sendError(3);
      sendState(ST_READY);
    }
  } else if (cmd == CMD_STATE) {
    if (WiFi.status() == WL_CONNECTED) {
      sendState(ST_PROVISIONED);
      sendResult(CMD_STATE, {});
    } else {
      sendState(ST_READY);
    }
  } else if (cmd == CMD_INFO) {
    sendResult(CMD_INFO, {"BitterFM-knop", String(FW_VERSION), "ESP32-S3", "BitterFM-knop"});
  } else if (cmd == CMD_SCAN) {
    int k = WiFi.scanNetworks();
    for (int i = 0; i < k; i++) {
      sendResult(CMD_SCAN, {WiFi.SSID(i), String(WiFi.RSSI(i)), WiFi.encryptionType(i) == WIFI_AUTH_OPEN ? "NO" : "YES"});
    }
    WiFi.scanDelete();
    sendResult(CMD_SCAN, {});
  } else {
    sendError(2);
  }
}

/** In loop() aanroepen: leest de seriële poort en handelt Improv-pakketten af. */
inline void poll() {
  while (Serial.available()) {
    uint8_t b = Serial.read();
    static const char H[] = "IMPROV";
    if (len < 6 && b != (uint8_t)H[len]) {
      len = (b == 'I') ? 1 : 0;
      if (len) buf[0] = b;
      continue;
    }
    buf[len++] = b;
    if (len >= 9) {
      size_t total = 9 + buf[8] + 1;
      if (len == total) {
        uint8_t sum = 0;
        for (size_t i = 0; i < total - 1; i++) sum += buf[i];
        if (sum == buf[total - 1] && buf[7] == TYPE_RPC) {
          handle(buf + 9, buf[8]);
        } else if (sum != buf[total - 1]) {
          sendError(1);
        }
        len = 0;
      }
    }
    if (len >= sizeof(buf)) len = 0;
  }
}

}  // namespace improv
