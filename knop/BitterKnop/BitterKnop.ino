// BitterFM-knop: muurbediening voor de WiiM op het Elecrow 2.1" draaiknopscherm.
// Draaien = volume, kort indrukken of tikken = pauze/spelen, vegen = volgende/vorige,
// lang indrukken = uit (pauze + scherm uit). Toont titel, artiest en albumhoes.
// Praat rechtstreeks met de WiiM (LinkPlay HTTP API, https met eigen certificaat).
// Updates komen vanzelf van radio.gijsbitter.nl/knop/ (gebouwd door GitHub Actions).

#include <Arduino.h>
#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <HTTPClient.h>
#include <HTTPUpdate.h>
#include <Preferences.h>
#include <ArduinoJson.h>
#include <JPEGDEC.h>
#include <lvgl.h>
#include <esp_heap_caps.h>
#include <soc/soc.h>
#include <soc/gpio_reg.h>
#include "board.h"
#include <WebServer.h>
#include <ESPmDNS.h>
#include "improv.h"

LV_FONT_DECLARE(bfm_30);
LV_FONT_DECLARE(bfm_22);
LV_FONT_DECLARE(bfm_100);  // alleen cijfers, : en ° (klok)

static const char *UPDATE_BASE = "https://radio.gijsbitter.nl/knop/";
static const char *DEFAULT_WIIM = "192.168.2.172";
static const uint32_t LIME = 0xc8fa0a;
static const uint8_t BRIGHT = 210;
static const uint32_t IDLE_DIM_MS = 5 * 60 * 1000;  // niets speelt en niets aangeraakt: klok gedimd
static const uint8_t DIM = 70;
// Weer: Open-Meteo (gratis, geen account). Plaats van de knop.
static const char *WEATHER_LAT = "51.93";  // Rotterdam Blijdorp
static const char *WEATHER_LON = "4.46";
static const int VOL_STEP = 2;                      // per klik van de knop

/* ------------------------------------------------------------------ gedeelde toestand */

struct Status {
  bool wifi = false;
  bool online = false;
  bool everOnline = false;
  char state[8] = "";  // play / pause / stop / load
  int vol = -1;
  char mode[4] = "";
  char title[160] = "";
  char artist[160] = "";
  char art[320] = "";
  uint32_t seq = 0;  // telt op bij elke wijziging
};

static SemaphoreHandle_t lock;
static Status st;

struct Weather {
  bool ok = false;
  float now = 0;
  int code = 0;
  float lo = 0, hi = 0;
  int rain = 0;          // max. kans op regen vandaag (%)
  int hour[4];           // uur van de komende tijdvakken
  float temp[4];
  int hrain[4];
  uint32_t seq = 0;
};
static Weather wx;

// Gezinsagenda (agenda.gijsbitter.nl/api/vandaag, met de sleutel uit de abonneer-link).
struct AgItem {
  char t[6] = "";   // begintijd, leeg = hele dag
  char e[6] = "";   // eindtijd
  char title[64] = "";
  uint32_t col[4];
  uint8_t nc = 0;
  bool tomorrow = false;
};
struct Agenda {
  int state = 0;  // 0 = niet gekoppeld, 1 = goed, 2 = niet bereikbaar
  int n = 0;
  AgItem it[16];
  uint32_t seq = 0;
};
static Agenda ag;
static String agendaLink;               // zoals geplakt op de instellingenpagina
static volatile bool agendaDirty = true;
static String pendingWiim;              // nieuw WiiM-adres van de instellingenpagina
static volatile bool wiimDirty = false;
static WebServer web(80);  // instellingenpagina

// Opdrachten van het scherm naar de netwerktaak.
static volatile int wantVol = -1;           // laatste gewenste volume
static volatile uint32_t volTouchedAt = 0;  // knop recent gedraaid: uitgelezen volume even negeren
static QueueHandle_t cmdQ;                  // const char* met een setPlayerCmd

// Albumhoes: twee buffers van 480x480 RGB565; de netwerktaak vult de buffer die niet getoond wordt.
static uint16_t *artBuf[2];
static volatile int artReady = -1;  // index die klaar is om te tonen
static volatile int artShown = -1;
static volatile bool artNone = false;  // geen hoes voor dit nummer
static lv_image_dsc_t artDsc[2];

/* ------------------------------------------------------------------ draaiknop (interrupt) */

static const int8_t TRANS[16] = {0, -1, 1, 0, 1, 0, 0, -1, -1, 0, 0, 1, 0, 1, -1, 0};
static volatile uint8_t encLast = 0;
static volatile int8_t encAcc = 0;
static volatile int32_t encClicks = 0;

static inline uint8_t IRAM_ATTR encRead() {
  uint8_t a = (REG_READ(GPIO_IN1_REG) >> (ENC_A - 32)) & 1;
  uint8_t b = (REG_READ(GPIO_IN_REG) >> ENC_B) & 1;
  return (a << 1) | b;
}

static void IRAM_ATTR encIsr() {
  uint8_t s = encRead();
  encAcc += TRANS[(encLast << 2) | s];
  encLast = s;
  if (encAcc >= 4) {
    encClicks++;
    encAcc = 0;
  } else if (encAcc <= -4) {
    encClicks--;
    encAcc = 0;
  }
}

/* ------------------------------------------------------------------ WiiM */

static String wiimIp;
static WiFiClientSecure wiimTls;
static HTTPClient wiimHttp;

static bool wiimGet(const String &cmd, String &out, uint16_t timeout = 2500) {
  wiimHttp.setReuse(true);
  wiimHttp.setTimeout(timeout);
  wiimHttp.setConnectTimeout(timeout);
  if (!wiimHttp.begin(wiimTls, "https://" + wiimIp + "/httpapi.asp?command=" + cmd)) return false;
  int code = wiimHttp.GET();
  bool ok = code == 200;
  if (ok) out = wiimHttp.getString();
  if (!ok) wiimHttp.end();
  return ok;
}

static void wiimCmd(const String &cmd) {
  String r;
  wiimGet(cmd, r);
}

/** LinkPlay geeft titels als hex-gecodeerde UTF-8. */
static String unhex(const char *s) {
  size_t n = strlen(s);
  if (n == 0 || n % 2) return String(s);
  for (size_t i = 0; i < n; i++)
    if (!isxdigit((unsigned char)s[i])) return String(s);
  String o;
  o.reserve(n / 2);
  for (size_t i = 0; i < n; i += 2) {
    char h[3] = {s[i], s[i + 1], 0};
    o += (char)strtol(h, nullptr, 16);
  }
  return o;
}

static String clean(const String &v) {
  String t = v;
  t.trim();
  String l = t;
  l.toLowerCase();
  if (l == "unknow" || l == "unknown" || l == "un_known" || l == "null" || l == "none" || l == "-" || l.startsWith("http")) return "";
  return t;
}

static bool isRadio(const char *m) { return !strcmp(m, "10") || !strcmp(m, "11") || !strcmp(m, "20") || !strcmp(m, "36"); }

/** Zoekt de WiiM in het eigen /24-netwerk (poort 443 open + getStatusEx antwoordt). */
static bool findWiim() {
  IPAddress me = WiFi.localIP();
  for (int i = 1; i < 255; i++) {
    IPAddress ip(me[0], me[1], me[2], i);
    if (ip == me) continue;
    WiFiClient c;
    if (!c.connect(ip, 443, 120)) continue;
    c.stop();
    String old = wiimIp, r;
    wiimIp = ip.toString();
    wiimHttp.end();
    if (wiimGet("getStatusEx", r) && r.indexOf("DeviceName") >= 0) {
      Preferences p;
      p.begin("knop", false);
      p.putString("wiim", wiimIp);
      p.end();
      return true;
    }
    wiimIp = old;
    wiimHttp.end();
  }
  return false;
}

/* ------------------------------------------------------------------ albumhoes */

static uint8_t *dlBuf;
static const size_t DL_MAX = 900 * 1024;
static uint16_t *decBuf;
static const size_t DEC_MAX = 1280 * 1280;  // pixels
static int decW, decH;
static JPEGDEC jpeg;

static int jpegDraw(JPEGDRAW *p) {
  for (int y = 0; y < p->iHeight; y++) {
    int dy = p->y + y;
    if (dy >= decH) break;
    int w = min(p->iWidth, decW - p->x);
    if (w <= 0) break;
    memcpy(decBuf + dy * decW + p->x, p->pPixels + y * p->iWidth, w * 2);
  }
  return 1;
}

static bool loadArt(const String &url, uint16_t *dst) {
  WiFiClientSecure tls;
  tls.setInsecure();
  HTTPClient h;
  h.useHTTP10(true);  // geen chunked antwoord
  h.setFollowRedirects(HTTPC_STRICT_FOLLOW_REDIRECTS);
  h.setTimeout(6000);
  if (!h.begin(tls, url)) return false;
  if (h.GET() != 200) {
    h.end();
    return false;
  }
  WiFiClient *s = h.getStreamPtr();
  int size = h.getSize();
  size_t n = 0;
  uint32_t t0 = millis();
  while ((size < 0 || (int)n < size) && n < DL_MAX && millis() - t0 < 10000) {
    int a = s->available();
    if (a > 0) {
      n += s->readBytes(dlBuf + n, min((size_t)a, DL_MAX - n));
    } else if (!s->connected()) {
      break;
    } else {
      delay(5);
    }
  }
  h.end();
  if (n < 100 || dlBuf[0] != 0xFF || dlBuf[1] != 0xD8) return false;  // alleen JPEG

  if (!jpeg.openRAM(dlBuf, n, jpegDraw)) return false;
  int w = jpeg.getWidth(), hgt = jpeg.getHeight();
  int scale = 1, opt = 0;
  // Zo klein mogelijk decoderen, maar niet kleiner dan 480 aan de korte kant.
  while (scale < 8 && min(w, hgt) / (scale * 2) >= 480) scale *= 2;
  while (scale < 8 && (size_t)((w / scale + 16) * (hgt / scale + 16)) > DEC_MAX) scale *= 2;
  opt = scale == 2 ? JPEG_SCALE_HALF : scale == 4 ? JPEG_SCALE_QUARTER : scale == 8 ? JPEG_SCALE_EIGHTH : 0;
  decW = (w + scale - 1) / scale;
  decH = (hgt + scale - 1) / scale;
  if ((size_t)decW * decH > DEC_MAX) {
    jpeg.close();
    return false;
  }
  jpeg.setPixelType(RGB565_LITTLE_ENDIAN);
  bool ok = jpeg.decode(0, 0, opt);
  jpeg.close();
  if (!ok) return false;

  // Vierkant uit het midden, naar 480x480 (dichtstbijzijnde pixel).
  int side = min(decW, decH);
  int ox = (decW - side) / 2, oy = (decH - side) / 2;
  for (int y = 0; y < 480; y++) {
    const uint16_t *row = decBuf + (oy + y * side / 480) * decW + ox;
    uint16_t *d = dst + y * 480;
    for (int x = 0; x < 480; x++) d[x] = row[x * side / 480];
  }
  return true;
}

/* ------------------------------------------------------------------ updates */

static volatile bool updating = false;
static volatile bool screenLit = true;  // voor de netwerktaak: rustiger uitlezen als het scherm uit is

static volatile bool forceUpdate = false;
static String updStatus = "nog niet gecontroleerd";  // voor de instellingenpagina  // knop 'Nu bijwerken' op de instellingenpagina

/** Kijkt of er een nieuwere versie is; installeert als er niets speelt (of als het gevraagd is). */
static void checkUpdate(bool busy) {
  WiFiClientSecure tls;
  tls.setInsecure();
  HTTPClient h;
  h.setTimeout(5000);
  if (!h.begin(tls, String(UPDATE_BASE) + "versie.txt")) return;
  int code = h.GET();
  String body = code == 200 ? h.getString() : "";
  h.end();
  long v = body.toInt();
  if (code != 200) {
    updStatus = "versie-check mislukt (" + String(code) + ")";
    return;
  }
  updStatus = "online versie " + String(v);
  if (v <= FW_VERSION) return;
  if (busy && !forceUpdate) return;  // muziek speelt: later opnieuw proberen
  forceUpdate = false;
  updating = true;
  WiFiClientSecure tls2;
  tls2.setInsecure();
  httpUpdate.rebootOnUpdate(true);
  t_httpUpdate_return r = httpUpdate.update(tls2, String(UPDATE_BASE) + "firmware.bin");
  updating = false;  // alleen bij een mislukte update
  if (r == HTTP_UPDATE_FAILED) {
    updStatus = "update naar " + String(v) + " mislukt: " + httpUpdate.getLastErrorString();
    Preferences p;
    p.begin("knop", false);
    p.putString("upderr", updStatus);
    p.end();
  }
}

/* ------------------------------------------------------------------ weer */

static void fetchWeather() {
  WiFiClientSecure tls;
  tls.setInsecure();
  HTTPClient h;
  h.useHTTP10(true);
  h.setTimeout(6000);
  String url = String("https://api.open-meteo.com/v1/forecast?latitude=") + WEATHER_LAT + "&longitude=" + WEATHER_LON +
               "&current=temperature_2m,weather_code&hourly=temperature_2m,precipitation_probability"
               "&daily=temperature_2m_max,temperature_2m_min,precipitation_probability_max"
               "&timezone=Europe%2FAmsterdam&forecast_days=2";
  if (!h.begin(tls, url)) return;
  if (h.GET() != 200) {
    h.end();
    return;
  }
  JsonDocument doc;
  DeserializationError e = deserializeJson(doc, h.getStream());
  h.end();
  if (e) return;
  Weather w;
  w.ok = true;
  w.now = doc["current"]["temperature_2m"] | 0.0f;
  w.code = doc["current"]["weather_code"] | 0;
  w.hi = doc["daily"]["temperature_2m_max"][0] | 0.0f;
  w.lo = doc["daily"]["temperature_2m_min"][0] | 0.0f;
  w.rain = doc["daily"]["precipitation_probability_max"][0] | 0;
  // Uurwaarden beginnen om 00:00 vandaag; komende tijdvakken om de 3 uur.
  String cur = doc["current"]["time"] | "";  // 2026-12-03T13:45
  int hNow = cur.length() >= 13 ? cur.substring(11, 13).toInt() : 0;
  JsonArray ht = doc["hourly"]["temperature_2m"], hr = doc["hourly"]["precipitation_probability"];
  for (int i = 0; i < 4; i++) {
    int idx = min(hNow + 3 * (i + 1), (int)ht.size() - 1);
    w.hour[i] = idx % 24;
    w.temp[i] = ht[idx] | 0.0f;
    w.hrain[i] = hr[idx] | 0;
  }
  xSemaphoreTake(lock, portMAX_DELAY);
  w.seq = wx.seq + 1;
  wx = w;
  xSemaphoreGive(lock);
}

/* ------------------------------------------------------------------ agenda */

/** Abonneer-link (webcal://…/api/ics?token=…) -> https://…/api/vandaag?token=… */
static String agendaApi(String u) {
  u.trim();
  u.replace("webcal://", "https://");
  int q = u.indexOf("token=");
  int hs = u.indexOf("://");
  if (q < 0 || hs < 0) return "";
  String token = u.substring(q + 6);
  int amp = token.indexOf('&');
  if (amp >= 0) token = token.substring(0, amp);
  int pe = u.indexOf('/', hs + 3);
  String host = pe > 0 ? u.substring(0, pe) : u;
  if (host.startsWith("http://")) host = "https://" + host.substring(7);
  return host + "/api/vandaag?token=" + token;
}

static void fetchAgenda(const String &link) {
  static Agenda a;  // groot: niet op de stack
  a = Agenda();
  String api = agendaApi(link);
  if (api.length()) {
    a.state = 2;
    WiFiClientSecure tls;
    tls.setInsecure();
    HTTPClient h;
    h.useHTTP10(true);
    h.setTimeout(8000);
    if (h.begin(tls, api)) {
      if (h.GET() == 200) {
        JsonDocument doc;
        if (!deserializeJson(doc, h.getStream())) {
          a.state = 1;
          for (int day = 0; day < 2; day++) {
            for (JsonObject o : doc[day ? "morgen" : "vandaag"].as<JsonArray>()) {
              if (a.n >= 16) break;
              AgItem &it = a.it[a.n++];
              strlcpy(it.t, o["t"] | "", sizeof(it.t));
              strlcpy(it.e, o["e"] | "", sizeof(it.e));
              strlcpy(it.title, o["title"] | "", sizeof(it.title));
              it.tomorrow = day == 1;
              for (const char *c : o["c"].as<JsonArray>()) {
                if (it.nc < 4 && c && c[0] == '#') it.col[it.nc++] = strtoul(c + 1, nullptr, 16);
              }
            }
          }
        }
      }
      h.end();
    }
  }
  xSemaphoreTake(lock, portMAX_DELAY);
  uint32_t seq = ag.seq + 1;
  ag = a;
  ag.seq = seq;
  xSemaphoreGive(lock);
}

/* ------------------------------------------------------------------ radio: nummer + hoes */

static String urlencode(const String &v) {
  String o;
  const char *hex = "0123456789ABCDEF";
  for (unsigned char c : v) {
    if (isalnum(c) || c == '-' || c == '_' || c == '.' || c == '~') o += (char)c;
    else {
      o += '%';
      o += hex[c >> 4];
      o += hex[c & 15];
    }
  }
  return o;
}

static void radioNow(const String &uri, String &title, String &artist, String &art) {
  WiFiClientSecure tls;
  tls.setInsecure();
  HTTPClient h;
  h.useHTTP10(true);
  h.setTimeout(9000);
  if (!h.begin(tls, String("https://radio.gijsbitter.nl/api/knop-nu?url=") + urlencode(uri))) return;
  if (h.GET() == 200) {
    JsonDocument d;
    if (!deserializeJson(d, h.getStream())) {
      title = d["title"] | "";
      artist = d["artist"] | "";
      art = d["art"] | "";
    }
  }
  h.end();
}

/* ------------------------------------------------------------------ netwerktaak (core 0) */

static void netTask(void *) {
  wiimTls.setInsecure();
  uint32_t lastPoll = 0, lastMeta = 0, lastUpdate = 0, lastFind = 0, lastWx = 0;
  bool timeSet = false, mdns = false;
  uint32_t lastAgenda = 0;
  int fails = 0;
  String lastArt, lastKey, radioUri, radioTitle, radioArtist, radioArt;
  uint32_t lastRadio = 0;
  int sentVol = -1;

  for (;;) {
    bool wifi = WiFi.status() == WL_CONNECTED;
    if (!wifi) {
      xSemaphoreTake(lock, portMAX_DELAY);
      if (st.wifi) {
        st.wifi = false;
        st.seq++;
      }
      xSemaphoreGive(lock);
      delay(500);
      continue;
    }

    // 1. Volume (laatste stand wint).
    int v = wantVol;
    if (v >= 0 && v != sentVol) {
      wiimCmd("setPlayerCmd:vol:" + String(v));
      sentVol = v;
    }

    // 2. Overige opdrachten.
    const char *c;
    bool commanded = false;
    while (xQueueReceive(cmdQ, &c, 0) == pdTRUE) {
      wiimCmd(c);
      commanded = true;
    }

    // 3. Uitlezen: elke 2 s (scherm uit: 5 s), meteen na een opdracht.
    uint32_t now = millis();
    uint32_t every = screenLit ? 2000 : 5000;
    if (commanded || now - lastPoll >= every) {
      lastPoll = now;
      String r;
      JsonDocument doc;
      bool ok = wiimGet("getPlayerStatus", r) && !deserializeJson(doc, r);
      if (!ok) {
        fails++;
        if (fails >= 3) {
          xSemaphoreTake(lock, portMAX_DELAY);
          if (st.online || !st.wifi) {
            st.online = false;
            st.wifi = true;
            st.seq++;
          }
          xSemaphoreGive(lock);
        }
        if (fails >= 6 && (lastFind == 0 || now - lastFind > 5 * 60 * 1000)) {
          lastFind = now;
          if (findWiim()) fails = 0;
        }
      } else {
        fails = 0;
        String state = doc["status"] | "";
        String mode = doc["mode"] | "";
        int vol = String(doc["vol"] | "-1").toInt();
        String title = clean(unhex(doc["Title"] | ""));
        String artist = clean(unhex(doc["Artist"] | ""));
        String art;

        // Rijkere gegevens (hoes) alleen buiten radio; bij radio meldt de WiiM niets extra's.
        bool radio = isRadio(mode.c_str());
        String key = title + "|" + artist + "|" + mode;
        if (!radio && (key != lastKey || now - lastMeta > 15000)) {
          lastMeta = now;
          String m;
          JsonDocument md;
          if (wiimGet("getMetaInfo", m) && !deserializeJson(md, m)) {
            JsonObject o = md["metaData"];
            String t = clean(o["title"] | ""), a = clean(o["artist"] | "");
            if (t.length()) title = t;
            if (a.length()) artist = a;
            String u = o["albumArtURI"] | "";
            u.trim();
            if (u.startsWith("http")) art = u;
          }
          if (art.isEmpty() && key == lastKey) art = lastArt;
        } else if (!radio) {
          art = lastArt;
        }
        lastKey = key;

        // Radiostream zonder titel/hoes van de WiiM: vragen aan radio.gijsbitter.nl (ICY + iTunes-hoes).
        String uri = unhex(doc["uri"] | "");
        uri.trim();
        bool stream = uri.startsWith("http") && (radio || title.isEmpty() || title.startsWith("http"));
        if (stream && (state == "play" || state == "load")) {
          if (uri != radioUri || now - lastRadio > 15000) {
            radioUri = uri;
            lastRadio = now;
            radioNow(uri, radioTitle, radioArtist, radioArt);
          }
          if (radioTitle.length()) {
            title = radioTitle;
            artist = radioArtist;
            art = radioArt;
          }
        } else if (!stream) {
          radioUri = "";
          radioTitle = radioArtist = radioArt = "";
        }

        xSemaphoreTake(lock, portMAX_DELAY);
        bool volFresh = millis() - volTouchedAt > 2500;
        if (!st.online || !st.wifi || strcmp(st.state, state.c_str()) || strcmp(st.mode, mode.c_str()) ||
            strcmp(st.title, title.c_str()) || strcmp(st.artist, artist.c_str()) || strcmp(st.art, art.c_str()) ||
            (volFresh && st.vol != vol)) {
          st.wifi = st.online = st.everOnline = true;
          strlcpy(st.state, state.c_str(), sizeof(st.state));
          strlcpy(st.mode, mode.c_str(), sizeof(st.mode));
          strlcpy(st.title, title.c_str(), sizeof(st.title));
          strlcpy(st.artist, artist.c_str(), sizeof(st.artist));
          strlcpy(st.art, art.c_str(), sizeof(st.art));
          if (volFresh) st.vol = vol;
          st.seq++;
        }
        xSemaphoreGive(lock);
        if (volFresh) sentVol = vol;

        // Nieuwe hoes ophalen.
        if (art != lastArt) {
          lastArt = art;
          if (art.isEmpty()) {
            artNone = true;
          } else {
            int slot = artShown == 0 ? 1 : 0;
            if (loadArt(art, artBuf[slot])) {
              artNone = false;
              artReady = slot;
            } else {
              artNone = true;
            }
          }
        }
      }
    }

    // 4. Instellingen van de webpagina, agenda (elke 10 minuten).
    if (!mdns) mdns = MDNS.begin("bitterfm-knop");
    if (wiimDirty) {
      wiimDirty = false;
      xSemaphoreTake(lock, portMAX_DELAY);
      wiimIp = pendingWiim;
      xSemaphoreGive(lock);
      wiimHttp.end();
    }
    if (agendaDirty || now - lastAgenda > 10UL * 60 * 1000) {
      agendaDirty = false;
      lastAgenda = now;
      xSemaphoreTake(lock, portMAX_DELAY);
      String link = agendaLink;
      xSemaphoreGive(lock);
      fetchAgenda(link);
    }

    // 4b. Klok en weer (elke 15 minuten).
    if (!timeSet) {
      configTzTime("CET-1CEST,M3.5.0,M10.5.0/3", "pool.ntp.org", "time.google.com");
      timeSet = true;
    }
    if (lastWx == 0 || now - lastWx > 15UL * 60 * 1000 || (!wx.ok && now - lastWx > 60000)) {
      lastWx = now;
      fetchWeather();
    }

    // 5. Update zoeken: 1 minuut na opstarten, daarna elke 10 minuten (of meteen op verzoek).
    //    Installeren (scherm 15 s weg) alleen als er niets speelt, tenzij gevraagd.
    if (forceUpdate || (lastUpdate == 0 && now > 60000) || (lastUpdate && now - lastUpdate > 10UL * 60 * 1000)) {
      lastUpdate = now;
      xSemaphoreTake(lock, portMAX_DELAY);
      bool busy = st.online && (!strcmp(st.state, "play") || !strcmp(st.state, "load"));
      xSemaphoreGive(lock);
      checkUpdate(busy);
      forceUpdate = false;
    }
    delay(30);
  }
}

/* ------------------------------------------------------------------ instellingenpagina (http://bitterfm-knop.local) */

static String esc(const String &v) {
  String o;
  for (char c : v) {
    if (c == '&') o += "&amp;";
    else if (c == '<') o += "&lt;";
    else if (c == '>') o += "&gt;";
    else if (c == '"') o += "&quot;";
    else o += c;
  }
  return o;
}

static void webPage(const char *note) {
  xSemaphoreTake(lock, portMAX_DELAY);
  String ip = wiimIp, link = agendaLink;
  xSemaphoreGive(lock);
  String h = F("<!doctype html><meta charset=utf-8><meta name=viewport content='width=device-width,initial-scale=1'>"
               "<title>BitterFM-knop</title><style>body{font:17px system-ui;background:#111;color:#eee;margin:0;padding:24px 16px;max-width:520px}"
               "h1{font-size:24px}h1 b{color:#c8fa0a}label{display:block;margin:18px 0 6px}input{width:100%;font:16px system-ui;padding:10px;"
               "border-radius:8px;border:1px solid #555;background:#1b1b1b;color:#eee;box-sizing:border-box}small{color:#999}"
               "button{margin-top:20px;background:#c8fa0a;border:0;border-radius:99px;padding:12px 24px;font:600 17px system-ui}"
               ".ok{color:#c8fa0a}</style><h1>BitterFM-<b>knop</b></h1>");
  if (note) h += String("<p class=ok>") + note + "</p>";
  h += F("<form method=post action=/opslaan><label>Agenda-link</label><input name=agenda placeholder='plak de abonneer-link' value='");
  h += esc(link);
  h += F("'><small>In de agenda-app: Instellingen, Gezinsagenda in je eigen agenda, link kopi&euml;ren.</small>"
         "<label>WiiM-adres</label><input name=wiim value='");
  h += esc(ip);
  h += F("'><small>Hoeft meestal niet: de knop zoekt de WiiM zelf.</small><br><button>Opslaan</button></form>");
  h += F("<form method=post action=/bijwerken><button>Nu bijwerken</button></form>"
         "<p><small>Nieuwe versies komen vanzelf binnen zodra er niets speelt. Met deze knop meteen.</small></p>");
  h += "<p><small>Versie " + String(FW_VERSION) + " &middot; " + esc(updStatus) + "</small></p>";
  web.send(200, "text/html; charset=utf-8", h);
}

static void webSave() {
  String link = web.arg("agenda"), ip = web.arg("wiim");
  link.trim();
  ip.trim();
  Preferences p;
  p.begin("knop", false);
  p.putString("agenda", link);
  if (ip.length()) p.putString("wiim", ip);
  p.end();
  xSemaphoreTake(lock, portMAX_DELAY);
  agendaLink = link;
  if (ip.length()) {
    pendingWiim = ip;
    wiimDirty = true;
  }
  xSemaphoreGive(lock);
  agendaDirty = true;
  webPage("Opgeslagen.");
}

/* ------------------------------------------------------------------ scherm (LVGL, core 1) */

static lv_obj_t *artImg, *shade, *titleL, *artistL, *iconL, *msgL, *volArc, *volBox, *volL;
static lv_obj_t *clockBox, *timeL, *dateL, *nowL, *dayL, *noteL, *hourL[4];
static bool clockMode = false;  // klok of agenda in beeld (geen nummer)
static int curView = 0;         // 0 = wat er speelt, 1 = klok/weer, 2 = agenda
static int manualView = -1;     // gekozen met omhoog/omlaag vegen; -1 = automatisch
static bool idleNow = true;     // er speelt niets (dan is er geen nummer om te tonen)
static lv_obj_t *agendaBox, *agHead, *agMsg, *agTime[7], *agTitle[7], *agDot[7][4];
static Agenda agView;
static uint32_t agSeen = 0;
static uint32_t lastPlayingAt = 0, wxSeen = 0;
static Weather wxView;
static uint32_t lastInput = 0, volShownAt = 0, iconShownAt = 0, gestureAt = 0;
static bool screenOn = true, offByUser = false;
static uint32_t offAt = 0;
static uint32_t seenSeq = 0;
static Status view;
static int localVol = -1;

static void touchRead(lv_indev_t *, lv_indev_data_t *d) {
  uint16_t x, y;
  if (boardTouch(x, y)) {
    d->point.x = x;
    d->point.y = y;
    d->state = LV_INDEV_STATE_PRESSED;
  } else {
    d->state = LV_INDEV_STATE_RELEASED;
  }
}

static void flush(lv_display_t *d, const lv_area_t *a, uint8_t *p) {
  gfx->draw16bitRGBBitmap(a->x1, a->y1, (uint16_t *)p, a->x2 - a->x1 + 1, a->y2 - a->y1 + 1);
  lv_display_flush_ready(d);
}

static void queueCmd(const char *cmd) { xQueueSend(cmdQ, &cmd, 0); }

static void setHidden(lv_obj_t *o, bool h) {
  if (h) lv_obj_add_flag(o, LV_OBJ_FLAG_HIDDEN);
  else lv_obj_remove_flag(o, LV_OBJ_FLAG_HIDDEN);
}

static void showIcon(const char *sym) {
  lv_label_set_text(iconL, sym);
  lv_obj_remove_flag(iconL, LV_OBJ_FLAG_HIDDEN);
  iconShownAt = millis();
}

/** Eerste aanraking bij een donker scherm maakt het alleen wakker. */
static bool wake() {
  lastInput = millis();
  offByUser = false;
  if (screenOn) {
    boardBacklight(BRIGHT);
    return false;
  }
  screenOn = true;
  boardBacklight(BRIGHT);
  return true;
}

static void togglePlay() {
  bool playing = !strcmp(view.state, "play") || !strcmp(view.state, "load");
  queueCmd(playing ? "setPlayerCmd:pause" : "setPlayerCmd:resume");
  showIcon(playing ? LV_SYMBOL_PAUSE : LV_SYMBOL_PLAY);
  strlcpy(view.state, playing ? "pause" : "play", sizeof(view.state));
}

static void onGesture(lv_event_t *) {
  if (wake()) return;
  lv_dir_t dir = lv_indev_get_gesture_dir(lv_indev_active());
  gestureAt = millis();
  if (dir == LV_DIR_LEFT) {
    queueCmd("setPlayerCmd:next");
    showIcon(LV_SYMBOL_NEXT);
  } else if (dir == LV_DIR_RIGHT) {
    queueCmd("setPlayerCmd:prev");
    showIcon(LV_SYMBOL_PREV);
  } else if (dir == LV_DIR_TOP || dir == LV_DIR_BOTTOM) {
    // Rondje: wat er speelt -> klok/weer -> agenda (omhoog), andersom (omlaag).
    int step = dir == LV_DIR_TOP ? 1 : 2;
    int v = (curView + step) % 3;
    if (v == 0 && idleNow) v = (v + step) % 3;
    manualView = v;
  }
}

static void onClick(lv_event_t *) {
  if (millis() - gestureAt < 400) return;
  if (wake()) return;
  togglePlay();
}

static lv_obj_t *label(lv_obj_t *parent, const lv_font_t *font, uint32_t color, int y, int w) {
  lv_obj_t *l = lv_label_create(parent);
  lv_obj_set_width(l, w);
  lv_obj_set_style_text_font(l, font, 0);
  lv_obj_set_style_text_color(l, lv_color_hex(color), 0);
  lv_obj_set_style_text_align(l, LV_TEXT_ALIGN_CENTER, 0);
  lv_label_set_long_mode(l, LV_LABEL_LONG_SCROLL_CIRCULAR);
  lv_obj_align(l, LV_ALIGN_BOTTOM_MID, 0, y);
  lv_label_set_text(l, "");
  return l;
}

static void buildUi() {
  lv_obj_t *scr = lv_screen_active();
  lv_obj_set_style_bg_color(scr, lv_color_hex(0x101010), 0);
  lv_obj_remove_flag(scr, LV_OBJ_FLAG_SCROLLABLE);
  lv_obj_add_event_cb(scr, onGesture, LV_EVENT_GESTURE, nullptr);
  lv_obj_add_event_cb(scr, onClick, LV_EVENT_CLICKED, nullptr);

  artImg = lv_image_create(scr);
  lv_obj_center(artImg);
  lv_obj_add_flag(artImg, LV_OBJ_FLAG_HIDDEN);

  // Donkere overgang onderin, zodat de tekst leesbaar is op elke hoes.
  shade = lv_obj_create(scr);
  lv_obj_remove_style_all(shade);
  lv_obj_set_size(shade, 480, 220);
  lv_obj_align(shade, LV_ALIGN_BOTTOM_MID, 0, 0);
  lv_obj_set_style_bg_opa(shade, LV_OPA_COVER, 0);
  lv_obj_set_style_bg_color(shade, lv_color_hex(0x000000), 0);
  lv_obj_set_style_bg_grad_color(shade, lv_color_hex(0x000000), 0);
  lv_obj_set_style_bg_grad_dir(shade, LV_GRAD_DIR_VER, 0);
  lv_obj_set_style_bg_main_opa(shade, LV_OPA_TRANSP, 0);
  lv_obj_set_style_bg_grad_opa(shade, LV_OPA_80, 0);
  lv_obj_remove_flag(shade, LV_OBJ_FLAG_CLICKABLE);

  titleL = label(scr, &bfm_30, 0xffffff, -92, 340);
  artistL = label(scr, &bfm_22, LIME, -58, 300);

  msgL = lv_label_create(scr);
  lv_obj_set_width(msgL, 340);
  lv_obj_set_style_text_font(msgL, &bfm_22, 0);
  lv_obj_set_style_text_color(msgL, lv_color_hex(0xdddddd), 0);
  lv_obj_set_style_text_align(msgL, LV_TEXT_ALIGN_CENTER, 0);
  lv_label_set_long_mode(msgL, LV_LABEL_LONG_WRAP);
  lv_obj_align(msgL, LV_ALIGN_CENTER, 0, -40);
  lv_label_set_text(msgL, "BitterFM");

  // Klok met weer (als er niets speelt).
  clockBox = lv_obj_create(scr);
  lv_obj_remove_style_all(clockBox);
  lv_obj_set_size(clockBox, 480, 480);
  lv_obj_center(clockBox);
  lv_obj_remove_flag(clockBox, LV_OBJ_FLAG_CLICKABLE);
  auto cl = [](const lv_font_t *f, uint32_t c, int y) {
    lv_obj_t *l = lv_label_create(clockBox);
    lv_obj_set_style_text_font(l, f, 0);
    lv_obj_set_style_text_color(l, lv_color_hex(c), 0);
    lv_obj_set_style_text_align(l, LV_TEXT_ALIGN_CENTER, 0);
    lv_obj_align(l, LV_ALIGN_CENTER, 0, y);
    lv_label_set_text(l, "");
    return l;
  };
  dateL = cl(&bfm_22, 0xa3a796, -138);
  timeL = cl(&bfm_100, 0xffffff, -68);
  nowL = cl(&bfm_30, 0xffffff, 14);
  dayL = cl(&bfm_22, LIME, 54);
  for (int i = 0; i < 4; i++) {
    hourL[i] = cl(&bfm_22, 0xdddddd, 0);
    lv_obj_align(hourL[i], LV_ALIGN_CENTER, (i - 1.5) * 82, 118);
  }
  noteL = cl(&bfm_22, 0x8a8e7e, 182);
  lv_obj_add_flag(clockBox, LV_OBJ_FLAG_HIDDEN);

  // Agenda: vandaag (en morgen als er plek is).
  agendaBox = lv_obj_create(scr);
  lv_obj_remove_style_all(agendaBox);
  lv_obj_set_size(agendaBox, 480, 480);
  lv_obj_center(agendaBox);
  lv_obj_remove_flag(agendaBox, LV_OBJ_FLAG_CLICKABLE);
  auto al = [](const lv_font_t *f, uint32_t c, int w, lv_text_align_t a, int x, int y) {
    lv_obj_t *l = lv_label_create(agendaBox);
    lv_obj_set_width(l, w);
    lv_obj_set_style_text_font(l, f, 0);
    lv_obj_set_style_text_color(l, lv_color_hex(c), 0);
    lv_obj_set_style_text_align(l, a, 0);
    lv_label_set_long_mode(l, LV_LABEL_LONG_DOT);
    lv_obj_align(l, LV_ALIGN_CENTER, x, y);
    lv_label_set_text(l, "");
    return l;
  };
  agHead = al(&bfm_30, LIME, 300, LV_TEXT_ALIGN_CENTER, 0, -166);
  agMsg = al(&bfm_22, 0xdddddd, 320, LV_TEXT_ALIGN_CENTER, 0, 0);
  lv_label_set_long_mode(agMsg, LV_LABEL_LONG_WRAP);
  for (int i = 0; i < 7; i++) {
    int y = -112 + i * 38;
    agTime[i] = al(&bfm_22, 0xa3a796, 64, LV_TEXT_ALIGN_RIGHT, -122, y);
    agTitle[i] = al(&bfm_22, 0xffffff, 220, LV_TEXT_ALIGN_LEFT, 54, y);
    for (int k = 0; k < 4; k++) {
      lv_obj_t *d = lv_obj_create(agendaBox);
      lv_obj_remove_style_all(d);
      lv_obj_set_size(d, 8, 8);
      lv_obj_set_style_radius(d, LV_RADIUS_CIRCLE, 0);
      lv_obj_set_style_bg_opa(d, LV_OPA_COVER, 0);
      lv_obj_align(d, LV_ALIGN_CENTER, -76 + (k % 2) * 11, y - 5 + (k / 2) * 11);
      lv_obj_add_flag(d, LV_OBJ_FLAG_HIDDEN);
      agDot[i][k] = d;
    }
  }
  lv_obj_add_flag(agendaBox, LV_OBJ_FLAG_HIDDEN);

  iconL = lv_label_create(scr);
  lv_obj_set_style_text_font(iconL, &lv_font_montserrat_48, 0);
  lv_obj_set_style_text_color(iconL, lv_color_hex(0xffffff), 0);
  lv_obj_set_style_bg_color(iconL, lv_color_hex(0x000000), 0);
  lv_obj_set_style_bg_opa(iconL, LV_OPA_60, 0);
  lv_obj_set_style_pad_all(iconL, 28, 0);
  lv_obj_set_style_radius(iconL, LV_RADIUS_CIRCLE, 0);
  lv_obj_center(iconL);
  lv_obj_add_flag(iconL, LV_OBJ_FLAG_HIDDEN);

  volArc = lv_arc_create(scr);
  lv_obj_set_size(volArc, 470, 470);
  lv_obj_center(volArc);
  lv_arc_set_rotation(volArc, 135);
  lv_arc_set_bg_angles(volArc, 0, 270);
  lv_arc_set_range(volArc, 0, 100);
  lv_obj_remove_style(volArc, nullptr, LV_PART_KNOB);
  lv_obj_remove_flag(volArc, LV_OBJ_FLAG_CLICKABLE);
  lv_obj_set_style_arc_width(volArc, 14, LV_PART_MAIN);
  lv_obj_set_style_arc_width(volArc, 14, LV_PART_INDICATOR);
  lv_obj_set_style_arc_color(volArc, lv_color_hex(0x333333), LV_PART_MAIN);
  lv_obj_set_style_arc_color(volArc, lv_color_hex(LIME), LV_PART_INDICATOR);
  lv_obj_add_flag(volArc, LV_OBJ_FLAG_HIDDEN);

  volBox = lv_obj_create(scr);
  lv_obj_remove_style_all(volBox);
  lv_obj_set_size(volBox, 170, 170);
  lv_obj_center(volBox);
  lv_obj_set_style_radius(volBox, LV_RADIUS_CIRCLE, 0);
  lv_obj_set_style_bg_color(volBox, lv_color_hex(0x000000), 0);
  lv_obj_set_style_bg_opa(volBox, LV_OPA_70, 0);
  lv_obj_remove_flag(volBox, LV_OBJ_FLAG_CLICKABLE);
  volL = lv_label_create(volBox);
  lv_obj_set_style_text_font(volL, &lv_font_montserrat_48, 0);
  lv_obj_set_style_text_color(volL, lv_color_hex(0xffffff), 0);
  lv_obj_center(volL);
  lv_obj_add_flag(volBox, LV_OBJ_FLAG_HIDDEN);
}

static void showVolume(int v) {
  lv_arc_set_value(volArc, v);
  lv_label_set_text_fmt(volL, "%d", v);
  lv_obj_remove_flag(volArc, LV_OBJ_FLAG_HIDDEN);
  lv_obj_remove_flag(volBox, LV_OBJ_FLAG_HIDDEN);
  volShownAt = millis();
}

static const char *weatherText(int c) {
  if (c == 0) return "Helder";
  if (c == 1) return "Vrij helder";
  if (c == 2) return "Half bewolkt";
  if (c == 3) return "Bewolkt";
  if (c == 45 || c == 48) return "Mist";
  if (c >= 51 && c <= 55) return "Motregen";
  if (c == 56 || c == 57 || c == 66 || c == 67) return "IJzel";
  if (c == 61) return "Lichte regen";
  if (c == 63) return "Regen";
  if (c == 65) return "Zware regen";
  if (c >= 71 && c <= 77) return "Sneeuw";
  if (c == 80 || c == 81) return "Buien";
  if (c == 82) return "Zware buien";
  if (c == 85 || c == 86) return "Sneeuwbuien";
  if (c >= 95) return "Onweer";
  return "";
}

static void updateClock() {
  static const char *DAYS[] = {"zondag", "maandag", "dinsdag", "woensdag", "donderdag", "vrijdag", "zaterdag"};
  static const char *MONTHS[] = {"januari", "februari", "maart", "april", "mei", "juni", "juli",
                                 "augustus", "september", "oktober", "november", "december"};
  time_t t = time(nullptr);
  struct tm tm;
  localtime_r(&t, &tm);
  bool known = tm.tm_year > 120;
  lv_label_set_text_fmt(timeL, known ? "%02d:%02d" : "--:--", tm.tm_hour, tm.tm_min);
  if (known) lv_label_set_text_fmt(dateL, "%s %d %s", DAYS[tm.tm_wday], tm.tm_mday, MONTHS[tm.tm_mon]);
  if (wxView.ok) {
    const char *txt = weatherText(wxView.code);
    lv_label_set_text_fmt(nowL, "%d°%s%s", (int)lroundf(wxView.now), *txt ? "  " : "", txt);
    lv_label_set_text_fmt(dayL, "Vandaag %d° tot %d° · %d%% regen", (int)lroundf(wxView.lo), (int)lroundf(wxView.hi), wxView.rain);
    for (int i = 0; i < 4; i++)
      lv_label_set_text_fmt(hourL[i], "%02d:00\n%d°", wxView.hour[i], (int)lroundf(wxView.temp[i]));
  }
}

static String hhmm(int offsetMin) {
  time_t t = time(nullptr) + offsetMin * 60;
  struct tm tm;
  localtime_r(&t, &tm);
  char b[6];
  snprintf(b, sizeof(b), "%02d:%02d", tm.tm_hour, tm.tm_min);
  return b;
}

/** Afspraak van vandaag die al voorbij is? */
static bool agPast(const AgItem &it) {
  if (it.tomorrow || !it.t[0]) return false;
  if (it.e[0]) return strcmp(it.e, hhmm(0).c_str()) <= 0;
  return strcmp(it.t, hhmm(-60).c_str()) < 0;
}

static void updateAgenda() {
  for (int i = 0; i < 7; i++) {
    lv_label_set_text(agTime[i], "");
    lv_label_set_text(agTitle[i], "");
    for (int k = 0; k < 4; k++) lv_obj_add_flag(agDot[i][k], LV_OBJ_FLAG_HIDDEN);
  }
  lv_label_set_text(agHead, "Agenda");
  if (agView.state != 1) {
    String m = agView.state == 0
                 ? "Agenda koppelen: open op je telefoon\nhttp://bitterfm-knop.local\nof http://" + WiFi.localIP().toString()
                 : String("Agenda niet bereikbaar");
    lv_label_set_text(agMsg, m.c_str());
    return;
  }
  lv_label_set_text(agMsg, "");
  int row = 0;
  bool anyToday = false, headMorgen = false;
  for (int i = 0; i < agView.n && row < 7; i++) {
    const AgItem &it = agView.it[i];
    if (agPast(it)) continue;
    if (!it.tomorrow) anyToday = true;
    if (it.tomorrow && !headMorgen) {
      headMorgen = true;
      if (!anyToday && row < 7) {
        lv_obj_set_style_text_color(agTitle[row], lv_color_hex(0xa3a796), 0);
        lv_label_set_text(agTitle[row++], "Niets meer vandaag");
      }
      if (row >= 6) break;
      lv_obj_set_style_text_color(agTitle[row], lv_color_hex(LIME), 0);
      lv_label_set_text(agTitle[row++], "Morgen");
    }
    lv_obj_set_style_text_color(agTitle[row], lv_color_hex(0xffffff), 0);
    lv_label_set_text(agTime[row], it.t);
    lv_label_set_text(agTitle[row], it.title);
    for (int k = 0; k < it.nc; k++) {
      lv_obj_set_style_bg_color(agDot[row][k], lv_color_hex(it.col[k]), 0);
      lv_obj_remove_flag(agDot[row][k], LV_OBJ_FLAG_HIDDEN);
    }
    row++;
  }
  if (row == 0) lv_label_set_text(agMsg, "Niets gepland vandaag en morgen");
}

/** Eerstvolgende afspraak van vandaag met een tijd, voor onder de klok. */
static String nextAppt() {
  for (int i = 0; i < agView.n; i++) {
    const AgItem &it = agView.it[i];
    if (it.tomorrow) break;
    if (it.t[0] && strcmp(it.t, hhmm(0).c_str()) >= 0) return String(it.t) + "  " + it.title;
  }
  return "";
}

static void render() {
  const char *msg = nullptr;
  if (updating) msg = "Bijwerken...";
  else if (!view.wifi) msg = WiFi.SSID().length() ? "Verbinden met wifi..." : "Stel wifi in via\nradio.gijsbitter.nl/knop";
  else if (!view.online && !clockMode) msg = view.everOnline ? "WiiM niet bereikbaar" : "WiiM zoeken...";
  if (clockMode && !updating && view.wifi) msg = nullptr;

  bool radio = isRadio(view.mode);
  String title = view.title, artist = view.artist;
  if (!msg && title.isEmpty()) title = radio ? "Radio" : "BitterFM";

  lv_label_set_text(msgL, msg ? msg : "");
  setHidden(msgL, !msg);
  bool hideSong = msg || (clockMode && view.wifi);
  lv_label_set_text(titleL, hideSong ? "" : title.c_str());
  lv_label_set_text(artistL, hideSong ? "" : artist.c_str());
  setHidden(shade, hideSong);
  setHidden(clockBox, !(curView == 1 && view.wifi && !updating));
  setHidden(agendaBox, !(curView == 2 && view.wifi && !updating));
  if (curView == 2) updateAgenda();
  bool playingNow = !strcmp(view.state, "play") || !strcmp(view.state, "load");
  String note = !view.online ? String(view.everOnline ? "WiiM niet bereikbaar" : "WiiM zoeken...")
                             : playingNow ? String(view.title) : nextAppt();
  lv_label_set_text(noteL, note.c_str());
  lv_obj_set_width(noteL, 280);
  lv_label_set_long_mode(noteL, LV_LABEL_LONG_SCROLL_CIRCULAR);
  if (curView == 1) updateClock();
  bool paused = !strcmp(view.state, "pause");
  lv_obj_set_style_opa(artImg, paused ? LV_OPA_50 : LV_OPA_COVER, 0);
  setHidden(artImg, hideSong || artShown < 0 || artNone);
}

void setup() {
  Serial.begin(115200);
  lock = xSemaphoreCreateMutex();
  cmdQ = xQueueCreate(8, sizeof(const char *));

  artBuf[0] = (uint16_t *)heap_caps_malloc(480 * 480 * 2, MALLOC_CAP_SPIRAM);
  artBuf[1] = (uint16_t *)heap_caps_malloc(480 * 480 * 2, MALLOC_CAP_SPIRAM);
  dlBuf = (uint8_t *)heap_caps_malloc(DL_MAX, MALLOC_CAP_SPIRAM);
  decBuf = (uint16_t *)heap_caps_malloc(DEC_MAX * 2, MALLOC_CAP_SPIRAM);
  for (int i = 0; i < 2; i++) {
    memset(&artDsc[i], 0, sizeof(lv_image_dsc_t));
    artDsc[i].header.magic = LV_IMAGE_HEADER_MAGIC;
    artDsc[i].header.cf = LV_COLOR_FORMAT_RGB565;
    artDsc[i].header.w = 480;
    artDsc[i].header.h = 480;
    artDsc[i].header.stride = 480 * 2;
    artDsc[i].data_size = 480 * 480 * 2;
    artDsc[i].data = (const uint8_t *)artBuf[i];
  }

  boardBegin();

  pinMode(ENC_A, INPUT);
  pinMode(ENC_B, INPUT);
  encLast = encRead();
  attachInterrupt(ENC_A, encIsr, CHANGE);
  attachInterrupt(ENC_B, encIsr, CHANGE);

  lv_init();
  lv_tick_set_cb([]() -> uint32_t { return millis(); });
  const size_t bytes = 480 * 40 * 2;
  lv_display_t *disp = lv_display_create(480, 480);
  lv_display_set_color_format(disp, LV_COLOR_FORMAT_RGB565);
  lv_display_set_buffers(disp, heap_caps_malloc(bytes, MALLOC_CAP_SPIRAM), heap_caps_malloc(bytes, MALLOC_CAP_SPIRAM),
                         bytes, LV_DISPLAY_RENDER_MODE_PARTIAL);
  lv_display_set_flush_cb(disp, flush);
  lv_indev_t *ind = lv_indev_create();
  lv_indev_set_type(ind, LV_INDEV_TYPE_POINTER);
  lv_indev_set_read_cb(ind, touchRead);

  buildUi();
  render();
  lv_timer_handler();
  boardBacklight(BRIGHT);
  lastInput = millis();

  Preferences p;
  p.begin("knop", true);
  wiimIp = p.getString("wiim", DEFAULT_WIIM);
  p.end();
  p.begin("wifi", true);
  String ssid = p.getString("ssid", ""), pass = p.getString("pass", "");
  p.end();
  WiFi.mode(WIFI_STA);
  WiFi.setHostname("bitterfm-knop");
  WiFi.setSleep(false);
  WiFi.setAutoReconnect(true);
  if (ssid.length()) WiFi.begin(ssid.c_str(), pass.c_str());

  p.begin("knop", true);
  agendaLink = p.getString("agenda", "");
  p.end();
  web.on("/", HTTP_GET, []() { webPage(nullptr); });
  web.on("/opslaan", HTTP_POST, webSave);
  web.on("/bijwerken", HTTP_POST, []() {
    forceUpdate = true;
    webPage("Zoeken naar een nieuwe versie... Is die er, dan start de knop zo opnieuw.");
  });
  web.begin();

  xTaskCreatePinnedToCore(netTask, "net", 16384, nullptr, 1, nullptr, 0);
}

void loop() {
  improv::poll();
  web.handleClient();
  uint32_t now = millis();

  // Draaiknop -> volume.
  noInterrupts();
  int32_t clicks = encClicks;
  encClicks = 0;
  interrupts();
  if (clicks) {
    if (!wake() && view.online) {
      if (localVol < 0) localVol = view.vol < 0 ? 20 : view.vol;
      localVol = constrain(localVol + clicks * VOL_STEP, 0, 100);
      volTouchedAt = now;
      wantVol = localVol;
      showVolume(localVol);
    }
  }

  // Knop indrukken: kort = pauze/spelen, lang = uit.
  static uint32_t lastBtnPoll = 0, downAt = 0;
  static bool down = false, longDone = false;
  if (now - lastBtnPoll >= 15) {
    lastBtnPoll = now;
    bool b = boardButton();
    if (b && !down) {
      down = true;
      downAt = now;
      longDone = false;
    } else if (b && down && !longDone && now - downAt > 900) {
      longDone = true;
      lastInput = now;
      queueCmd("setPlayerCmd:pause");
      strlcpy(view.state, "pause", sizeof(view.state));
      offByUser = true;
      offAt = now;
      screenOn = false;
      boardBacklight(0);
    } else if (!b && down) {
      down = false;
      if (!longDone && now - downAt > 30 && !wake()) togglePlay();
    }
  }

  // Nieuwe toestand van de netwerktaak.
  if (st.seq != seenSeq && xSemaphoreTake(lock, 0) == pdTRUE) {
    seenSeq = st.seq;
    bool wasPlaying = !strcmp(view.state, "play");
    view = st;
    xSemaphoreGive(lock);
    if (!wasPlaying && !strcmp(view.state, "play") && now - offAt > 4000) offByUser = false;  // elders weer aangezet
    if (now - volTouchedAt > 2500) localVol = view.vol;
    render();
  }
  if (artReady >= 0) {
    int i = artReady;
    artReady = -1;
    lv_image_cache_drop(&artDsc[i]);
    lv_image_set_src(artImg, &artDsc[i]);
    artShown = i;
    render();
  }
  static bool noneSeen = false;
  if (artNone != noneSeen) {
    noneSeen = artNone;
    render();
  }
  static bool updSeen = false;
  if (updating != updSeen) {
    updSeen = updating;
    render();
  }

  if (volShownAt && now - volShownAt > 1500) {
    volShownAt = 0;
    lv_obj_add_flag(volArc, LV_OBJ_FLAG_HIDDEN);
    lv_obj_add_flag(volBox, LV_OBJ_FLAG_HIDDEN);
  }
  if (iconShownAt && now - iconShownAt > 1200) {
    iconShownAt = 0;
    lv_obj_add_flag(iconL, LV_OBJ_FLAG_HIDDEN);
  }

  // Klok als er niets speelt (gestopt, geen bron, WiiM weg, of al 5 minuten op pauze).
  bool playing = view.online && (!strcmp(view.state, "play") || !strcmp(view.state, "load"));
  if (playing) lastPlayingAt = now;
  bool idle = !view.online || !strcmp(view.state, "stop") || view.mode[0] == 0 || !strcmp(view.mode, "0");
  idleNow = idle;
  int wantView = !playing && (idle || now - lastPlayingAt > IDLE_DIM_MS) ? 1 : 0;
  if (idle && manualView == 0) manualView = -1;  // niets meer om te tonen
  if (manualView >= 0) wantView = manualView;
  if (wantView != curView) {
    curView = wantView;
    clockMode = curView != 0;
    render();
  }
  if (ag.seq != agSeen && xSemaphoreTake(lock, 0) == pdTRUE) {
    agView = ag;
    agSeen = ag.seq;
    xSemaphoreGive(lock);
    render();
  }
  static uint32_t lastAgTick = 0;
  if (curView == 2 && now - lastAgTick > 60000) {  // voorbije afspraken weghalen
    lastAgTick = now;
    updateAgenda();
  }
  if (wx.seq != wxSeen && xSemaphoreTake(lock, 0) == pdTRUE) {
    wxView = wx;
    wxSeen = wx.seq;
    xSemaphoreGive(lock);
    if (curView == 1) updateClock();
  }
  static uint32_t lastTick = 0;
  if (curView == 1 && now - lastTick > 1000) {
    lastTick = now;
    updateClock();
  }

  // Helderheid: vol bij muziek of aanraken; gedimde klok als het stil is; 's nachts (23-7 u) uit.
  time_t tt = time(nullptr);
  struct tm tm;
  localtime_r(&tt, &tm);
  bool night = tm.tm_year > 120 && (tm.tm_hour >= 23 || tm.tm_hour < 7);
  static uint8_t level = BRIGHT;
  uint8_t want;
  if (offByUser && !playing) want = 0;
  else if (playing || now - lastInput < 60000) want = BRIGHT;
  else if (night) want = 0;
  else if (now - lastInput > IDLE_DIM_MS) want = DIM;
  else want = BRIGHT;
  if (offByUser && playing && now - offAt > 4000) offByUser = false;  // elders weer aangezet
  if (want != level) {
    level = want;
    boardBacklight(want);
  }
  screenOn = want > 0;

  screenLit = screenOn;
  lv_timer_handler();
  delay(5);
}
