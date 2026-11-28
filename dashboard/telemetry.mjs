export const BAUD_RATE = 9600;
export const SIGNAL_TIMEOUT = 3000;
export const RETENTION = 24 * 60 * 60 * 1000;
export const METRICS = {
  temperature: { name: 'Temperatura', unit: '°C', color: '#ffca7b', digits: 2, defaultRange: [24, 34] },
  vibration: { name: 'Vibración', unit: 'g', color: '#c4a2ff', digits: 4, defaultRange: [0, 3.2] },
};
export const DEFAULT_RANGES = {
  temperature: { min: 0, max: 32 },
  vibration: { min: 0, max: 3 },
};
let ranges = DEFAULT_RANGES;

export function setRanges(candidate) {
  for (const [key, floor, ceiling] of [['temperature', -55, 125], ['vibration', 0, 1000]]) {
    const { min, max } = candidate?.[key] ?? {};
    if (!Number.isFinite(min) || !Number.isFinite(max) || min < floor || max > ceiling || min >= max) {
      throw new Error(`${METRICS[key].name}: ingresa un mínimo menor que el máximo, entre ${floor} y ${ceiling} ${METRICS[key].unit}.`);
    }
  }
  ranges = candidate;
}

export function metricFor(key) {
  return { ...METRICS[key], ...ranges[key] };
}

export function decodeLine(line) {
  const cleaned = line.trim();
  if (!cleaned) return { kind: 'empty' };
  if (cleaned.startsWith('#')) return { kind: 'log', message: cleaned.slice(1).trim() };
  const [version, ...fields] = cleaned.split(',').map(field => field.trim());
  const number = /^-?\d+(?:\.\d+)?$/;
  const legacy = /^\d{1,3}$/.test(version) && Number(version) <= 255;
  const compact = version === 'TV1';
  if ((!legacy && !compact && version !== 'AC2') || fields.length !== (compact ? 2 : 3)) {
    return { kind: 'invalid' };
  }

  const parse = field => field === '' || (legacy && Number(field) === 0) ? null : Number(field);
  const temperatureField = fields[0];
  const vibrationField = fields.at(-1);
  if (![temperatureField, vibrationField].every(field => (!legacy && field === '') || number.test(field))) {
    return { kind: 'invalid' };
  }
  const temperature = parse(temperatureField);
  const vibration = parse(vibrationField);
  if ((temperature !== null && (temperature <= -55 || temperature >= 125 || temperature === 85))
    || (vibration !== null && (vibration < 0 || vibration > 1000))) {
    return { kind: 'invalid' };
  }
  return { kind: 'sample', values: { temperature, vibration } };
}

export class SerialLines {
  constructor(onLine) {
    this.onLine = onLine;
    this.decoder = new TextDecoder();
    this.partial = '';
    this.skipLine = true;
  }

  push(bytes) {
    const lines = (this.partial + this.decoder.decode(bytes, { stream: true })).split('\n');
    this.partial = lines.pop();
    for (const line of lines) {
      if (!this.skipLine) this.onLine(line);
      this.skipLine = false;
    }
    if (this.partial.length > 4096) {
      this.partial = '';
      this.skipLine = true;
    }
  }
}

export function makeSample(values, timestamp, demo = false) {
  return { ...values, timestamp, demo };
}

const badge = (label, tone = 'neutral') => ({ label, tone });

function readingCondition(sample, key) {
  const value = metricValue(sample, key);
  if (value === null) return badge('Sin lectura');
  const { min, max } = ranges[key];
  if (value < min) return badge('Por debajo del mínimo', 'danger');
  if (value >= max) return badge('En el máximo o por encima', 'danger');
  return badge('Normal', 'good');
}

export function conditions(sample) {
  const thermal = readingCondition(sample, 'temperature');
  const vibration = readingCondition(sample, 'vibration');
  const states = [['Temperatura', thermal], ['Vibración', vibration]];
  const faults = states.filter(([, state]) => state.tone === 'danger');
  let overall = { ...badge('Normal', 'good'), detail: 'Mediciones en rango.' };
  if (faults.length) {
    overall = { ...badge('Alerta', 'danger'),
      detail: faults.map(([label, state]) => `${label} · ${state.label.toLowerCase()}`).join(' / ') };
  } else if (states.some(([, state]) => state.tone === 'neutral')) {
    overall = { ...badge('Por confirmar'), detail: 'Revisa los indicadores de los sensores.' };
  }
  return { thermal, vibration, overall };
}

export function metricValue(sample, key) {
  if (!sample.demo && !sample.pzemFrame && 'alarm' in sample && sample[key] === 0) return null;
  return sample[key] ?? null;
}

export function firstAtOrAfter(samples, time) {
  let low = 0;
  let high = samples.length;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (samples[middle].timestamp < time) low = middle + 1;
    else high = middle;
  }
  return low;
}

export function demoHistoryValues(step) {
  return Object.fromEntries(Object.entries(ranges).map(([key, { min, max }]) => [
    key, min + (max - min) * (0.65 + 0.08 * Math.sin(step / 17)),
  ]));
}

export function demoValues(levels) {
  return Object.fromEntries(Object.entries(ranges).map(([key, { min, max }]) => [
    key, levels[key] === 'alert' ? max : (min + max) / 2,
  ]));
}

export function csvFor(samples) {
  const header = 'recepcion_iso,temperatura_c,vibracion_g,estado_temperatura,estado_vibracion,condicion,origen';
  const lines = samples.map(sample => {
    const { thermal, vibration, overall } = conditions(sample);
    return [
      new Date(sample.timestamp).toISOString(),
      ...Object.entries(METRICS).map(([key, metric]) => metricValue(sample, key)?.toFixed(metric.digits) ?? ''),
      thermal.label, vibration.label, overall.label, sample.demo ? 'demo' : 'esp32',
    ].join(',');
  });
  return [header, ...lines].join('\r\n') + '\r\n';
}
