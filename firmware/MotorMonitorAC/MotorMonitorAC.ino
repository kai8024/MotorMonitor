#include <Arduino.h>
#include <Wire.h>
#include <LiquidCrystal_I2C.h>
#include <OneWire.h>
#include <DallasTemperature.h>
#include <MPU9250_asukiaaa.h>
#include <math.h>

// Pin assignments from the sketch confirmed by the person who wired the assembly.
constexpr int TEMP_PIN = 4;
constexpr int SDA_PIN = 21;
constexpr int SCL_PIN = 22;
constexpr uint8_t LCD_ADDRESS = 0x27;
constexpr uint8_t MPU_ADDRESS = 0x68;
constexpr unsigned long READING_INTERVAL_MS = 500;
constexpr unsigned long LCD_INTERVAL_MS = 2000;

LiquidCrystal_I2C lcd(LCD_ADDRESS, 16, 2);
OneWire oneWire(TEMP_PIN);
DallasTemperature ds18b20(&oneWire);
MPU9250_asukiaaa mpu;

float temperature = NAN;
float vibration = NAN;
bool mpuAvailable = false;
unsigned long lastReading = 0;
unsigned long lastLcdUpdate = 0;
uint8_t screen = 0;

bool startAccelerometer() {
  Wire.beginTransmission(MPU_ADDRESS);
  if (Wire.endTransmission() != 0) return false;

  mpu.setWire(&Wire);
  mpu.beginAccel();
  delay(200);
  return mpu.accelUpdate() == 0;
}

float readVibration() {
  if (!mpuAvailable) return NAN;

  constexpr int samples = 60;
  float sum = 0;
  float sumSquares = 0;
  for (int i = 0; i < samples; i++) {
    if (mpu.accelUpdate() != 0) return NAN;
    const float x = mpu.accelX();
    const float y = mpu.accelY();
    const float z = mpu.accelZ();
    const float magnitude = sqrtf(x * x + y * y + z * z);
    sum += magnitude;
    sumSquares += magnitude * magnitude;
    delay(4);
  }
  const float mean = sum / samples;
  return sqrtf(fmaxf(0, sumSquares / samples - mean * mean));
}

void readSensors() {
  const float reading = ds18b20.getTempCByIndex(0);
  temperature = reading > -55 && reading < 125 && reading != 85 ? reading : NAN;
  ds18b20.requestTemperatures();
  vibration = readVibration();
}

void printField(float value, uint8_t decimals) {
  Serial.print(',');
  if (isfinite(value)) Serial.print(value, decimals);
}

void sendTelemetry() {
  Serial.print("TV1");
  printField(temperature, 2);
  printField(vibration, 4);
  Serial.println();
}

void showReading(const char* label, float value, uint8_t decimals, const char* unit) {
  lcd.print(label);
  if (isfinite(value)) {
    lcd.print(value, decimals);
    lcd.print(unit);
  } else {
    lcd.print("SIN DATOS");
  }
}

void updateLcd() {
  lcd.clear();
  lcd.setCursor(0, 0);
  lcd.print("MOTOR 110 V CA");
  lcd.setCursor(0, 1);
  switch (screen) {
    case 0:
      showReading("T: ", temperature, 2, " C");
      break;
    case 1:
      showReading("VIB: ", vibration, 3, " g");
      break;
  }
}

void setup() {
  Serial.begin(9600);
  Wire.begin(SDA_PIN, SCL_PIN, 100000);
  lcd.init();
  lcd.backlight();
  lcd.print("MOTOR 110 V CA");
  lcd.setCursor(0, 1);
  lcd.print("INICIANDO");

  ds18b20.begin();
  ds18b20.setResolution(10);
  ds18b20.setWaitForConversion(false);
  ds18b20.requestTemperatures();

  mpuAvailable = startAccelerometer();
  if (!mpuAvailable) Serial.println("# ERROR AL INICIAR MPU9250");
  delay(250);
  Serial.println("# MOTOR MONITOR INICIADO");
}

void loop() {
  const unsigned long now = millis();
  if (now - lastReading >= READING_INTERVAL_MS) {
    lastReading = now;
    readSensors();
    sendTelemetry();
  }

  if (now - lastLcdUpdate >= LCD_INTERVAL_MS) {
    lastLcdUpdate = now;
    updateLcd();
    screen = (screen + 1) % 2;
  }
}
