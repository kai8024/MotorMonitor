const levels = new Set(['warning', 'danger']);
const readings = new Intl.NumberFormat('es-CO', { maximumFractionDigits: 4 });
const asReading = (value, unit) => value === null ? 'Sin lectura' : `${readings.format(value)} ${unit}`;

export function sensorAlerts(sample, snapshot) {
  const { thermal, vibration } = snapshot;
  return [
    { key: 'temperature', label: 'Temperatura', tone: thermal.tone, reading: asReading(sample.temperature, '°C') },
    { key: 'vibration', label: 'Vibración', tone: vibration.tone, reading: asReading(sample.vibration, 'g') },
  ];
}

export class AlertLog {
  constructor(source) {
    this.source = source;
    this.active = new Map();
    this.events = [];
  }

  update(states, timestamp) {
    const events = [];
    for (const state of states) {
      const previous = this.active.get(state.key);
      const alert = levels.has(state.tone);
      if (alert) {
        if (state.tone !== previous) events.push(state);
        this.active.set(state.key, state.tone);
      } else if (state.tone !== 'neutral') {
        if (previous) events.push({ ...state, tone: 'good' });
        this.active.delete(state.key);
      }
    }
    if (events.length) {
      const recorded = events.map(event => ({ ...event, timestamp, source: this.source }));
      this.events = [
        ...recorded,
        ...this.events,
      ].slice(0, 50);
      return recorded;
    }
    return [];
  }
}

export function alertLabel(tone) {
  return { good: 'Restablecido', warning: 'Advertencia', danger: 'Alerta' }[tone];
}

