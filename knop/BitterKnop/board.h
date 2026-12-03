#pragma once
// Hardware van de Elecrow CrowPanel 2.1" rotary display (ESP32-S3, 480x480).
// Pinnen en opstartvolgorde komen uit Elecrows eigen voorbeeld (example/Arduino/Examples/Lesson02-Rotate/Board21.h).

#include <Arduino.h>
#include <Wire.h>
#include <Arduino_GFX_Library.h>
#include <Adafruit_CST8XX.h>
#include <PCF8574.h>

static constexpr uint16_t SCREEN_W = 480;
static constexpr uint16_t SCREEN_H = 480;
static constexpr int I2C_SDA = 38;
static constexpr int I2C_SCL = 39;
static constexpr int BACKLIGHT_PIN = 6;
static constexpr int LED_PIN = 43;
static constexpr int ENC_A = 42;  // GPIO32..48 -> GPIO_IN1_REG bit (pin-32)
static constexpr int ENC_B = 4;   // GPIO0..31  -> GPIO_IN_REG bit pin
static constexpr int TOUCH_ADDR = 0x15;

static PCF8574 pcf(0x21);  // P0 touch-reset, P2 touch-int, P3 scherm-voeding, P4 scherm-reset, P5 knop (laag = ingedrukt)
static Adafruit_CST8XX touch;
static Arduino_DataBus *bus = new Arduino_SWSPI(GFX_NOT_DEFINED, 16, 2, 1, GFX_NOT_DEFINED);
static Arduino_ESP32RGBPanel *rgb = new Arduino_ESP32RGBPanel(
  40, 7, 15, 41, 46, 3, 8, 18, 17, 14, 13, 12, 11, 10, 9,
  5, 45, 48, 47, 21, 1, 10, 4, 20, 1, 10, 4, 20, 0, 12000000,
  false, 0, 0, 480 * 20);
static Arduino_RGB_Display *gfx = new Arduino_RGB_Display(
  SCREEN_W, SCREEN_H, rgb, 0, true, bus, GFX_NOT_DEFINED,
  st7701_type5_init_operations, sizeof(st7701_type5_init_operations));

inline void boardBegin() {
  Wire.begin(I2C_SDA, I2C_SCL);
  pcf.pinMode(P0, OUTPUT);
  pcf.pinMode(P2, OUTPUT);
  pcf.pinMode(P3, OUTPUT);
  pcf.pinMode(P4, OUTPUT);
  pcf.pinMode(P5, INPUT_PULLUP);
  pcf.begin();

  pcf.digitalWrite(P3, HIGH);
  delay(50);
  pcf.digitalWrite(P4, LOW);
  delay(100);
  pcf.digitalWrite(P4, HIGH);
  delay(100);
  pcf.digitalWrite(P0, LOW);
  delay(100);
  pcf.digitalWrite(P0, HIGH);
  delay(100);
  pcf.digitalWrite(P2, HIGH);

  ledcAttach(BACKLIGHT_PIN, 5000, 8);
  ledcWrite(BACKLIGHT_PIN, 0);
  pinMode(LED_PIN, OUTPUT);
  digitalWrite(LED_PIN, LOW);

  gfx->begin();
  bus->beginWrite();
  bus->writeCommand(0x36);
  bus->write(0x08);
  bus->endWrite();
  gfx->fillScreen(0x0000);
  touch.begin(&Wire, TOUCH_ADDR);
}

inline bool boardTouch(uint16_t &x, uint16_t &y) {
  if (!touch.touched()) return false;
  CST_TS_Point p = touch.getPoint(0);
  x = constrain(p.x, 0, SCREEN_W - 1);
  y = constrain(p.y, 0, SCREEN_H - 1);
  return true;
}

/** Knop ingedrukt? (P5, actief laag; true = latch opnieuw uitlezen) */
inline bool boardButton() { return pcf.digitalRead(P5, true) == LOW; }

inline void boardBacklight(uint8_t v) { ledcWrite(BACKLIGHT_PIN, v); }
