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

// Huisstijl (BitterFM-logo): Anton voor titels/cijfers, Barlow Condensed voor de rest, FontAwesome-iconen.
LV_FONT_DECLARE(ant_140);  // alleen cijfers en ':' (klok, volume)
LV_FONT_DECLARE(ant_64);  // titel op Muziek: leesbaar op 2 meter
LV_FONT_DECLARE(ant_48);
LV_FONT_DECLARE(bc_40);
LV_FONT_DECLARE(ant_28);
LV_FONT_DECLARE(bc_30);
LV_FONT_DECLARE(bc_22);
LV_FONT_DECLARE(fa_40);
LV_FONT_DECLARE(fa_24);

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
// Schermen (hier bovenaan: Arduino zet functiekoppen vóór de eerste functie).
enum View { V_HOME, V_MUSIC, V_PICK, V_WEATHER, V_AGENDA };
// Schermdraaiing (zie setRotation).
static uint16_t *srcBuf = nullptr;
static int rotDeg = 305;
static int32_t rotC = 65536, rotS = 0;  // cos en sin x 65536
static volatile bool rotDirty = false;
static int pendingRot = 305;
static int frontFb = 0;
static lv_area_t dirty[32];
static int dirtyN = 0;
static bool dirtyAll = false;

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
  char uri[200] = "";
  char station[48] = "";  // zendernaam uit de stream (icy-name)
  int pos = 0, dur = 0;  // seconden (Spotify)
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
  int dcode[5];          // komende dagen (morgen = 0)
  float dlo[5], dhi[5];
  int dwday[5];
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

// Kiezen: zenders en Spotify-favorieten, gestuurd vanuit de BitterFM-app (Instellingen > Muurknop).
struct PickItem {
  char kind = 'r';  // r = radio (url), s = Spotify (uri), m = BitterFM-mix (Spotify-playlist)
  char name[48] = "";
  char ref[200] = "";
};
static PickItem picks[40];
static int pickN = 0;
static PickItem pendingPicks[40];
static int pendingN = 0;
static volatile bool picksDirty = true;   // lijst opnieuw tonen
static String spRefresh, spClient;        // eigen Spotify-koppeling van de knop
static PickItem playReq;                  // gekozen item (kopie), af te spelen door de netwerktaak
static volatile bool playWanted = false;
static String newSpR, newSpC;             // nieuwe Spotify-koppeling van de app
static volatile bool spDirty = false;
static String playMsg;                    // foutmelding na afspelen (voor het scherm)
static volatile uint32_t playMsgSeq = 0;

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
  WiFiClient plain;  // sommige bronnen geven een http-adres voor de hoes
  HTTPClient h;
  h.useHTTP10(true);  // geen chunked antwoord
  h.setFollowRedirects(HTTPC_STRICT_FOLLOW_REDIRECTS);
  h.setTimeout(6000);
  if (!(url.startsWith("http:") ? h.begin(plain, url) : h.begin(tls, url))) return false;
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
// Vorige keer vastgelopen (crash/waakhond)? Dan eerst 90 s niet tekenen en meteen naar een update zoeken:
// een kapotte versie kan zich zo altijd zelf herstellen, zonder USB.
static const bool safeBoot = esp_reset_reason() == ESP_RST_PANIC || esp_reset_reason() == ESP_RST_INT_WDT ||
                             esp_reset_reason() == ESP_RST_TASK_WDT || esp_reset_reason() == ESP_RST_WDT;
static String updStatus = "nog niet gecontroleerd";  // voor de instellingenpagina  // knop 'Nu bijwerken' op de instellingenpagina

/** Kijkt of er een nieuwere versie is; installeert als er niets speelt (of als het gevraagd is). */
static bool checkUpdate(bool busy) {
  int code;
  String body;
  {
    WiFiClientSecure tls;
    tls.setInsecure();
    HTTPClient h;
    h.setTimeout(5000);
    if (!h.begin(tls, String(UPDATE_BASE) + "versie.txt")) return false;
    code = h.GET();
    body = code == 200 ? h.getString() : "";
    h.end();
  }  // verbinding hier helemaal opgeruimd: de download heeft het geheugen nodig
  long v = body.toInt();
  if (code != 200) {
    updStatus = "versie-check mislukt (" + String(code) + ")";
    return false;
  }
  if (v <= FW_VERSION) {
    updStatus = "dit is de nieuwste versie (online: " + String(v) + ")";
    return true;
  }
  updStatus = "versie " + String(v) + " staat klaar" + (busy && !forceUpdate ? ": installeert zodra er niets speelt" : "");
  if (busy && !forceUpdate) return true;  // muziek speelt: later opnieuw proberen
  forceUpdate = false;
  updating = true;
  // Vaste verbinding met de WiiM sluiten: elke https-verbinding kost ~40 kB intern geheugen (fw 14: 'connection refused').
  wiimHttp.end();
  wiimTls.stop();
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
    return false;
  }
  return true;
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
               "&daily=temperature_2m_max,temperature_2m_min,precipitation_probability_max,weather_code"
               "&timezone=Europe%2FAmsterdam&forecast_days=6";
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
  JsonArray dc = doc["daily"]["weather_code"], dmx = doc["daily"]["temperature_2m_max"], dmn = doc["daily"]["temperature_2m_min"];
  JsonArray dt = doc["daily"]["time"];
  for (int i = 0; i < 5; i++) {
    w.dcode[i] = dc[i + 1] | 0;
    w.dhi[i] = dmx[i + 1] | 0.0f;
    w.dlo[i] = dmn[i + 1] | 0.0f;
    String d = dt[i + 1] | "2026-01-01";
    struct tm tm = {};
    tm.tm_year = d.substring(0, 4).toInt() - 1900;
    tm.tm_mon = d.substring(5, 7).toInt() - 1;
    tm.tm_mday = d.substring(8, 10).toInt();
    tm.tm_hour = 12;
    mktime(&tm);
    w.dwday[i] = tm.tm_wday;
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

static String agendaDiag = "nog niet opgehaald";  // voor de instellingenpagina
static uint32_t agendaOkAt = 0;

/** Geeft false als het ophalen mislukte (dan blijft de vorige lijst staan en probeert de netwerktaak het zo weer). */
static bool fetchAgenda(const String &link) {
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
    int code = -100;
    if (h.begin(tls, api)) {
      code = h.GET();
      if (code == 200) {
        JsonDocument doc;
        DeserializationError e = deserializeJson(doc, h.getStream());
        if (e) code = -200;
        if (!e) {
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
    String d = code == 200 ? "goed (" + String(a.n) + " afspraken)" : code == 403 ? "link ongeldig (403): plak de agenda-link opnieuw"
             : code == -200 ? "antwoord onleesbaar" : "mislukt (" + String(code) + ")";
    xSemaphoreTake(lock, portMAX_DELAY);
    agendaDiag = d;
    xSemaphoreGive(lock);
    // Even geen verbinding (wifi, geheugen, server): de vorige lijst laten staan i.p.v. 'niet bereikbaar'.
    // Pas na 2 uur zonder één goede keer, of bij een ongeldige link, de melding tonen.
    if (a.state != 1 && code != 403 && agendaOkAt && millis() - agendaOkAt < 2UL * 3600 * 1000) return false;
  }
  if (a.state == 1) agendaOkAt = millis();
  xSemaphoreTake(lock, portMAX_DELAY);
  uint32_t seq = ag.seq + 1;
  ag = a;
  ag.seq = seq;
  xSemaphoreGive(lock);
  return a.state != 2;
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

static String radioDiag = "nog niets";  // voor de instellingenpagina

/**
 * Pinguin Radio: hun streamtitel blijft vaak hangen (dagen 'Grandmas House'). Net als de app (PinguinSite.java)
 * het nummer uit de lijst van hun eigen site lezen; Gijs koos hiervoor (4 en 6 dec). Id's uit pinguinradio.com/api/streams-web.
 */
static const char *pinguinId(String u) {
  u.toLowerCase();
  if (u.indexOf("streams.pinguinradio.com/") >= 0) {
    if (u.indexOf("/pinguinradio") >= 0) return "pinguinindie";
    if (u.indexOf("/pinguinclassics") >= 0) return "pinguinclassic";
    if (u.indexOf("/pinguinontherocks") >= 0) return "pinguinrock";
    if (u.indexOf("/aardschok") >= 0) return "pinguinaardschok";
    return nullptr;
  }
  if (u.indexOf("samcloud.spacial.com") >= 0) {
    if (u.indexOf("sid=98586") >= 0) return "pinguinpop";
    if (u.indexOf("sid=98587") >= 0) return "pinguingroove";
    if (u.indexOf("sid=98569") >= 0) return "pinguinpluche";
    if (u.indexOf("sid=93462") >= 0) return "pinguinblues";
    if (u.indexOf("sid=98570") >= 0) return "pinguinworld";
    if (u.indexOf("sid=110690") >= 0) return "pinguinshowcase";
    if (u.indexOf("sid=131111") >= 0) return "vintage";
  }
  return nullptr;
}

static bool pinguinNow(const char *id, String &artist, String &title) {
  WiFiClientSecure tls;
  tls.setInsecure();
  HTTPClient h;
  h.useHTTP10(true);
  h.setTimeout(6000);
  String url = String("https://firestore.googleapis.com/v1/projects/pinguin-radio-d46f3/databases/(default)/documents/streams/") +
               id + "?key=AIzaSyDJwnxuIhc8Kr3IBv5hz3TBPUJ_GBlinsA";
  if (!h.begin(tls, url)) return false;
  int code = h.GET();
  bool ok = false;
  if (code == 200) {
    JsonDocument filter;
    filter["fields"]["artist_name"]["stringValue"] = true;
    filter["fields"]["track_title"]["stringValue"] = true;
    JsonDocument d;
    if (!deserializeJson(d, h.getStream(), DeserializationOption::Filter(filter))) {
      String a = d["fields"]["artist_name"]["stringValue"] | "", t = d["fields"]["track_title"]["stringValue"] | "";
      a.trim();
      t.trim();
      if (a.length() && t.length()) {
        artist = a;
        title = t;
        ok = true;
      }
    }
  }
  h.end();
  xSemaphoreTake(lock, portMAX_DELAY);
  radioDiag += String(" | Pinguin-lijst: ") + (ok ? String(artist + " - " + title) : String("HTTP ") + String(code));
  xSemaphoreGive(lock);
  return ok;
}

static void radioNow(const String &uri, String &title, String &artist, String &art, String &station) {
  WiFiClientSecure tls;
  tls.setInsecure();
  HTTPClient h;
  h.useHTTP10(true);
  h.setTimeout(9000);
  if (!h.begin(tls, String("https://radio.gijsbitter.nl/api/knop-nu?url=") + urlencode(uri))) {
    xSemaphoreTake(lock, portMAX_DELAY);
    radioDiag = "kon niet beginnen";
    xSemaphoreGive(lock);
    return;
  }
  int code = h.GET();
  if (code == 200) {
    JsonDocument d;
    if (!deserializeJson(d, h.getStream())) {
      title = d["title"] | "";
      artist = d["artist"] | "";
      art = d["art"] | "";
      station = d["station"] | "";
    }
  }
  h.end();
  String diag = "HTTP " + String(code) + ": " + artist + " - " + title + " (" + station + ")";
  xSemaphoreTake(lock, portMAX_DELAY);
  radioDiag = diag;
  xSemaphoreGive(lock);
}

/** Hoes via iTunes (altijd een gewone JPEG van 480x480), als de hoes van de WiiM ontbreekt of niet te lezen is. */
static String coverLookup(const String &artist, const String &title) {
  if (artist.isEmpty() || title.isEmpty()) return "";
  WiFiClientSecure tls;
  tls.setInsecure();
  HTTPClient h;
  h.useHTTP10(true);
  h.setTimeout(8000);
  String art;
  if (!h.begin(tls, "https://radio.gijsbitter.nl/api/knop-nu?artist=" + urlencode(artist) + "&title=" + urlencode(title))) return "";
  if (h.GET() == 200) {
    JsonDocument d;
    if (!deserializeJson(d, h.getStream())) art = d["art"] | "";
  }
  h.end();
  return art;
}

/* ------------------------------------------------------------------ kiezen: zenders en Spotify */

static void savePicks() {
  String b;
  for (int i = 0; i < pickN; i++) b += String(picks[i].kind) + "\t" + picks[i].name + "\t" + picks[i].ref + "\n";
  Preferences p;
  p.begin("knop", false);
  p.putBytes("picks", b.c_str(), b.length());
  p.end();
}

static void loadPicks() {
  Preferences p;
  p.begin("knop", true);
  size_t n = p.getBytesLength("picks");
  String b;
  if (n > 0 && n < 12000) {
    char *buf = (char *)malloc(n + 1);
    p.getBytes("picks", buf, n);
    buf[n] = 0;
    b = buf;
    free(buf);
  }
  spRefresh = p.getString("spr", "");
  spClient = p.getString("spc", "");
  p.end();
  pickN = 0;
  int at = 0;
  while (at < (int)b.length() && pickN < 40) {
    int nl = b.indexOf('\n', at);
    if (nl < 0) break;
    String line = b.substring(at, nl);
    at = nl + 1;
    int t1 = line.indexOf('\t'), t2 = line.indexOf('\t', t1 + 1);
    if (t1 != 1 || t2 < 0) continue;
    PickItem &it = picks[pickN++];
    it.kind = line[0];
    strlcpy(it.name, line.substring(2, t2).c_str(), sizeof(it.name));
    strlcpy(it.ref, line.substring(t2 + 1).c_str(), sizeof(it.ref));
  }
}

static String spAccess;
static uint32_t spExpires = 0;
static String spDevice;

static void setPlayMsg(const String &m) {
  xSemaphoreTake(lock, portMAX_DELAY);
  playMsg = m;
  playMsgSeq++;
  xSemaphoreGive(lock);
}

/** Geldige Spotify-toegang (ververst zo nodig; Spotify geeft dan ook een nieuwe verversingssleutel). */
static bool spToken() {
  if (spRefresh.isEmpty() || spClient.isEmpty()) return false;
  if (spAccess.length() && millis() < spExpires) return true;
  WiFiClientSecure tls;
  tls.setInsecure();
  HTTPClient h;
  h.setTimeout(8000);
  if (!h.begin(tls, "https://accounts.spotify.com/api/token")) return false;
  h.addHeader("Content-Type", "application/x-www-form-urlencoded");
  int code = h.POST("grant_type=refresh_token&refresh_token=" + urlencode(spRefresh) + "&client_id=" + urlencode(spClient));
  String body = h.getString();
  h.end();
  if (code != 200) return false;
  JsonDocument d;
  if (deserializeJson(d, body)) return false;
  spAccess = d["access_token"] | "";
  spExpires = millis() + ((int)(d["expires_in"] | 3600) - 120) * 1000UL;
  String nr = d["refresh_token"] | "";
  if (nr.length() && nr != spRefresh) {
    spRefresh = nr;
    Preferences p;
    p.begin("knop", false);
    p.putString("spr", spRefresh);
    p.end();
  }
  return spAccess.length() > 0;
}

static int spCall(const char *method, const String &path, const String &body, String *out = nullptr) {
  WiFiClientSecure tls;
  tls.setInsecure();
  HTTPClient h;
  h.setTimeout(8000);
  if (!h.begin(tls, "https://api.spotify.com/v1" + path)) return -1;
  h.addHeader("Authorization", "Bearer " + spAccess);
  h.addHeader("Content-Type", "application/json");
  int code = h.sendRequest(method, body);
  if (out) *out = h.getString();
  h.end();
  return code;
}

/** De WiiM in de lijst Spotify Connect-apparaten. */
static bool spFindWiim() {
  String r;
  if (spCall("GET", "/me/player/devices", "", &r) != 200) return false;
  JsonDocument d;
  if (deserializeJson(d, r)) return false;
  for (JsonObject o : d["devices"].as<JsonArray>()) {
    String n = o["name"] | "";
    n.toLowerCase();
    if (n.indexOf("wiim") >= 0) {
      spDevice = o["id"] | "";
      return true;
    }
  }
  return false;
}

static void playItem(const PickItem &it) {
  if (it.kind == 'r') {
    String u = it.ref;
    u.replace("&", "%26");
    u.replace("#", "%23");
    u.replace(" ", "%20");
    String l = u;
    l.toLowerCase();
    bool list = l.indexOf(".m3u") >= 0 && l.indexOf(".m3u8") < 0 || l.indexOf(".pls") >= 0;
    wiimCmd(list ? "setPlayerCmd:m3u:play:" + u : "setPlayerCmd:play:" + u);
    return;
  }
  if (!spToken()) return setPlayMsg("Spotify niet gekoppeld");
  if (spDevice.isEmpty() && !spFindWiim()) return setPlayMsg("Spotify ziet de WiiM niet");
  String ref = it.ref;
  String body = ref.startsWith("spotify:track:") || ref.startsWith("spotify:episode:") ? "{\"uris\":[\"" + ref + "\"]}"
                                                                                       : "{\"context_uri\":\"" + ref + "\"}";
  int code = spCall("PUT", "/me/player/play?device_id=" + spDevice, body);
  if (code == 404 && spFindWiim()) code = spCall("PUT", "/me/player/play?device_id=" + spDevice, body);
  if (code >= 300) setPlayMsg("Spotify: fout " + String(code));
}

/* ------------------------------------------------------------------ netwerktaak (core 0) */

static void netTask(void *) {
  wiimTls.setInsecure();
  uint32_t lastPoll = 0, lastMeta = 0, lastUpdate = 0, lastFind = 0, lastWx = 0;
  bool timeSet = false, mdns = false;
  uint32_t lastAgenda = 0;
  int fails = 0;
  String lastArt, lastArtKey, lastKey, radioUri, radioTitle, radioArtist, radioArt, radioStation;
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

    // 1b. Gekozen zender of playlist afspelen.
    if (spDirty) {
      xSemaphoreTake(lock, portMAX_DELAY);
      spRefresh = newSpR;
      spClient = newSpC;
      spDirty = false;
      xSemaphoreGive(lock);
      spAccess = "";
      spDevice = "";
      Preferences p;
      p.begin("knop", false);
      p.putString("spr", spRefresh);
      p.putString("spc", spClient);
      p.end();
    }
    if (playWanted) {
      xSemaphoreTake(lock, portMAX_DELAY);
      PickItem it = playReq;
      playWanted = false;
      xSemaphoreGive(lock);
      playItem(it);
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
        int pos = String(doc["curpos"] | "0").toInt() / 1000, dur = String(doc["totlen"] | "0").toInt() / 1000;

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
        // Bij een stream die BitterFM start, staat het adres in de titel en is 'uri' leeg (zoals de app ook leest).
        String rawTitle = unhex(doc["Title"] | "");
        rawTitle.trim();
        if (!uri.startsWith("http") && rawTitle.startsWith("http")) uri = rawTitle;
        bool urlTitle = rawTitle.startsWith("http") || title.startsWith("http") || title.indexOf(".mp3") >= 0 || title.indexOf(".aac") >= 0 ||
                        title.indexOf(".m3u") >= 0;
        if (urlTitle) title = "";  // een adres is geen titel
        bool stream = uri.startsWith("http") && mode != "31" && (radio || title.isEmpty());
        if (stream && (state == "play" || state == "load")) {
          if (uri != radioUri || now - lastRadio > 15000) {
            radioUri = uri;
            lastRadio = now;
            radioNow(uri, radioTitle, radioArtist, radioArt, radioStation);
            // Pinguin: hun eigen nummerlijst gaat voor (stream hangt vaak); hoes erbij via iTunes.
            // Lukt de lijst even niet (time-out, geheugen), dan het laatst goede Pinguin-nummer houden en niet
            // terugvallen op de hangende streamtitel ('Grandmas House', Gijs 7 dec).
            // Gijs 9 dec: hun site liep zelf achter/vast en toonde een ander nummer terwijl de stream klopte. Daarom alleen
            // de site als de streamtitel hangt: leeg, de bekende 'Grandmas House', of langer dan 12 min dezelfde.
            static String seenStream;
            static uint32_t seenSince = 0;
            String streamKey = radioArtist + " - " + radioTitle;
            if (streamKey != seenStream) {
              seenStream = streamKey;
              seenSince = now;
            }
            String lowT = radioTitle + " " + radioArtist;
            lowT.toLowerCase();
            bool streamHangs = radioTitle.isEmpty() || lowT.indexOf("grandmas house") >= 0 || now - seenSince > 720000;
            if (const char *pid = streamHangs ? pinguinId(uri) : nullptr) {
              static String pinId, pinA, pinT, pinArt;
              static uint32_t pinAt = 0;
              String pa, pt;
              if (pinguinNow(pid, pa, pt)) {
                if (pinId != pid || pa != pinA || pt != pinT) pinArt = coverLookup(pa, pt);
                pinId = pid;
                pinA = pa;
                pinT = pt;
                pinAt = now;
              }
              if (pinId == pid && pinAt && now - pinAt < 600000) {
                radioArtist = pinA;
                radioTitle = pinT;
                radioArt = pinArt;
              }
            }
          }
          if (radioTitle.length()) {
            title = radioTitle;
            artist = radioArtist;
            art = radioArt;
          }
        } else if (!stream) {
          radioUri = "";
          radioTitle = radioArtist = radioArt = radioStation = "";
        }

        xSemaphoreTake(lock, portMAX_DELAY);
        bool volFresh = millis() - volTouchedAt > 2500;
        if (!st.online || !st.wifi || strcmp(st.state, state.c_str()) || strcmp(st.mode, mode.c_str()) ||
            strcmp(st.title, title.c_str()) || strcmp(st.artist, artist.c_str()) || strcmp(st.art, art.c_str()) || strcmp(st.station, stream ? radioStation.c_str() : "") ||
            (volFresh && st.vol != vol) || st.pos / 5 != pos / 5 || st.dur != dur) {
          st.pos = pos;
          st.dur = dur;
          st.wifi = st.online = st.everOnline = true;
          strlcpy(st.state, state.c_str(), sizeof(st.state));
          strlcpy(st.mode, mode.c_str(), sizeof(st.mode));
          strlcpy(st.title, title.c_str(), sizeof(st.title));
          strlcpy(st.artist, artist.c_str(), sizeof(st.artist));
          strlcpy(st.art, art.c_str(), sizeof(st.art));
          strlcpy(st.uri, uri.c_str(), sizeof(st.uri));
          strlcpy(st.station, stream ? radioStation.c_str() : "", sizeof(st.station));
          if (volFresh) st.vol = vol;
          st.seq++;
        }
        xSemaphoreGive(lock);
        if (volFresh) sentVol = vol;

        // Nieuwe hoes ophalen.
        // Zonder hoes-adres per nummer opnieuw zoeken (via iTunes), anders per adres.
        String artKey = art.length() ? art : artist + "|" + title;
        if (artKey != lastArtKey) {
          lastArtKey = artKey;
          lastArt = art;
          int slot = artShown == 0 ? 1 : 0;
          bool ok = art.length() && loadArt(art, artBuf[slot]);
          if (!ok && artist.length()) {
            // Geen of onleesbare hoes (bijv. progressieve JPEG of PNG): dezelfde plaat via iTunes.
            String alt = coverLookup(artist, title);
            ok = alt.length() && alt != art && loadArt(alt, artBuf[slot]);
          }
          if (ok) {
            artNone = false;
            artReady = slot;
          } else {
            artNone = true;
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
      if (!fetchAgenda(link)) lastAgenda = now - 9UL * 60 * 1000;  // mislukt: over 1 minuut opnieuw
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
    // Vangnet: liep hij de vorige keer vast (crash/waakhond), dan meteen zoeken en installeren, ook als er muziek speelt.
    // Zo kan een kapotte versie zichzelf altijd herstellen met een nieuwe, zonder USB.
    const bool crashed = safeBoot;
    if (forceUpdate || (lastUpdate == 0 && now > (crashed ? 8000UL : 60000UL)) || (lastUpdate && now - lastUpdate > (crashed ? 60000UL : 10UL * 60 * 1000))) {
      lastUpdate = now;
      xSemaphoreTake(lock, portMAX_DELAY);
      bool busy = !crashed && st.online && (!strcmp(st.state, "play") || !strcmp(st.state, "load"));
      xSemaphoreGive(lock);
      // Mislukt? Over 1 minuut opnieuw in plaats van 10.
      if (!checkUpdate(busy)) lastUpdate = now - 9UL * 60 * 1000;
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
  h += F("'><small>Hoeft meestal niet: de knop zoekt de WiiM zelf.</small><label>Draaiing scherm (graden, met de klok mee)</label>"
         "<input name=rot type=number min=0 max=359 value='");
  h += String(rotDeg);
  h += F("'><small>Staat het beeld schuin? Pas dit aan (bijv. 10 graden erbij of eraf) en tik op Opslaan.</small>"
         "<br><button>Opslaan</button></form>");
  h += F("<form method=post action=/bijwerken><button>Nu bijwerken</button></form>"
         "<p><small>Nieuwe versies komen vanzelf binnen zodra er niets speelt. Met deze knop meteen.</small></p>");
  h += "<p><small>Versie " + String(FW_VERSION) + " &middot; " + esc(updStatus) + "</small></p>";
  xSemaphoreTake(lock, portMAX_DELAY);
  String now = "mode " + String(st.mode) + " &middot; " + esc(st.uri) + " &middot; " + esc(radioDiag);
  xSemaphoreGive(lock);
  h += "<p><small>Nu: " + now + "</small></p>";
  xSemaphoreTake(lock, portMAX_DELAY);
  String agd = agendaDiag;
  xSemaphoreGive(lock);
  h += "<p><small>Agenda: " + esc(agd) + "</small></p>";
  // Ter controle: https (weer, agenda, hoezen) heeft ~40 kB aaneengesloten intern geheugen nodig.
  h += "<p><small>Intern geheugen vrij " + String(heap_caps_get_free_size(MALLOC_CAP_INTERNAL) / 1024) + " kB, grootste blok " +
       String(heap_caps_get_largest_free_block(MALLOC_CAP_INTERNAL) / 1024) + " kB</small></p>";
  web.send(200, "text/html; charset=utf-8", h);
}

static void webSave() {
  String link = web.arg("agenda"), ip = web.arg("wiim");
  if (web.hasArg("rot") && web.arg("rot").length()) {
    int r = web.arg("rot").toInt();
    Preferences rp;
    rp.begin("knop", false);
    rp.putInt("rot", ((r % 360) + 360) % 360);
    rp.end();
    xSemaphoreTake(lock, portMAX_DELAY);
    pendingRot = r;
    rotDirty = true;
    xSemaphoreGive(lock);
  }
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
// Schermen: startscherm, muziek (wat er speelt), kiezen, weer (vandaag / komende dagen), agenda.
// Alle invoer gaat via het scherm zelf (tikken met positie, vegen) en de draaiknop, zodat niets elkaar in de weg zit.
// Posities zijn gekozen binnen de cirkel (koorde op hoogte y): niets valt buiten beeld of over elkaar.

static View cur = V_HOME;
static int homeSel = 0;      // 0 muziek, 1 agenda, 2 weer
static int pickSel = 0;
static int agOffset = 0;
static int wxPage = 0;       // 0 vandaag, 1 komende dagen

static lv_obj_t *pHome, *pMusic, *pPick, *pWeather, *pAgenda;
static lv_obj_t *backL;
// startscherm
static lv_obj_t *hTime, *hTile[3], *hTileIcon[3], *hTileText[3], *hSubA, *hSubB;
// muziek
static lv_obj_t *artImg, *shade, *chipL, *titleL, *artistL, *progBg, *progFg, *mLogo;
// overlays
static lv_obj_t *volBg, *volArc, *volL, *volCap, *iconBg, *iconL, *msgBox, *msgH, *msgS;
// kiezen
static lv_obj_t *pkBar, *pkRow[4], *pkCat, *pkSel, *pkEmpty;
// weer
static lv_obj_t *wToday, *wDays, *dateL, *timeL, *wIcon, *wTemp, *wDesc, *hBar[4], *hTemp[4], *hHour[4], *pillBg, *pillL;
static lv_obj_t *dHead, *dDay[5], *dIcon[5], *dDesc[5], *dLo[5], *dHi[5];
// agenda
static lv_obj_t *aHead, *aTime[6], *aTitle[6], *aDot[6][4], *aMsg;

static Status view;
static Weather wxView;
static Agenda agView;
static uint32_t seenSeq = 0, wxSeen = 0, agSeen = 0, msgSeen = 0;
static uint32_t lastInput = 0, volShownAt = 0, iconShownAt = 0, gestureAt = 0, toastAt = 0, lastPlayingAt = 0;
static bool screenOn = true, offByUser = false;
static uint32_t offAt = 0;
static int localVol = -1;
static String toast;

static const uint32_t C_BG = 0x0b0b09, C_DIM = 0x9a9d90, C_GREY = 0x6f7266, C_TILE = 0x1a1c15, C_LINE = 0x24261d;

/* ---------- hulpjes ---------- */

/*
 * Schermdraaiing (Gijs 8 dec: met het snoer naar beneden stond het beeld schuin). Het schermpje zit vast ten opzichte
 * van de USB-aansluiting, dus het hele beeld wordt in software over een vrije hoek gedraaid. LVGL tekent in een eigen
 * buffer (srcBuf); bij elk beeld worden alleen de gewijzigde stukken gedraaid naar het paneel gekopieerd, zodat de
 * lichtkrant vloeiend blijft. Aanraken wordt terug gedraaid. Hoek instelbaar op de instellingenpagina.
 */

static void setRotation(int deg) {
  rotDeg = ((deg % 360) + 360) % 360;
  float r = rotDeg * PI / 180.0f;
  rotC = lroundf(cosf(r) * 65536);
  rotS = lroundf(sinf(r) * 65536);
}

/** Schermpunt (zoals je hem ziet) naar punt in het getekende beeld. */
static void toSrc(int dx, int dy, int &sx, int &sy) {
  int32_t x = dx - 240, y = dy - 240;
  sx = 240 + (int)(((int64_t)rotC * x + (int64_t)rotS * y) >> 16);
  sy = 240 + (int)((-(int64_t)rotS * x + (int64_t)rotC * y) >> 16);
}

/** Gebied van het getekende beeld gedraaid naar dst; out = het geraakte gebied op het scherm. */
static void rotArea(const lv_area_t &a, uint16_t *dst, lv_area_t &out) {
  if (rotDeg == 0) {
    out = a;
    for (int y = a.y1; y <= a.y2; y++) memcpy(dst + y * 480 + a.x1, srcBuf + y * 480 + a.x1, (a.x2 - a.x1 + 1) * 2);
    return;
  }
  // Hoeken vooruit draaien (scherm = c + R(beeld - c)) voor het omhullende vak, met 1 px marge.
  int xs[4] = {a.x1, a.x2 + 1, a.x1, a.x2 + 1}, ys[4] = {a.y1, a.y1, a.y2 + 1, a.y2 + 1};
  int x1 = 480, y1 = 480, x2 = -1, y2 = -1;
  for (int i = 0; i < 4; i++) {
    int32_t x = xs[i] - 240, y = ys[i] - 240;
    int px = 240 + (int)(((int64_t)rotC * x - (int64_t)rotS * y) >> 16);
    int py = 240 + (int)(((int64_t)rotS * x + (int64_t)rotC * y) >> 16);
    x1 = min(x1, px);
    y1 = min(y1, py);
    x2 = max(x2, px);
    y2 = max(y2, py);
  }
  out.x1 = max(0, x1 - 1);
  out.y1 = max(0, y1 - 1);
  out.x2 = min(479, x2 + 1);
  out.y2 = min(479, y2 + 1);
  for (int y = out.y1; y <= out.y2; y++) {
    int32_t cx = out.x1 - 240, cy = y - 240;
    // Bronpositie in 16.16, per stap naar rechts +cos / -sin.
    int32_t sx = (240 << 16) + rotC * cx + rotS * cy;
    int32_t sy = (240 << 16) - rotS * cx + rotC * cy;
    uint16_t *d = dst + y * 480 + out.x1;
    for (int x = out.x1; x <= out.x2; x++, sx += rotC, sy -= rotS, d++) {
      // Bilineair (4 buren mengen): schuine tekst blijft glad en goed leesbaar.
      int ix = sx >> 16, iy = sy >> 16;
      if ((unsigned)ix >= 479 || (unsigned)iy >= 479) {
        *d = ((unsigned)ix < 480 && (unsigned)iy < 480) ? srcBuf[iy * 480 + ix] : 0;
        continue;
      }
      uint32_t fx = (sx >> 11) & 31, fy = (sy >> 11) & 31;
      const uint16_t *s0 = srcBuf + iy * 480 + ix;
      uint32_t p00 = s0[0], p01 = s0[1], p10 = s0[480], p11 = s0[481];
      if (p00 == p01 && p00 == p10 && p00 == p11) {  // vlak: niets te mengen
        *d = p00;
        continue;
      }
      const uint32_t M = 0x07E0F81F;
      uint32_t a = (p00 | p00 << 16) & M, b = (p01 | p01 << 16) & M, c = (p10 | p10 << 16) & M, e = (p11 | p11 << 16) & M;
      uint32_t top = ((a * (32 - fx) + b * fx) >> 5) & M;
      uint32_t bot = ((c * (32 - fx) + e * fx) >> 5) & M;
      uint32_t v = ((top * (32 - fy) + bot * fy) >> 5) & M;
      *d = (uint16_t)(v | v >> 16);
    }
  }
}

static void touchRead(lv_indev_t *, lv_indev_data_t *d) {
  uint16_t x, y;
  if (boardTouch(x, y)) {
    int sx, sy;
    toSrc(x, y, sx, sy);
    d->point.x = constrain(sx, 0, 479);
    d->point.y = constrain(sy, 0, 479);
    d->state = LV_INDEV_STATE_PRESSED;
  } else {
    d->state = LV_INDEV_STATE_RELEASED;
  }
}

static void flush(lv_display_t *d, const lv_area_t *a, uint8_t *p) {
  // Gewijzigde stukken verzamelen; na het laatste: gedraaid in de verborgen beeldbuffer zetten, die tonen op het
  // volgende beeld (vsync), en daarna dezelfde stukken in de andere buffer bijwerken zodat ze gelijk blijven.
  if (dirtyN < 32) dirty[dirtyN++] = *a;
  else dirtyAll = true;
  if (lv_display_flush_is_last(d)) {
    if (dirtyAll) {
      dirty[0] = {0, 0, 479, 479};
      dirtyN = 1;
    }
    int back = fb[1] ? frontFb ^ 1 : 0;
    lv_area_t out[32];
    for (int i = 0; i < dirtyN; i++) rotArea(dirty[i], fb[back], out[i]);
    panelShow(fb[back]);
    frontFb = back;
    if (fb[1]) {
      uint16_t *other = fb[back ^ 1];
      for (int i = 0; i < dirtyN; i++)
        for (int y = out[i].y1; y <= out[i].y2; y++)
          memcpy(other + y * 480 + out[i].x1, fb[back] + y * 480 + out[i].x1, (out[i].x2 - out[i].x1 + 1) * 2);
    }
    dirtyN = 0;
    dirtyAll = false;
  }
  lv_display_flush_ready(d);
}

static void queueCmd(const char *cmd) { xQueueSend(cmdQ, &cmd, 0); }

// Alleen echt veranderen: elke aanroep laat LVGL het object opnieuw tekenen, en voor de hoes (480x480 uit PSRAM)
// gaf dat elke paar seconden een hapering in de lichtkrant.
static void setHidden(lv_obj_t *o, bool h) {
  if (lv_obj_has_flag(o, LV_OBJ_FLAG_HIDDEN) == h) return;
  if (h) lv_obj_add_flag(o, LV_OBJ_FLAG_HIDDEN);
  else lv_obj_remove_flag(o, LV_OBJ_FLAG_HIDDEN);
}

/** Hoofdletters, ook voor é/ë/ø enz. (UTF-8 C3-reeks). */
static String upper(const char *s) {
  String o;
  for (const unsigned char *p = (const unsigned char *)s; *p; p++) {
    if (*p >= 'a' && *p <= 'z') o += (char)(*p - 32);
    else if (*p == 0xC3 && p[1] >= 0xA0 && p[1] <= 0xBE && p[1] != 0xB7) {
      o += (char)0xC3;
      o += (char)(p[1] - 0x20);
      p++;
    } else o += (char)*p;
  }
  return o;
}

static void setWidth(lv_obj_t *o, int w) {
  if (lv_obj_get_style_width(o, LV_PART_MAIN) != w) lv_obj_set_width(o, w);
}
static void setHeight(lv_obj_t *o, int h) {
  if (lv_obj_get_style_height(o, LV_PART_MAIN) != h) lv_obj_set_height(o, h);
}
static void setBg(lv_obj_t *o, uint32_t c) {
  if (!lv_color_eq(lv_obj_get_style_bg_color(o, LV_PART_MAIN), lv_color_hex(c))) lv_obj_set_style_bg_color(o, lv_color_hex(c), 0);
}
static void setColor(lv_obj_t *o, uint32_t c) {
  if (!lv_color_eq(lv_obj_get_style_text_color(o, LV_PART_MAIN), lv_color_hex(c))) lv_obj_set_style_text_color(o, lv_color_hex(c), 0);
}

static lv_obj_t *panel(lv_obj_t *parent) {
  lv_obj_t *o = lv_obj_create(parent);
  lv_obj_remove_style_all(o);
  lv_obj_set_size(o, 480, 480);
  lv_obj_center(o);
  lv_obj_remove_flag(o, LV_OBJ_FLAG_CLICKABLE);
  lv_obj_remove_flag(o, LV_OBJ_FLAG_SCROLLABLE);
  return o;
}

/** Tekstlabel, midden op (x, y) t.o.v. het schermmidden. mode: lange tekst schuift of wordt afgekapt. */
static lv_obj_t *text(lv_obj_t *parent, const lv_font_t *f, uint32_t color, int w, int x, int y,
                      lv_text_align_t align = LV_TEXT_ALIGN_CENTER, lv_label_long_mode_t mode = LV_LABEL_LONG_DOT) {
  lv_obj_t *l = lv_label_create(parent);
  lv_obj_set_width(l, w);
  lv_obj_set_style_text_font(l, f, 0);
  lv_obj_set_style_text_color(l, lv_color_hex(color), 0);
  lv_obj_set_style_text_align(l, align, 0);
  lv_label_set_long_mode(l, mode);
  // Lichtkrant: 1 pixel per beeldje van het paneel (45 Hz), dus 45 px/s; ongelijke stapjes zie je als schokken.
  if (mode == LV_LABEL_LONG_SCROLL_CIRCULAR) lv_obj_set_style_anim_duration(l, lv_anim_speed_clamped(45, 300, 60000), 0);
  lv_obj_align(l, LV_ALIGN_CENTER, x, y);
  lv_label_set_text(l, "");
  lv_obj_remove_flag(l, LV_OBJ_FLAG_CLICKABLE);
  return l;
}

static lv_obj_t *box(lv_obj_t *parent, int w, int h, uint32_t color, int radius) {
  lv_obj_t *o = lv_obj_create(parent);
  lv_obj_remove_style_all(o);
  lv_obj_set_size(o, w, h);
  lv_obj_set_style_bg_color(o, lv_color_hex(color), 0);
  lv_obj_set_style_bg_opa(o, LV_OPA_COVER, 0);
  lv_obj_set_style_radius(o, radius, 0);
  lv_obj_remove_flag(o, LV_OBJ_FLAG_CLICKABLE);
  lv_obj_remove_flag(o, LV_OBJ_FLAG_SCROLLABLE);
  return o;
}

/** Het BitterFM-logo: BITTER in limoen en FM in een limoen blokje. */
static lv_obj_t *logo(lv_obj_t *parent, int y) {
  lv_obj_t *row = lv_obj_create(parent);
  lv_obj_remove_style_all(row);
  lv_obj_set_size(row, LV_SIZE_CONTENT, LV_SIZE_CONTENT);
  lv_obj_set_flex_flow(row, LV_FLEX_FLOW_ROW);
  lv_obj_set_flex_align(row, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER);
  lv_obj_set_style_pad_column(row, 6, 0);
  lv_obj_remove_flag(row, LV_OBJ_FLAG_CLICKABLE);
  lv_obj_t *a = lv_label_create(row);
  lv_obj_set_style_text_font(a, &ant_28, 0);
  lv_obj_set_style_text_color(a, lv_color_hex(LIME), 0);
  lv_label_set_text(a, "BITTER");
  lv_obj_t *b = lv_label_create(row);
  lv_obj_set_style_text_font(b, &ant_28, 0);
  lv_obj_set_style_text_color(b, lv_color_hex(C_BG), 0);
  lv_obj_set_style_bg_color(b, lv_color_hex(LIME), 0);
  lv_obj_set_style_bg_opa(b, LV_OPA_COVER, 0);
  lv_obj_set_style_pad_hor(b, 6, 0);
  lv_label_set_text(b, "FM");
  lv_obj_align(row, LV_ALIGN_TOP_MID, 0, y);
  return row;
}

static bool isPlaying() { return view.online && (!strcmp(view.state, "play") || !strcmp(view.state, "load")); }
static bool isIdle() {
  return !view.online || !strcmp(view.state, "stop") || view.mode[0] == 0 || !strcmp(view.mode, "0");
}

static const char *FA_MUSIC = "\xEF\x80\x81", *FA_CAL = "\xEF\x81\xB3", *FA_PLAY = "\xEF\x81\x8B", *FA_PAUSE = "\xEF\x81\x8C",
                  *FA_NEXT = "\xEF\x81\x91", *FA_PREV = "\xEF\x81\x88";

/** FontAwesome-teken + Nederlandse omschrijving bij een Open-Meteo-weercode. */
static const char *wxIcon(int c) {
  if (c == 0) return "\xEF\x86\x85";                       // sun f185
  if (c <= 2) return "\xEF\x9B\x84";                       // cloud-sun f6c4
  if (c == 3) return "\xEF\x83\x82";                       // cloud f0c2
  if (c == 45 || c == 48) return "\xEF\x9D\x9F";           // smog f75f
  if ((c >= 71 && c <= 77) || c == 85 || c == 86) return "\xEF\x8B\x9C";  // snowflake f2dc
  if (c >= 95) return "\xEF\x83\xA7";                      // bolt f0e7
  if (c == 65 || c == 82) return "\xEF\x9D\x80";           // cloud-showers-heavy f740
  return "\xEF\x9C\xBD";                                    // cloud-rain f73d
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

static String hhmm(int offsetMin) {
  time_t t = time(nullptr) + offsetMin * 60;
  struct tm tm;
  localtime_r(&t, &tm);
  char b[6];
  snprintf(b, sizeof(b), "%02d:%02d", tm.tm_hour, tm.tm_min);
  return b;
}

static bool timeKnown() {
  time_t t = time(nullptr);
  struct tm tm;
  localtime_r(&t, &tm);
  return tm.tm_year > 120;
}

/* ---------- opbouw ---------- */

static void buildHome(lv_obj_t *scr) {
  pHome = panel(scr);
  logo(pHome, 44);
  hTime = text(pHome, &bc_22, C_DIM, 260, 0, -118);
  static const char *names[3] = {"MUZIEK", "AGENDA", "WEER"};
  const char *icons[3] = {FA_MUSIC, FA_CAL, "\xEF\x9B\x84"};
  for (int i = 0; i < 3; i++) {
    hTile[i] = box(pHome, 124, 124, C_TILE, LV_RADIUS_CIRCLE);
    lv_obj_align(hTile[i], LV_ALIGN_CENTER, (i - 1) * 140, 0);
    hTileIcon[i] = text(hTile[i], &fa_40, 0xffffff, 110, 0, -16);
    lv_label_set_text(hTileIcon[i], icons[i]);
    hTileText[i] = text(hTile[i], &ant_28, 0xffffff, 110, 0, 30);
    lv_label_set_text(hTileText[i], names[i]);
  }
  hSubA = text(pHome, &bc_22, C_DIM, 300, 0, 112);
  hSubB = text(pHome, &bc_30, 0xffffff, 320, 0, 146, LV_TEXT_ALIGN_CENTER, LV_LABEL_LONG_SCROLL_CIRCULAR);
}

static void buildMusic(lv_obj_t *scr) {
  pMusic = panel(scr);
  artImg = lv_image_create(pMusic);
  lv_obj_center(artImg);
  lv_obj_remove_flag(artImg, LV_OBJ_FLAG_CLICKABLE);
  // Donkere overgang onder en boven: tekst blijft leesbaar op elke hoes.
  shade = lv_obj_create(pMusic);
  lv_obj_remove_style_all(shade);
  lv_obj_set_size(shade, 480, 330);
  lv_obj_align(shade, LV_ALIGN_BOTTOM_MID, 0, 0);
  lv_obj_set_style_bg_opa(shade, LV_OPA_COVER, 0);
  lv_obj_set_style_bg_color(shade, lv_color_hex(0), 0);
  lv_obj_set_style_bg_grad_color(shade, lv_color_hex(0), 0);
  lv_obj_set_style_bg_grad_dir(shade, LV_GRAD_DIR_VER, 0);
  lv_obj_set_style_bg_main_opa(shade, LV_OPA_TRANSP, 0);
  lv_obj_set_style_bg_grad_opa(shade, 250, 0);
  lv_obj_set_style_bg_main_stop(shade, 0, 0);
  lv_obj_set_style_bg_grad_stop(shade, 120, 0);  // snel donker: tekst staat op (bijna) zwart, niet op de hoes
  lv_obj_remove_flag(shade, LV_OBJ_FLAG_CLICKABLE);
  lv_obj_t *top = lv_obj_create(pMusic);
  lv_obj_remove_style_all(top);
  lv_obj_set_size(top, 480, 150);
  lv_obj_align(top, LV_ALIGN_TOP_MID, 0, 0);
  lv_obj_set_style_bg_opa(top, LV_OPA_COVER, 0);
  lv_obj_set_style_bg_color(top, lv_color_hex(0), 0);
  lv_obj_set_style_bg_grad_color(top, lv_color_hex(0), 0);
  lv_obj_set_style_bg_grad_dir(top, LV_GRAD_DIR_VER, 0);
  lv_obj_set_style_bg_main_opa(top, 150, 0);
  lv_obj_set_style_bg_grad_opa(top, LV_OPA_TRANSP, 0);
  lv_obj_remove_flag(top, LV_OBJ_FLAG_CLICKABLE);

  mLogo = nullptr;  // geen logo op Muziek: viel over hoes en tekst (Gijs 8 dec)
  chipL = text(pMusic, &bc_22, 0xffffff, LV_SIZE_CONTENT, 0, -138);
  lv_obj_set_style_bg_color(chipL, lv_color_hex(0), 0);
  lv_obj_set_style_bg_opa(chipL, 150, 0);
  lv_obj_set_style_pad_hor(chipL, 12, 0);
  lv_obj_set_style_pad_ver(chipL, 3, 0);
  lv_obj_set_style_radius(chipL, 99, 0);
  lv_obj_set_style_max_width(chipL, 260, 0);
  // Groot en stil (Gijs 8 dec: op 1-2 meter slecht leesbaar): titel max. 2 regels, artiest 1 regel, geen lichtkrant.
  titleL = text(pMusic, &ant_64, 0xffffff, 340, 0, 0, LV_TEXT_ALIGN_CENTER, LV_LABEL_LONG_DOT);
  lv_obj_set_style_text_line_space(titleL, -18, 0);

  artistL = text(pMusic, &bc_40, LIME, 330, 0, 0, LV_TEXT_ALIGN_CENTER, LV_LABEL_LONG_DOT);
  lv_obj_align(artistL, LV_ALIGN_BOTTOM_MID, 0, -62);
  progBg = box(pMusic, 140, 5, 0x555555, 3);
  lv_obj_align(progBg, LV_ALIGN_CENTER, 0, 202);
  progFg = box(progBg, 0, 5, LIME, 3);
  lv_obj_align(progFg, LV_ALIGN_LEFT_MID, 0, 0);
}

static void buildPick(lv_obj_t *scr) {
  pPick = panel(scr);
  pkBar = lv_obj_create(pPick);
  lv_obj_remove_style_all(pkBar);
  lv_obj_set_size(pkBar, 390, 100);
  lv_obj_align(pkBar, LV_ALIGN_CENTER, 0, 4);
  lv_obj_set_style_border_color(pkBar, lv_color_hex(LIME), 0);
  lv_obj_set_style_border_width(pkBar, 2, 0);
  lv_obj_set_style_border_side(pkBar, (lv_border_side_t)(LV_BORDER_SIDE_TOP | LV_BORDER_SIDE_BOTTOM), 0);
  lv_obj_remove_flag(pkBar, LV_OBJ_FLAG_CLICKABLE);
  const int ys[4] = {-150, -84, 92, 158};
  for (int i = 0; i < 4; i++) pkRow[i] = text(pPick, &bc_30, C_GREY, 320, 0, ys[i]);
  pkCat = text(pPick, &bc_22, LIME, 300, 0, -24);
  pkSel = text(pPick, &ant_48, 0xffffff, 360, 0, 18, LV_TEXT_ALIGN_CENTER, LV_LABEL_LONG_SCROLL_CIRCULAR);
  pkEmpty = text(pPick, &bc_30, 0xdddddd, 330, 0, 0, LV_TEXT_ALIGN_CENTER, LV_LABEL_LONG_WRAP);
}

static void buildWeather(lv_obj_t *scr) {
  pWeather = panel(scr);
  wToday = panel(pWeather);
  dateL = text(wToday, &bc_22, LIME, 300, 0, -170);
  timeL = text(wToday, &ant_140, 0xffffff, 400, 0, -82);
  wIcon = text(wToday, &fa_40, 0xffffff, 60, -128, 22);
  wTemp = text(wToday, &ant_48, 0xffffff, 90, -52, 22, LV_TEXT_ALIGN_RIGHT);
  wDesc = text(wToday, &bc_22, 0xffffff, 175, 88, 22, LV_TEXT_ALIGN_LEFT, LV_LABEL_LONG_WRAP);
  for (int i = 0; i < 4; i++) {
    int x = (i * 2 - 3) * 49;
    hBar[i] = box(wToday, 14, 4, LIME, 7);
    lv_obj_align(hBar[i], LV_ALIGN_BOTTOM_MID, x, -(240 - 84));  // onderkant op y = 84 onder het midden
    hTemp[i] = text(wToday, &ant_28, 0xffffff, 80, x, 104);
    hHour[i] = text(wToday, &bc_22, C_DIM, 80, x, 138);
  }
  pillBg = box(wToday, 10, 34, LIME, 17);
  lv_obj_align(pillBg, LV_ALIGN_CENTER, 0, 178);
  pillL = text(pillBg, &bc_22, C_BG, LV_SIZE_CONTENT, 0, 0);
  lv_obj_set_style_max_width(pillL, 230, 0);

  wDays = panel(pWeather);
  dHead = text(wDays, &ant_48, LIME, 320, 0, -150);
  lv_label_set_text(dHead, "KOMENDE DAGEN");
  for (int i = 0; i < 5; i++) {
    int y = -86 + i * 50;
    dDay[i] = text(wDays, &ant_28, 0xffffff, 60, -150, y, LV_TEXT_ALIGN_LEFT);
    dIcon[i] = text(wDays, &fa_24, 0xffffff, 40, -92, y);
    dDesc[i] = text(wDays, &bc_22, C_DIM, 130, 0, y, LV_TEXT_ALIGN_LEFT);
    dLo[i] = text(wDays, &ant_28, LIME, 50, 110, y, LV_TEXT_ALIGN_RIGHT);
    dHi[i] = text(wDays, &ant_28, 0xffffff, 50, 160, y, LV_TEXT_ALIGN_RIGHT);
  }
}

static void buildAgenda(lv_obj_t *scr) {
  pAgenda = panel(scr);
  aHead = text(pAgenda, &ant_48, LIME, 300, 0, -152);
  for (int i = 0; i < 6; i++) {
    int y = -90 + i * 44;
    aTime[i] = text(pAgenda, &ant_28, 0xffffff, 70, -150, y, LV_TEXT_ALIGN_RIGHT);
    for (int k = 0; k < 4; k++) {
      aDot[i][k] = box(pAgenda, 8, 8, 0xffffff, LV_RADIUS_CIRCLE);
      lv_obj_align(aDot[i][k], LV_ALIGN_CENTER, -100 + k * 11, y);
    }
    aTitle[i] = text(pAgenda, &bc_30, 0xffffff, 225, 56, y, LV_TEXT_ALIGN_LEFT);
  }
  aMsg = text(pAgenda, &bc_30, 0xdddddd, 330, 0, 10, LV_TEXT_ALIGN_CENTER, LV_LABEL_LONG_WRAP);
}

static void buildOverlays(lv_obj_t *scr) {
  // Volume: zwart vlak, dikke limoen boog, groot getal.
  volBg = box(scr, 480, 480, C_BG, LV_RADIUS_CIRCLE);
  lv_obj_center(volBg);
  volArc = lv_arc_create(volBg);
  lv_obj_set_size(volArc, 456, 456);
  lv_obj_center(volArc);
  lv_arc_set_rotation(volArc, 135);
  lv_arc_set_bg_angles(volArc, 0, 270);
  lv_arc_set_range(volArc, 0, 100);
  lv_obj_remove_style(volArc, nullptr, LV_PART_KNOB);
  lv_obj_remove_flag(volArc, LV_OBJ_FLAG_CLICKABLE);
  lv_obj_set_style_arc_width(volArc, 22, LV_PART_MAIN);
  lv_obj_set_style_arc_width(volArc, 22, LV_PART_INDICATOR);
  lv_obj_set_style_arc_color(volArc, lv_color_hex(0x26281f), LV_PART_MAIN);
  lv_obj_set_style_arc_color(volArc, lv_color_hex(LIME), LV_PART_INDICATOR);
  volL = text(volBg, &ant_140, 0xffffff, 300, 0, -14);
  volCap = text(volBg, &bc_22, LIME, 200, 0, 76);
  lv_label_set_text(volCap, "VOLUME");
  lv_obj_add_flag(volBg, LV_OBJ_FLAG_HIDDEN);

  // Pauze/spelen/volgende: limoen rondje.
  iconBg = box(scr, 150, 150, LIME, LV_RADIUS_CIRCLE);
  lv_obj_center(iconBg);
  iconL = text(iconBg, &fa_40, C_BG, 100, 4, 0);
  lv_obj_add_flag(iconBg, LV_OBJ_FLAG_HIDDEN);

  // Meldingen (verbinden, bijwerken, korte fout).
  msgBox = box(scr, 480, 480, C_BG, LV_RADIUS_CIRCLE);
  lv_obj_center(msgBox);
  for (int i = 0; i < 3; i++) {
    lv_obj_t *d = box(msgBox, 12, 12, LIME, LV_RADIUS_CIRCLE);
    lv_obj_align(d, LV_ALIGN_CENTER, (i - 1) * 22, -62);
    lv_obj_set_style_bg_opa(d, i == 0 ? LV_OPA_COVER : i == 1 ? 150 : 70, 0);
  }
  msgH = text(msgBox, &ant_48, 0xffffff, 360, 0, -6, LV_TEXT_ALIGN_CENTER, LV_LABEL_LONG_WRAP);
  msgS = text(msgBox, &bc_22, LIME, 330, 0, 52, LV_TEXT_ALIGN_CENTER, LV_LABEL_LONG_WRAP);
  lv_obj_add_flag(msgBox, LV_OBJ_FLAG_HIDDEN);

  // Terug naar het startscherm (tikken bovenin of omlaag vegen).
  backL = text(scr, &bc_22, C_DIM, 160, 0, -214);
  lv_label_set_text(backL, "\xE2\x80\xB9 TERUG");
}

static void onGesture(lv_event_t *);
static void onClick(lv_event_t *);

static void buildUi() {
  lv_obj_t *scr = lv_screen_active();
  lv_obj_set_style_bg_color(scr, lv_color_hex(C_BG), 0);
  lv_obj_remove_flag(scr, LV_OBJ_FLAG_SCROLLABLE);
  lv_obj_add_event_cb(scr, onGesture, LV_EVENT_GESTURE, nullptr);
  lv_obj_add_event_cb(scr, onClick, LV_EVENT_CLICKED, nullptr);
  buildHome(scr);
  buildMusic(scr);
  buildPick(scr);
  buildWeather(scr);
  buildAgenda(scr);
  buildOverlays(scr);
}

/* ---------- vullen ---------- */

/** Alleen echt nieuwe tekst zetten: anders begint lopende tekst steeds opnieuw. */
static void setText(lv_obj_t *l, const char *t) {
  if (strcmp(lv_label_get_text(l), t)) lv_label_set_text(l, t);
}

static void updateHome() {
  String t = timeKnown() ? hhmm(0) : String("");
  if (wxView.ok) {
    if (t.length()) t += "  \xC2\xB7  ";
    t += String((int)lroundf(wxView.now)) + "\xC2\xB0";
  }
  setText(hTime, t.c_str());
  for (int i = 0; i < 3; i++) {
    bool on = i == homeSel;
    setBg(hTile[i], on ? LIME : C_TILE);
    setColor(hTileIcon[i], on ? C_BG : 0xffffff);
    setColor(hTileText[i], on ? C_BG : 0xffffff);
  }
  if (isPlaying()) {
    setText(hSubA, "NU OP DE WIIM");
    String s = upper(view.artist[0] ? view.artist : view.title);
    setText(hSubB, s.c_str());
  } else {
    setText(hSubA, "");
    setText(hSubB, "");
  }
}

/**
 * Tekst zo groot mogelijk zonder afkappen: eerst f1 (max. n1 regels), dan f2 (n2), anders f3 (n3, uiterste
 * noodgreep: daar pas afkappen). ls = regelafstand-correctie (Anton heeft veel lucht boven en onder).
 */
static void fitText(lv_obj_t *l, const char *t, const lv_font_t *f1, int n1, int ls1, const lv_font_t *f2, int n2, int ls2,
                    const lv_font_t *f3, int n3) {
  const lv_font_t *fs[3] = {f1, f2, f3};
  int ns[3] = {n1, n2, n3}, lss[3] = {ls1, ls2, 0};
  lv_label_set_long_mode(l, LV_LABEL_LONG_WRAP);
  for (int i = 0; i < 3; i++) {
    lv_obj_set_style_text_font(l, fs[i], 0);
    lv_obj_set_style_text_line_space(l, lss[i], 0);
    lv_obj_set_height(l, LV_SIZE_CONTENT);
    lv_label_set_text(l, t);
    lv_obj_update_layout(l);
    int lh = fs[i]->line_height + lss[i];
    int maxH = ns[i] * lh - lss[i] + 4;
    if (lv_obj_get_height(l) <= maxH) return;
    if (i == 2) {
      lv_label_set_long_mode(l, LV_LABEL_LONG_DOT);
      lv_obj_set_height(l, maxH);
    }
  }
}

/** Naam van de zender die de WiiM nu speelt (uit de lijst van de app), anders RADIO of SPOTIFY. */
static String sourceName() {
  if (!strcmp(view.mode, "31")) return "SPOTIFY";
  for (int i = 0; i < pickN; i++) {
    if (picks[i].kind != 'r') continue;
    String r = picks[i].ref, u = view.uri;
    int q = r.indexOf('?');
    if (q > 0) r = r.substring(0, q);
    if (r.length() && u.startsWith(r)) return upper(picks[i].name);
  }
  if (view.station[0]) return upper(view.station);
  return isRadio(view.mode) || String(view.uri).startsWith("http") ? "RADIO" : "";
}

static void updateMusic() {
  String title = view.title, artist = view.artist;
  if (title.isEmpty()) title = view.station[0] ? view.station : isRadio(view.mode) || view.uri[0] ? "Radio" : "BitterFM";
  if (isIdle()) {
    title = "Er speelt niets";
    artist = pickN ? "Veeg omhoog om te kiezen" : "";
  }
  // Alles leesbaar, niets afgekapt (Gijs 8 dec): past het niet groot, dan kleiner en een regel extra.
  // Artiest onderaan vast, titel er direct boven.
  static String shownTitle, shownArtist;
  String up = upper(title.c_str()), ua = upper(artist.c_str());
  if (up != shownTitle || ua != shownArtist) {
    shownTitle = up;
    shownArtist = ua;
    fitText(artistL, ua.c_str(), &bc_40, 1, 0, &bc_30, 2, -4, &bc_22, 3);
    lv_obj_align(artistL, LV_ALIGN_BOTTOM_MID, 0, -62);
    fitText(titleL, up.c_str(), &ant_64, 2, -18, &ant_48, 3, -12, &bc_30, 4);
    lv_obj_align_to(titleL, artistL, LV_ALIGN_OUT_TOP_MID, 0, 0);
  }
  String chip = isIdle() ? String("") : sourceName();
  setText(chipL, chip.c_str());
  setHidden(chipL, chip.isEmpty());
  bool paused = !strcmp(view.state, "pause");
  lv_opa_t opa = paused ? LV_OPA_50 : LV_OPA_COVER;
  if (lv_obj_get_style_opa(artImg, LV_PART_MAIN) != opa) lv_obj_set_style_opa(artImg, opa, 0);
  setHidden(artImg, isIdle() || artShown < 0 || artNone);
  bool prog = view.dur > 0 && !isIdle();
  setHidden(progBg, !prog);
  if (prog) setWidth(progFg, constrain(140 * view.pos / max(1, view.dur), 0, 140));
}

static void updatePick() {
  setHidden(pkEmpty, pickN > 0);
  setHidden(pkBar, pickN == 0);
  setHidden(pkCat, pickN == 0);
  setHidden(pkSel, pickN == 0);
  for (int i = 0; i < 4; i++) setHidden(pkRow[i], pickN == 0);
  if (pickN == 0) {
    String m = "Stuur je zenders vanuit de app:\nInstellingen, Muurknop";
    setText(pkEmpty, m.c_str());
    return;
  }
  pickSel = (pickSel % pickN + pickN) % pickN;
  const int offs[4] = {-2, -1, 1, 2};
  for (int i = 0; i < 4; i++) {
    int j = pickSel + offs[i];
    bool ok = j >= 0 && j < pickN;
    setText(pkRow[i], ok ? upper(picks[j].name).c_str() : "");
  }
  const PickItem &it = picks[pickSel];
  setText(pkCat, it.kind == 'r' ? "RADIO" : it.kind == 'm' ? "BITTERFM" : "SPOTIFY");
  setText(pkSel, upper(it.name).c_str());
}

/** Eerstvolgende afspraak van vandaag met een tijd. */
static String nextAppt() {
  for (int i = 0; i < agView.n; i++) {
    const AgItem &it = agView.it[i];
    if (it.tomorrow) break;
    if (it.t[0] && strcmp(it.t, hhmm(0).c_str()) >= 0) return String(it.t) + "  " + it.title;
  }
  return "";
}

static void updateWeather() {
  static const char *DAYS[] = {"zondag", "maandag", "dinsdag", "woensdag", "donderdag", "vrijdag", "zaterdag"};
  static const char *SHORT[] = {"ZO", "MA", "DI", "WO", "DO", "VR", "ZA"};
  static const char *MONTHS[] = {"januari", "februari", "maart", "april", "mei", "juni", "juli",
                                 "augustus", "september", "oktober", "november", "december"};
  setHidden(wToday, wxPage != 0);
  setHidden(wDays, wxPage != 1);
  time_t t = time(nullptr);
  struct tm tm;
  localtime_r(&t, &tm);
  bool known = timeKnown();
  setText(timeL, known ? hhmm(0).c_str() : "--:--");
  if (known) {
    char b[48];
    snprintf(b, sizeof(b), "%s %d %s", DAYS[tm.tm_wday], tm.tm_mday, MONTHS[tm.tm_mon]);
    setText(dateL, upper(b).c_str());
  }
  static uint32_t wxDrawn = UINT32_MAX;
  if (wxView.ok && wxDrawn != wxSeen) {
    wxDrawn = wxSeen;
    setText(wIcon, wxIcon(wxView.code));
    lv_label_set_text_fmt(wTemp, "%d\xC2\xB0", (int)lroundf(wxView.now));
    String d = upper(weatherText(wxView.code)) + "\n" + String((int)lroundf(wxView.lo)) + "\xC2\xB0 / " +
               String((int)lroundf(wxView.hi)) + "\xC2\xB0  \xC2\xB7  " + String(wxView.rain) + "% REGEN";
    setText(wDesc, d.c_str());
    for (int i = 0; i < 4; i++) {
      setHeight(hBar[i], max(4, wxView.hrain[i] * 34 / 100));
      lv_label_set_text_fmt(hTemp[i], "%d\xC2\xB0", (int)lroundf(wxView.temp[i]));
      lv_label_set_text_fmt(hHour[i], "%02d:00", wxView.hour[i]);
    }
    for (int i = 0; i < 5; i++) {
      setText(dDay[i], SHORT[wxView.dwday[i] % 7]);
      setText(dIcon[i], wxIcon(wxView.dcode[i]));
      setText(dDesc[i], upper(weatherText(wxView.dcode[i])).c_str());
      lv_label_set_text_fmt(dLo[i], "%d\xC2\xB0", (int)lroundf(wxView.dlo[i]));
      lv_label_set_text_fmt(dHi[i], "%d\xC2\xB0", (int)lroundf(wxView.dhi[i]));
    }
  }
  // Pil onderin: wat er speelt, anders de volgende afspraak, anders WiiM-melding.
  String pill = isPlaying() ? upper(view.title) : nextAppt().length() ? upper(nextAppt().c_str()) : String("");
  if (!view.online && view.wifi) pill = view.everOnline ? "WIIM NIET BEREIKBAAR" : "WIIM ZOEKEN";
  setText(pillL, pill.c_str());
  lv_obj_update_layout(pillL);
  setWidth(pillBg, min(258, (int)lv_obj_get_width(pillL) + 28));
  setHidden(pillBg, pill.isEmpty());
}

/** Afspraak van vandaag die al voorbij is? */
static bool agPast(const AgItem &it) {
  if (it.tomorrow || !it.t[0]) return false;
  if (it.e[0]) return strcmp(it.e, hhmm(0).c_str()) <= 0;
  return strcmp(it.t, hhmm(-60).c_str()) < 0;
}

static void updateAgenda() {
  for (int i = 0; i < 6; i++) {
    setText(aTime[i], "");
    setText(aTitle[i], "");
    for (int k = 0; k < 4; k++) setHidden(aDot[i][k], true);
  }
  setText(aHead, "VANDAAG");
  if (agView.state != 1) {
    String m = agView.state == 0 ? String("Koppel de agenda op\nhttp://bitterfm-knop.local\nof http://") + WiFi.localIP().toString()
                                 : String("Agenda niet bereikbaar");
    setText(aMsg, m.c_str());
    return;
  }
  // Rijen opbouwen: komende afspraken van vandaag, dan MORGEN met die van morgen.
  struct Row { const AgItem *it; const char *label; };
  Row rows[24];
  int n = 0;
  bool today = false, morgen = false;
  for (int i = 0; i < agView.n && n < 22; i++) {
    const AgItem &it = agView.it[i];
    if (agPast(it)) continue;
    if (!it.tomorrow) today = true;
    if (it.tomorrow && !morgen) {
      morgen = true;
      if (!today) rows[n++] = {nullptr, "NIETS MEER VANDAAG"};
      rows[n++] = {nullptr, "MORGEN"};
    }
    rows[n++] = {&it, nullptr};
  }
  setText(aMsg, n ? "" : "Niets gepland vandaag en morgen");
  agOffset = constrain(agOffset, 0, max(0, n - 6));
  for (int r = 0; r < 6 && agOffset + r < n; r++) {
    const Row &row = rows[agOffset + r];
    if (!row.it) {
      bool m = !strcmp(row.label, "MORGEN");
      setColor(aTitle[r], m ? LIME : C_DIM);
      setText(aTitle[r], row.label);
      continue;
    }
    setColor(aTitle[r], 0xffffff);
    setText(aTime[r], row.it->t[0] ? row.it->t : "");
    setText(aTitle[r], upper(row.it->title).c_str());
    for (int k = 0; k < row.it->nc; k++) {
      lv_obj_set_style_bg_color(aDot[r][k], lv_color_hex(row.it->col[k]), 0);
      setHidden(aDot[r][k], false);
    }
  }
}

static void showMsg(const char *h, const char *s) {
  setText(msgH, h);
  setText(msgS, s);
  setHidden(msgBox, false);
}

static void render() {
  setHidden(pHome, cur != V_HOME);
  setHidden(pMusic, cur != V_MUSIC);
  setHidden(pPick, cur != V_PICK);
  setHidden(pWeather, cur != V_WEATHER);
  setHidden(pAgenda, cur != V_AGENDA);
  setHidden(backL, cur == V_HOME || cur == V_MUSIC);
  // Muziek: logo bovenin, daar geen terug-label (omlaag vegen of tikken bovenin werkt wel).
  switch (cur) {
    case V_HOME: updateHome(); break;
    case V_MUSIC: updateMusic(); break;
    case V_PICK: updatePick(); break;
    case V_WEATHER: updateWeather(); break;
    case V_AGENDA: updateAgenda(); break;
  }
  // Meldingen die het hele scherm nodig hebben.
  if (updating) showMsg("BIJWERKEN", "EVEN GEDULD");
  else if (!view.wifi) showMsg(WiFi.SSID().length() ? "VERBINDEN" : "WIFI INSTELLEN",
                              WiFi.SSID().length() ? "MET DE WIFI" : "VIA RADIO.GIJSBITTER.NL/KNOP");
  else if (cur == V_MUSIC && !view.online) showMsg(view.everOnline ? "WIIM WEG" : "WIIM ZOEKEN", "EVEN GEDULD");
  else if (toast.length() && millis() - toastAt < 3000) showMsg("OEPS", upper(toast.c_str()).c_str());
  else setHidden(msgBox, true);
}

static void go(View v) {
  cur = v;
  if (v == V_AGENDA) agOffset = 0;
  if (v == V_WEATHER) wxPage = 0;
  render();
}

/* ---------- invoer ---------- */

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

static void showIcon(const char *sym) {
  setText(iconL, sym);
  setHidden(iconBg, false);
  iconShownAt = millis();
}

static void togglePlay() {
  bool playing = !strcmp(view.state, "play") || !strcmp(view.state, "load");
  queueCmd(playing ? "setPlayerCmd:pause" : "setPlayerCmd:resume");
  showIcon(playing ? FA_PAUSE : FA_PLAY);
  strlcpy(view.state, playing ? "pause" : "play", sizeof(view.state));
}

static void openHome(int i) { go(i == 0 ? V_MUSIC : i == 1 ? V_AGENDA : V_WEATHER); }

static void choosePick() {
  if (pickN == 0) return;
  xSemaphoreTake(lock, portMAX_DELAY);
  playReq = picks[pickSel];
  playWanted = true;
  xSemaphoreGive(lock);
  showIcon(FA_PLAY);
  go(V_MUSIC);
}

static void back() { go(cur == V_PICK ? V_MUSIC : V_HOME); }

static void onGesture(lv_event_t *) {
  if (wake()) return;
  lv_dir_t dir = lv_indev_get_gesture_dir(lv_indev_active());
  gestureAt = millis();
  if (dir == LV_DIR_BOTTOM) return back();
  if (cur == V_MUSIC) {
    if (dir == LV_DIR_LEFT) {
      queueCmd("setPlayerCmd:next");
      showIcon(FA_NEXT);
    } else if (dir == LV_DIR_RIGHT) {
      queueCmd("setPlayerCmd:prev");
      showIcon(FA_PREV);
    } else if (dir == LV_DIR_TOP) {
      go(V_PICK);
    }
  } else if (cur == V_HOME && (dir == LV_DIR_LEFT || dir == LV_DIR_RIGHT)) {
    homeSel = (homeSel + (dir == LV_DIR_LEFT ? 1 : 2)) % 3;
    render();
  } else if (cur == V_WEATHER && (dir == LV_DIR_TOP || dir == LV_DIR_LEFT || dir == LV_DIR_RIGHT)) {
    wxPage ^= 1;
    render();
  }
}

static void onClick(lv_event_t *) {
  if (millis() - gestureAt < 400) return;
  if (wake()) return;
  lv_point_t p;
  lv_indev_get_point(lv_indev_active(), &p);
  int x = p.x - 240, y = p.y - 240;
  if (y < -170 && cur != V_HOME) return back();  // bovenin tikken = terug
  switch (cur) {
    case V_HOME:
      if (abs(y) < 70) {
        int i = x < -70 ? 0 : x > 70 ? 2 : 1;
        homeSel = i;
        openHome(i);
      }
      break;
    case V_MUSIC: togglePlay(); break;
    case V_PICK:
      if (y < -50) pickSel--, render();
      else if (y > 60) pickSel++, render();
      else choosePick();
      break;
    case V_WEATHER: wxPage ^= 1; render(); break;
    case V_AGENDA: break;
  }
}

static void showVolume(int v) {
  lv_arc_set_value(volArc, v);
  lv_label_set_text_fmt(volL, "%d", v);
  setHidden(volBg, false);
  volShownAt = millis();
}

static void turn(int clicks) {
  uint32_t now = millis();
  switch (cur) {
    case V_HOME:
      homeSel = ((homeSel + clicks) % 3 + 3) % 3;
      render();
      break;
    case V_PICK:
      pickSel += clicks;
      render();
      break;
    case V_AGENDA:
      agOffset += clicks;
      render();
      break;
    case V_WEATHER:
      wxPage = clicks > 0 ? 1 : 0;
      render();
      break;
    case V_MUSIC:
      if (!view.online) break;
      if (localVol < 0) localVol = view.vol < 0 ? 20 : view.vol;
      localVol = constrain(localVol + clicks * VOL_STEP, 0, 100);
      volTouchedAt = now;
      wantVol = localVol;
      showVolume(localVol);
      break;
  }
}

static void press() {
  switch (cur) {
    case V_HOME: openHome(homeSel); break;
    case V_MUSIC: togglePlay(); break;
    case V_PICK: choosePick(); break;
    case V_WEATHER: wxPage ^= 1; render(); break;
    case V_AGENDA: go(V_HOME); break;
  }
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
  // LVGL tekent in een eigen buffer; flush draait die naar de twee beeldbuffers van het paneel (zie setRotation).
  {
    Preferences rp;
    rp.begin("knop", true);
    setRotation(rp.getInt("rot", 305));
    rp.end();
  }
  srcBuf = (uint16_t *)heap_caps_malloc(480 * 480 * 2, MALLOC_CAP_SPIRAM);
  memset(srcBuf, 0, 480 * 480 * 2);
  lv_display_t *disp = lv_display_create(480, 480);
  lv_display_set_color_format(disp, LV_COLOR_FORMAT_RGB565);
  lv_display_set_buffers(disp, srcBuf, nullptr, 480 * 480 * 2, LV_DISPLAY_RENDER_MODE_DIRECT);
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
  loadPicks();
  web.on("/", HTTP_GET, []() { webPage(nullptr); });
  web.on("/opslaan", HTTP_POST, webSave);
  // Vanuit de BitterFM-app (Instellingen > Muurknop).
  web.on("/info", HTTP_GET, []() { web.send(200, "text/plain", "BitterFM-knop " + String(FW_VERSION) + (spRefresh.length() ? " spotify" : "")); });
  web.on("/zenders/begin", HTTP_GET, []() {
    pendingN = 0;
    web.send(200, "text/plain", "ok");
  });
  web.on("/zenders/add", HTTP_GET, []() {
    if (pendingN < 40) {
      PickItem &it = pendingPicks[pendingN++];
      String k = web.arg("k");
      it.kind = k.length() ? k[0] : 'r';
      strlcpy(it.name, web.arg("n").c_str(), sizeof(it.name));
      strlcpy(it.ref, web.arg("r").c_str(), sizeof(it.ref));
    }
    web.send(200, "text/plain", "ok");
  });
  web.on("/zenders/klaar", HTTP_GET, []() {
    for (int i = 0; i < pendingN; i++) picks[i] = pendingPicks[i];
    pickN = pendingN;
    savePicks();
    picksDirty = true;
    web.send(200, "text/plain", "ok " + String(pickN));
  });
  web.on("/spotify", HTTP_GET, []() {
    xSemaphoreTake(lock, portMAX_DELAY);
    newSpR = web.arg("r");
    newSpC = web.arg("c");
    spDirty = true;
    xSemaphoreGive(lock);
    web.send(200, "text/plain", "ok");
  });
  web.on("/bijwerken", HTTP_POST, []() {
    forceUpdate = true;
    webPage("Zoeken naar een nieuwe versie... Is die er, dan toont het scherm BIJWERKEN en start de knop zo opnieuw. Deze pagina ververst zichzelf over 25 seconden.<meta http-equiv=refresh content='25;url=/'>");
  });
  web.on("/herstart", HTTP_GET, []() {
    web.send(200, "text/plain", "herstart");
    delay(300);
    ESP.restart();
  });
  // Vanuit de app of de link op radio.gijsbitter.nl/knop (gewone link = GET).
  web.on("/bijwerken", HTTP_GET, []() {
    forceUpdate = true;
    if (web.hasArg("app")) web.send(200, "text/plain", "ok " + updStatus);
    else webPage("Zoeken naar een nieuwe versie... Is die er, dan toont het scherm BIJWERKEN en start de knop zo opnieuw. Deze pagina ververst zichzelf over 25 seconden.<meta http-equiv=refresh content='25;url=/'>");
  });
  web.begin();

  xTaskCreatePinnedToCore(netTask, "net", 16384, nullptr, 1, nullptr, 0);
}


void loop() {
  improv::poll();
  web.handleClient();
  uint32_t now = millis();
  if (safeBoot && now < 90000) {  // zie safeBoot: eerst de netwerktaak de kans geven om bij te werken
    delay(5);
    return;
  }

  // Draaiknop: volume, kiezen of bladeren, afhankelijk van het scherm.
  noInterrupts();
  int32_t clicks = encClicks;
  encClicks = 0;
  interrupts();
  if (clicks && !wake()) turn(clicks);

  // Knop indrukken: kort = openen/kiezen/pauze, lang = muziek op pauze en scherm uit.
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
      if (!longDone && now - downAt > 30 && !wake()) press();
    }
  }

  // Nieuwe toestand van de netwerktaak.
  bool wasPlaying = isPlaying();
  if (st.seq != seenSeq && xSemaphoreTake(lock, 0) == pdTRUE) {
    seenSeq = st.seq;
    view = st;
    xSemaphoreGive(lock);
    if (!wasPlaying && !strcmp(view.state, "play") && now - offAt > 4000) offByUser = false;  // elders weer aangezet
    if (now - volTouchedAt > 2500) localVol = view.vol;
    // Muziek begint (ook vanaf de telefoon) en niemand is met de knop bezig: laat zien wat er speelt.
    if (!wasPlaying && isPlaying() && now - lastInput > 20000 && cur != V_MUSIC) cur = V_MUSIC;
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
  static bool noneSeen = false, updSeen = false;
  if (artNone != noneSeen || updating != updSeen) {
    noneSeen = artNone;
    updSeen = updating;
    render();
  }
  if (rotDirty) {  // nieuwe hoek: alles opnieuw tekenen
    rotDirty = false;
    setRotation(pendingRot);
    memset(fb[0], 0, 480 * 480 * 2);
    if (fb[1]) memset(fb[1], 0, 480 * 480 * 2);
    lv_obj_invalidate(lv_screen_active());
  }
  if (picksDirty) {
    picksDirty = false;
    render();
  }
  if (playMsgSeq != msgSeen && xSemaphoreTake(lock, 0) == pdTRUE) {
    msgSeen = playMsgSeq;
    toast = playMsg;
    xSemaphoreGive(lock);
    toastAt = now;
    render();
  }
  if (toastAt && now - toastAt > 3000) {
    toastAt = 0;
    toast = "";
    render();
  }
  if (ag.seq != agSeen && xSemaphoreTake(lock, 0) == pdTRUE) {
    agView = ag;
    agSeen = ag.seq;
    xSemaphoreGive(lock);
    render();
  }
  if (wx.seq != wxSeen && xSemaphoreTake(lock, 0) == pdTRUE) {
    wxView = wx;
    wxSeen = wx.seq;
    xSemaphoreGive(lock);
    render();
  }

  if (volShownAt && now - volShownAt > 1500) {
    volShownAt = 0;
    setHidden(volBg, true);
  }
  if (iconShownAt && now - iconShownAt > 1200) {
    iconShownAt = 0;
    setHidden(iconBg, true);
  }

  // Klok, voortgangsbalk en voorbije afspraken bijwerken.
  static uint32_t lastTick = 0, lastAgTick = 0;
  if ((cur == V_WEATHER || cur == V_HOME) && now - lastTick > 1000) {
    lastTick = now;
    render();
  }
  if (cur == V_AGENDA && now - lastAgTick > 60000) {
    lastAgTick = now;
    render();
  }

  // Twee minuten niets aangeraakt: muziek als er iets speelt, anders klok en weer.
  bool playing = isPlaying();
  if (playing) lastPlayingAt = now;
  if (now - lastInput > 120000 && volShownAt == 0) {
    View want = playing ? V_MUSIC : V_WEATHER;
    if (cur != want || (want == V_WEATHER && wxPage != 0)) go(want);
  }

  // Helderheid: vol bij muziek of aanraken; gedimd als het stil is; 's nachts (23-7 u) uit.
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
  delay(1);  // vaak terugkomen: elk beeldje op tijd, anders hapert de lichtkrant
}
