#pragma once
// Hardware van de Elecrow CrowPanel 2.1" rotary display (ESP32-S3, 480x480).
// Pinnen en opstartvolgorde komen uit Elecrows eigen voorbeeld (example/Arduino/Examples/Lesson02-Rotate/Board21.h).

#include <Arduino.h>
#include <Wire.h>
#include <Arduino_GFX_Library.h>
#include <Adafruit_CST8XX.h>
#include <PCF8574.h>
#include <esp_lcd_panel_rgb.h>
#include <esp_lcd_panel_ops.h>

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

/*
 * Het RGB-paneel zelf, met TWEE beeldbuffers en een seintje bij elk nieuw beeld (vsync). Zo tekent LVGL in de
 * ene buffer terwijl het paneel de andere toont, en wisselen ze precies tussen twee beelden: geen halve beelden
 * en geen ongelijke stapjes in de lichtkrant. Zelfde pinnen en timing als Elecrows voorbeeld (Arduino_GFX, 12 MHz,
 * porches 10/4/20, bounce-buffer 480x20); Arduino_GFX doet alleen nog de ST7701-opstartcommando's via SPI.
 */
static esp_lcd_panel_handle_t lcdPanel = nullptr;
static uint16_t *fb[2] = {nullptr, nullptr};
static SemaphoreHandle_t vsyncSem = nullptr;

static bool IRAM_ATTR onVsync(esp_lcd_panel_handle_t, const esp_lcd_rgb_panel_event_data_t *, void *) {
  BaseType_t woken = pdFALSE;
  xSemaphoreGiveFromISR(vsyncSem, &woken);
  return woken == pdTRUE;
}

inline void panelBegin() {
  vsyncSem = xSemaphoreCreateBinary();
  esp_lcd_rgb_panel_config_t c = {};
  c.clk_src = LCD_CLK_SRC_DEFAULT;
  c.timings.pclk_hz = 12000000;
  c.timings.h_res = SCREEN_W;
  c.timings.v_res = SCREEN_H;
  c.timings.hsync_pulse_width = 4;
  c.timings.hsync_back_porch = 20;
  c.timings.hsync_front_porch = 10;
  c.timings.vsync_pulse_width = 4;
  c.timings.vsync_back_porch = 20;
  c.timings.vsync_front_porch = 10;
  c.timings.flags.hsync_idle_low = 0;  // polariteit 1, zoals bij Arduino_GFX
  c.timings.flags.vsync_idle_low = 0;
  c.data_width = 16;
  c.bits_per_pixel = 16;
  c.num_fbs = 2;
  c.bounce_buffer_size_px = 480 * 20;
  c.sram_trans_align = 8;
  c.psram_trans_align = 64;
  c.hsync_gpio_num = 15;
  c.vsync_gpio_num = 7;
  c.de_gpio_num = 40;
  c.pclk_gpio_num = 41;
  c.disp_gpio_num = GPIO_NUM_NC;
  // Rood en blauw omgedraaid t.o.v. Elecrows pinnamen: zo kwam limoen (#c8fa0a) als turkoois op het scherm (Gijs 7 dec).
  const int pins[16] = {46, 3, 8, 18, 17,           // bits 0-4
                        14, 13, 12, 11, 10, 9,      // G0-G5
                        5, 45, 48, 47, 21};         // bits 11-15
  for (int i = 0; i < 16; i++) c.data_gpio_nums[i] = pins[i];
  c.flags.disp_active_low = true;
  c.flags.fb_in_psram = true;
  // Nooit laten vastlopen (dan kan hij zichzelf ook niet meer bijwerken): lukt het niet met twee buffers, dan met één.
  if (esp_lcd_new_rgb_panel(&c, &lcdPanel) != ESP_OK) {
    c.num_fbs = 1;
    esp_lcd_new_rgb_panel(&c, &lcdPanel);
  }
  esp_lcd_rgb_panel_event_callbacks_t cb = {};
  cb.on_vsync = onVsync;
  esp_lcd_rgb_panel_register_event_callbacks(lcdPanel, &cb, nullptr);
  esp_lcd_panel_reset(lcdPanel);
  esp_lcd_panel_init(lcdPanel);
  void *a = nullptr, *b = nullptr;
  if (c.num_fbs == 2) esp_lcd_rgb_panel_get_frame_buffer(lcdPanel, 2, &a, &b);
  else esp_lcd_rgb_panel_get_frame_buffer(lcdPanel, 1, &a);
  fb[0] = (uint16_t *)a;
  fb[1] = (uint16_t *)b;
  for (int i = 0; i < 2; i++)
    if (fb[i]) memset(fb[i], 0, SCREEN_W * SCREEN_H * 2);
}

/** Deze buffer laten tonen vanaf het volgende beeld, en wachten tot dat beeld begint. */
inline void panelShow(uint16_t *buf) {
  xSemaphoreTake(vsyncSem, 0);  // oud seintje weg
  esp_lcd_panel_draw_bitmap(lcdPanel, 0, 0, SCREEN_W, SCREEN_H, buf);
  xSemaphoreTake(vsyncSem, pdMS_TO_TICKS(50));
}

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

  // ST7701 opstarten via SPI (zoals Arduino_RGB_Display::begin), daarna het RGB-paneel met twee buffers.
  bus->begin();
  bus->sendCommand(0x01);  // software-reset
  delay(120);
  bus->batchOperation((uint8_t *)st7701_type5_init_operations, sizeof(st7701_type5_init_operations));
  panelBegin();
  bus->beginWrite();
  bus->writeCommand(0x36);
  bus->write(0x08);
  bus->endWrite();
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
