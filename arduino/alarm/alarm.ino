// Alarm: two LEDs and a buzzer, controlled over USB serial (9600 baud).
// One command per line:
//   OK     green LED
//   ALERT  red LED, beeps for 3 s
//   STOP   buzzer off, the red LED stays on
//   PING   answers PONG
// Replies: READY, ACK:<command>, PONG, ERR

const int GREEN_LED = 8;
const int RED_LED = 9;
const int BUZZER = 10;

const unsigned long BEEP_MS = 300;      // ms
const unsigned long ALARM_MS = 3000;  // ms, then the buzzer stops
const unsigned int FREQUENCY = 2000;      // Hz
const byte MAX_LENGTH = 16;

char message[MAX_LENGTH];
byte length = 0;
bool tooLong = false;

bool soundOn = false;
bool beeping = false;
unsigned long lastBeep = 0;
unsigned long alarmStart = 0;

void startBeep() {
  tone(BUZZER, FREQUENCY);
  beeping = true;
  lastBeep = millis();
}

void stopSound() {
  soundOn = false;
  beeping = false;
  noTone(BUZZER);
}

void showNormal() {
  digitalWrite(GREEN_LED, HIGH);
  digitalWrite(RED_LED, LOW);
  stopSound();
}

void showAlert() {
  digitalWrite(GREEN_LED, LOW);
  digitalWrite(RED_LED, HIGH);
  soundOn = true;
  alarmStart = millis();
  startBeep();
}

void handleCommand(const char *cmd) {
  if (strcmp(cmd, "OK") == 0) {
    showNormal();
    Serial.println("ACK:OK");
  } else if (strcmp(cmd, "ALERT") == 0) {
    showAlert();
    Serial.println("ACK:ALERT");
  } else if (strcmp(cmd, "STOP") == 0) {
    stopSound();
    Serial.println("ACK:STOP");
  } else if (strcmp(cmd, "PING") == 0) {
    Serial.println("PONG");
  } else {
    Serial.println("ERR");
  }
}

// Reads one line without blocking the loop
void readSerial() {
  while (Serial.available() > 0) {
    char c = Serial.read();
    if (c == '\r') continue;
    if (c == '\n') {
      message[length] = '\0';
      if (tooLong) {
        Serial.println("ERR");
      } else if (length > 0) {
        handleCommand(message);
      }
      length = 0;
      tooLong = false;
    } else if (length < MAX_LENGTH - 1) {
      message[length++] = c;
    } else {
      tooLong = true;
    }
  }
}

// Uses millis() instead of delay(), so STOP is read right away
void updateBuzzer() {
  if (!soundOn) return;
  if (millis() - alarmStart >= ALARM_MS) {
    stopSound();  // the red LED stays on
    return;
  }
  if (millis() - lastBeep >= BEEP_MS) {
    if (beeping) {
      noTone(BUZZER);
      beeping = false;
      lastBeep = millis();
    } else {
      startBeep();
    }
  }
}

void setup() {
  pinMode(GREEN_LED, OUTPUT);
  pinMode(RED_LED, OUTPUT);
  pinMode(BUZZER, OUTPUT);
  Serial.begin(9600);
  showNormal();
  Serial.println("READY");
}

void loop() {
  readSerial();
  updateBuzzer();
}
