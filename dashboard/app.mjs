import { HistoryChart } from './chart.mjs';
import { openHistory } from './storage.mjs';
import { AlertLog, alertLabel, sensorAlerts } from './alerts.mjs';
import { TelegramNotifier } from './telegram.mjs';
import {
  BAUD_RATE, SIGNAL_TIMEOUT, RETENTION, METRICS, DEFAULT_RANGES, SerialLines, conditions, csvFor,
  decodeLine, demoHistoryValues, demoValues, firstAtOrAfter, makeSample, metricFor, metricValue, setRanges,
} from './telemetry.mjs';

const el = id => document.getElementById(id);
const dateTime = new Intl.DateTimeFormat('es-CO', {
  day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit',
  second: '2-digit', hourCycle: 'h23',
});
const numberFormats = [0, 1, 2, 3, 4].map(digits => new Intl.NumberFormat('es-CO', {
  minimumFractionDigits: digits, maximumFractionDigits: digits,
}));
const format = (value, digits) => value == null ? '—' : numberFormats[digits].format(value);
const noData = { label: 'Sin datos', tone: 'neutral' };
const chart = new HistoryChart(el('chart'), el('chart-empty'), el('chart-tooltip'));
const chartCards = new Map();
const state = {
  source: 'serial', mode: 'idle', serial: [], demo: [], selected: 'temperature',
  session: null, storage: null, storageWarning: '', portMessage: '', firmwareWarnings: new Map(),
  started: false, demoLevels: {},
};
const alertLogs = { demo: new AlertLog('demo'), serial: new AlertLog('serial') };
let intervalSamples = [];
let renderPending = false;
let renderedEvents;
let telegramReady = false;
let testInProgress = false;
const telegram = new TelegramNotifier((status, tone, message) => {
  if (status === 'ready' || status === 'accepted') telegramReady = true;
  if (['unconfigured', 'invalid_config', 'unavailable'].includes(status)) telegramReady = false;
  el('telegram-status').dataset.tone = tone;
  setText('telegram-status-detail', message);
  updateTelegramTest();
});

function updateTelegramTest() {
  const button = el('telegram-test');
  button.hidden = state.source !== 'demo' || !telegramReady;
  button.disabled = testInProgress;
}

function setText(id, value) {
  const node = el(id);
  if (node.textContent !== value) node.textContent = value;
}

function setBadge(node, condition) {
  node.dataset.tone = condition.tone;
  if (node.textContent !== condition.label) node.textContent = condition.label;
}

function updateConnection() {
  const { session, source, mode } = state;
  let label = 'Desconectado';
  let tone = 'neutral';
  let notice = 'Conecta la placa por USB para recibir lecturas del ESP32.';
  if (state.serial.length) notice = 'Viendo lecturas guardadas del ESP32 en este navegador.';
  if (source === 'demo') {
    label = 'Simulación';
    tone = 'demo';
    notice = 'Modo demostración. Las lecturas son simuladas.';
  }
  if (mode === 'opening') {
    label = 'Abriendo puerto';
    tone = 'warning';
  }
  if (mode === 'closing') {
    label = 'Cerrando puerto';
    tone = 'warning';
  }
  if (mode === 'connected') {
    label = 'USB conectado';
    tone = 'good';
    notice = 'Recibiendo telemetría del ESP32 por USB serial a 9600 baudios.';
    if (!session.last) {
      label = Date.now() - session.openedAt >= SIGNAL_TIMEOUT ? 'Sin datos nuevos' : 'Esperando datos';
      tone = 'warning';
      notice = 'Puerto abierto. Esperando una trama válida del ESP32.';
    } else if (Date.now() - session.last.timestamp >= SIGNAL_TIMEOUT) {
      label = 'Sin datos nuevos';
      tone = 'warning';
      notice = 'El puerto sigue abierto. Última trama recibida hace 3 segundos o más.';
    }
  }
  if (!state.started) label = 'Cargando';
  setText('connection-label', label);
  el('connection').dataset.tone = tone;
  el('notice').dataset.source = source;
  setText('notice-text', notice);
  const firmwareFeedback = source === 'serial' ? [...state.firmwareWarnings.values()] : [];
  const feedback = [state.portMessage, ...firmwareFeedback, state.storageWarning].filter(Boolean).join(' ');
  el('feedback').hidden = !feedback;
  setText('feedback', feedback);
  const busy = !state.started || mode === 'opening' || mode === 'closing';
  el('demo-button').disabled = busy;
  setText('demo-button', source === 'demo' ? 'Ver datos ESP32' : 'Modo demo');
  el('serial-button').disabled = busy;
  setText('serial-label', mode === 'connected' || mode === 'closing' ? 'Desconectar' : 'Conectar ESP32');
}

function updateSnapshot(sample, active) {
  const snapshot = sample ? conditions(sample) : null;
  setText('last-reading', sample ? dateTime.format(sample.timestamp) : '—');
  for (const key of Object.keys(METRICS)) {
    const value = sample ? metricValue(sample, key) : null;
    setText(key + '-value', format(value, METRICS[key].digits));
  }
  const badgeState = condition => active ? condition : { label: 'Última lectura', tone: 'neutral' };
  for (const [key, conditionKey, panelId] of [
    ['temperature', 'thermal', 'thermal-state'],
    ['vibration', 'vibration', 'vibration-state'],
  ]) {
    const condition = snapshot ? snapshot[conditionKey] : noData;
    setBadge(el(key + '-badge'), condition);
    setBadge(el(panelId), snapshot ? badgeState(condition) : noData);
  }
  let overall = { ...noData, detail: 'Esperando mediciones.' };
  if (active && snapshot) overall = snapshot.overall;
  else if (state.mode === 'connected') overall = { label: 'Sin señal reciente', tone: 'warning', detail: 'Esperando una nueva trama del ESP32.' };
  else if (snapshot) overall = { label: 'Sin conexión', tone: 'neutral', detail: 'Las tarjetas muestran la última muestra guardada.' };
  setBadge(el('overall-label'), overall);
  el('overall').dataset.tone = overall.tone;
  setText('overall-detail', overall.detail);
}

function updateAlerts() {
  const { events } = alertLogs[state.source];
  if (renderedEvents === events) return;
  renderedEvents = events;
  const source = state.source === 'demo' ? 'Simulación' : 'ESP32';
  setText('alerts-source', `${source} · Cambios de estado durante esta sesión`);
  el('alerts-empty').hidden = events.length > 0;
  const rows = events.slice(0, 5).map(event => {
    const row = document.createElement('li');
    const description = document.createElement('strong');
    description.textContent = `${event.label} · ${event.reading}`;
    const time = document.createElement('time');
    time.dateTime = new Date(event.timestamp).toISOString();
    time.textContent = dateTime.format(event.timestamp);
    const badge = document.createElement('span');
    badge.className = 'badge';
    setBadge(badge, { label: alertLabel(event.tone), tone: event.tone });
    row.append(description, time, badge);
    return row;
  });
  el('alert-list').replaceChildren(...rows);
  const latest = events[0];
  setText('alert-announcement', latest ? `${alertLabel(latest.tone)} · ${latest.label} · ${latest.reading}` : '');
}

function updateRecords(samples) {
  const rows = samples.slice(-6).reverse().map(sample => {
    const tr = document.createElement('tr');
    const overview = conditions(sample).overall;
    const date = new Date(sample.timestamp);
    const values = [
      dateTime.format(date),
      ...Object.entries(METRICS).map(([key, metric]) => format(metricValue(sample, key), metric.digits)),
    ];
    values.forEach((value, index) => {
      const td = tr.insertCell();
      td.textContent = value;
      if (index === 0) td.title = date.toISOString();
    });
    const label = document.createElement('span');
    label.className = 'badge';
    setBadge(label, overview);
    tr.insertCell().append(label);
    return tr;
  });
  if (!rows.length) {
    const row = document.createElement('tr');
    const cell = row.insertCell();
    cell.colSpan = 4;
    cell.textContent = 'Todavía no hay lecturas en este intervalo.';
    rows.push(row);
  }
  el('records-body').replaceChildren(...rows);
}

function buildChartCards() {
  const target = el('all-charts');
  for (const [key, metric] of Object.entries(METRICS)) {
    const panel = document.createElement('section');
    panel.className = 'chart-card';
    panel.dataset.chart = key;
    const heading = document.createElement('h3');
    const swatch = document.createElement('span');
    swatch.className = 'legend-line';
    swatch.setAttribute('aria-hidden', 'true');
    swatch.style.setProperty('--legend', metric.color);
    heading.append(swatch, `${metric.name} (${metric.unit})`);

    const area = document.createElement('div');
    area.className = 'chart-area';
    const canvas = document.createElement('canvas');
    canvas.setAttribute('role', 'img');
    const empty = document.createElement('div');
    empty.className = 'chart-empty';
    empty.hidden = true;
    const tooltip = document.createElement('div');
    tooltip.className = 'chart-tooltip';
    tooltip.hidden = true;
    area.append(canvas, empty, tooltip);

    const foot = document.createElement('div');
    foot.className = 'chart-foot';
    const threshold = document.createElement('span');
    threshold.className = 'legend threshold';
    const line = document.createElement('span');
    line.className = 'legend-line';
    const thresholdLabel = document.createElement('span');
    threshold.append(line, thresholdLabel);
    const stats = document.createElement('span');
    stats.className = 'range-stats';
    foot.append(threshold, stats);

    panel.append(heading, area, foot);
    target.append(panel);
    chartCards.set(key, { chart: new HistoryChart(canvas, empty, tooltip), thresholdLabel, stats });
  }
}

function describeChart(plot, key, thresholdLabel, stats) {
  const metric = metricFor(key);
  thresholdLabel.textContent = `Mín. ${format(metric.min, metric.digits)} · Máx. ${format(metric.max, metric.digits)} ${metric.unit}`;
  const { min, max } = plot;
  stats.textContent = min === Infinity ? '—' : `Mín. ${format(min, metric.digits)} · Máx. ${format(max, metric.digits)} ${metric.unit}`;
}

function renderCharts(start, end, demo) {
  const all = state.selected === 'all';
  el('monitor-workspace').dataset.chartView = all ? 'all' : 'single';
  el('all-charts').hidden = !all;
  el('single-chart').hidden = all;
  if (all) {
    for (const [key, card] of chartCards) {
      const plot = card.chart.draw(intervalSamples, key, start, end, demo);
      describeChart(plot, key, card.thresholdLabel, card.stats);
    }
    return;
  }
  const key = state.selected;
  const metric = metricFor(key);
  setText('legend-label', `${metric.name} (${metric.unit})`);
  el('chart-legend').style.setProperty('--legend', metric.color);
  const plot = chart.draw(intervalSamples, key, start, end, demo);
  describeChart(plot, key, el('threshold-label'), el('range-stats'));
}

function render() {
  renderPending = false;
  updateConnection();
  const demo = state.source === 'demo';
  el('demo-scenarios').hidden = !demo;
  for (const key of Object.keys(METRICS)) {
    const { min, max, digits, unit } = metricFor(key);
    setText(key + '-rule', `Alerta < ${format(min, digits)} o ≥ ${format(max, digits)} ${unit}`);
  }
  const data = demo ? state.demo : state.serial;
  const latest = data.at(-1);
  const now = Date.now();
  const liveSample = state.session?.last;
  updateSnapshot(latest, demo || (state.mode === 'connected' && liveSample && now - liveSample.timestamp < SIGNAL_TIMEOUT));
  const end = state.mode === 'connected' || demo ? Math.max(now, latest?.timestamp ?? 0) : latest?.timestamp ?? now;
  const start = end - Number(el('range').value);
  intervalSamples = data.slice(firstAtOrAfter(data, start));
  renderCharts(start, end, demo);
  setText('history-caption', `${demo ? 'Simulación' : 'ESP32'} · ${format(intervalSamples.length, 0)} muestras en el intervalo`);
  updateRecords(intervalSamples);
  updateAlerts();
  updateTelegramTest();
  el('export-button').disabled = intervalSamples.length === 0;
}

function requestRender() {
  if (!renderPending) {
    renderPending = true;
    requestAnimationFrame(render);
  }
}

function recordAlerts(source, states, sample, timestamp) {
  const log = alertLogs[source];
  const events = log.update(states, timestamp);
  telegram.forward(source, events, log.active, sample);
}

function appendDemo(timestamp) {
  const sample = makeSample(demoValues(state.demoLevels), timestamp, true);
  state.demo.push(sample);
  recordAlerts('demo', sensorAlerts(sample, conditions(sample)), sample, timestamp);
}

function refreshDemoControls() {
  for (const button of el('scenario-controls').querySelectorAll('button')) {
    const level = state.demoLevels[button.dataset.signal] ?? 'normal';
    button.setAttribute('aria-pressed', String(level === button.dataset.level));
  }
}

function applyDemoLevels(levels) {
  if (state.source !== 'demo') return;
  state.demoLevels = levels;
  refreshDemoControls();
  appendDemo(Date.now());
  requestRender();
}

function buildDemoControls() {
  const controls = el('scenario-controls');
  const levels = [
    ['normal', 'Normal', 'good'], ['alert', 'Alerta', 'danger'],
  ];
  for (const signal of Object.keys(METRICS)) {
    const metric = METRICS[signal];
    const group = document.createElement('fieldset');
    group.className = 'scenario-group';
    const legend = document.createElement('legend');
    legend.textContent = metric.name;
    const buttons = document.createElement('div');
    buttons.className = 'scenario-buttons';
    for (const [level, label, tone] of levels) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'scenario-button';
      Object.assign(button.dataset, { signal, level, tone });
      const name = document.createElement('span');
      name.textContent = label;
      button.append(name);
      button.addEventListener('click', () => {
        if (state.source !== 'demo') return;
        applyDemoLevels({ ...state.demoLevels, [signal]: level });
        if (state.selected !== 'all') selectMetric(signal);
      });
      buttons.append(button);
    }
    group.append(legend, buttons);
    controls.append(group);
  }
  refreshDemoControls();
}

function startDemo() {
  state.demoLevels = {};
  alertLogs.demo = new AlertLog('demo');
  refreshDemoControls();
  const now = Date.now();
  state.demo = Array.from({ length: 119 }, (_, index) =>
    makeSample(demoHistoryValues(index), now - (119 - index) * 500, true));
  appendDemo(now);
  state.source = 'demo';
}

function signalEvent(tone, reading, timestamp) {
  recordAlerts('serial', [{ key: 'signal', label: 'Señal USB', tone, reading }], state.session?.last ?? null, timestamp);
}

function onSerialLine(line, session) {
  if (session.closing) return;
  const frame = decodeLine(line);
  if (frame.kind === 'log') {
    if (frame.message.startsWith('ERROR')) {
      state.firmwareWarnings.set(frame.message, `Aviso del ESP32: ${frame.message}.`);
      requestRender();
    } else if (frame.message === 'MOTOR MONITOR INICIADO') {
      requestRender();
    }
    return;
  }
  if (frame.kind !== 'sample') return;
  const timestamp = Math.max(Date.now(), state.serial.at(-1)?.timestamp ?? 0);
  const sample = makeSample(frame.values, timestamp);
  session.last = sample;
  state.serial.push(sample);
  signalEvent('good', 'Trama válida recibida', timestamp);
  recordAlerts('serial', sensorAlerts(sample, conditions(sample)), sample, timestamp);
  const cutoff = firstAtOrAfter(state.serial, timestamp - RETENTION);
  if (cutoff) state.serial.splice(0, cutoff);
  state.storage?.append(sample).catch(() => {
    state.storage = null;
    state.storageWarning = 'No se pudo guardar el historial. Puedes exportar las lecturas de la sesión.';
    requestRender();
  });
  requestRender();
}

async function readSerial(session) {
  const lines = new SerialLines(line => onSerialLine(line, session));
  try {
    session.reader = session.port.readable.getReader();
    while (!session.closing) {
      const { value, done } = await session.reader.read();
      if (done) break;
      lines.push(value);
    }
    if (!session.closing) state.portMessage = 'Se interrumpió la lectura del USB. Conecta de nuevo el ESP32.';
  } catch {
    if (!session.closing) state.portMessage = 'Se perdió el puerto serial. Revisa el cable y vuelve a conectar.';
  } finally {
    if (!session.closing) signalEvent('warning', 'Lectura USB interrumpida', Date.now());
    session.reader?.releaseLock();
    try {
      await session.port.close();
    } catch {
      if (session.port.connected) state.portMessage = 'El puerto no se cerró correctamente. Desconecta y vuelve a conectar el cable USB.';
    }
    state.session = null;
    state.mode = 'idle';
    requestRender();
  }
}

async function disconnect() {
  const session = state.session;
  if (!session) return;
  session.closing = true;
  state.mode = 'closing';
  requestRender();
  await session.reader?.cancel().catch(() => {});
  await session.task;
}

el('serial-button').addEventListener('click', async () => {
  if (state.mode === 'connected') {
    await disconnect();
    return;
  }
  if (state.mode !== 'idle') return;
  if (!navigator.serial) {
    state.portMessage = 'Abre este panel en Google Chrome o Microsoft Edge de escritorio, por HTTPS o localhost, para usar el puerto serial.';
    requestRender();
    return;
  }
  state.mode = 'opening';
  state.portMessage = '';
  requestRender();
  let port;
  try {
    port = await navigator.serial.requestPort();
    await port.open({ baudRate: BAUD_RATE, dataBits: 8, stopBits: 1, parity: 'none', flowControl: 'none' });
  } catch (error) {
    if (error.name !== 'NotFoundError' || port) {
      state.portMessage = 'No se pudo abrir el puerto. Cierra el Monitor Serial de Arduino y verifica el cable USB y el puerto COM.';
    }
    state.mode = 'idle';
    requestRender();
    return;
  }
  state.source = 'serial';
  state.mode = 'connected';
  for (const key of alertLogs.serial.active.keys()) {
    if (key !== 'signal') alertLogs.serial.active.delete(key);
  }
  state.firmwareWarnings.clear();
  const session = { port, openedAt: Date.now(), last: null, closing: false, reader: null };
  state.session = session;
  session.task = readSerial(session);
  requestRender();
});

el('demo-button').addEventListener('click', async () => {
  state.portMessage = '';
  if (state.source === 'demo') state.source = 'serial';
  else {
    await disconnect();
    startDemo();
  }
  requestRender();
});

function selectMetric(key) {
  state.selected = key;
  for (const choice of document.querySelectorAll('[data-metric]')) {
    choice.setAttribute('aria-pressed', String(choice.dataset.metric === key));
  }
  requestRender();
}

for (const button of document.querySelectorAll('[data-metric]')) {
  button.addEventListener('click', () => selectMetric(button.dataset.metric));
}
el('reset-demo').addEventListener('click', () => applyDemoLevels({}));
el('alert-demo').addEventListener('click', () => {
  applyDemoLevels(Object.fromEntries(Object.keys(DEFAULT_RANGES).map(key => [key, 'alert'])));
});
el('range').addEventListener('change', requestRender);
el('telegram-test').addEventListener('click', async () => {
  if (!telegramReady || testInProgress || state.source !== 'demo') return;
  testInProgress = true;
  updateTelegramTest();
  try {
    await telegram.test();
  } finally {
    testInProgress = false;
    updateTelegramTest();
  }
});
el('export-button').addEventListener('click', () => {
  if (!intervalSamples.length) return;
  const blob = new Blob(['\uFEFF', csvFor(intervalSamples)], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `motor-monitor-${state.source === 'demo' ? 'demo' : 'esp32'}-${new Date().toISOString().replace(/[:.]/g, '-')}.csv`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1_000);
});

const limitsForm = el('alert-limits');
const limitsStorageKey = 'motor-monitor-alert-ranges';

function showLimits() {
  for (const key of Object.keys(METRICS)) {
    const { min, max } = metricFor(key);
    limitsForm.elements.namedItem(key + '-min').value = min;
    limitsForm.elements.namedItem(key + '-max').value = max;
  }
}

limitsForm.addEventListener('submit', event => {
  event.preventDefault();
  const limits = Object.fromEntries(Object.keys(METRICS).map(key => [key, {
    min: limitsForm.elements.namedItem(key + '-min').valueAsNumber,
    max: limitsForm.elements.namedItem(key + '-max').valueAsNumber,
  }]));
  try {
    setRanges(limits);
  } catch (error) {
    setText('limits-status', error.message);
    return;
  }
  try {
    localStorage.setItem(limitsStorageKey, JSON.stringify(limits));
    setText('limits-status', 'Límites guardados.');
  } catch {
    setText('limits-status', 'Límites aplicados para esta sesión.');
  }
  if (state.source === 'demo') appendDemo(Date.now());
  requestRender();
});

async function start() {
  try {
    setRanges(JSON.parse(localStorage.getItem(limitsStorageKey)) ?? DEFAULT_RANGES);
  } catch {
    setText('limits-status', 'Se aplicaron los límites predeterminados.');
  }
  showLimits();
  buildDemoControls();
  buildChartCards();
  updateConnection();
  telegram.check();
  try {
    state.storage = await openHistory();
    state.serial = await state.storage.load(Date.now());
  } catch {
    state.storage = null;
    state.storageWarning = 'El almacenamiento local no está disponible. Puedes exportar las lecturas de la sesión.';
  }
  if (!state.serial.length) startDemo();
  state.started = true;
  render();
  setInterval(() => {
    if (state.source === 'demo') {
      const now = Date.now();
      appendDemo(now);
      const cutoff = firstAtOrAfter(state.demo, now - RETENTION);
      if (cutoff) state.demo.splice(0, cutoff);
      requestRender();
    } else if (state.mode === 'connected' && (!state.session.last || Date.now() - state.session.last.timestamp >= SIGNAL_TIMEOUT)) {
      const now = Date.now();
      if (now - (state.session.last?.timestamp ?? state.session.openedAt) >= SIGNAL_TIMEOUT) {
        signalEvent('warning', '3 s o más sin tramas válidas', now);
      }
      requestRender();
    }
  }, 500);
}

start();
