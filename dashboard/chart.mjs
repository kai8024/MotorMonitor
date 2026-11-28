import { SIGNAL_TIMEOUT, metricFor, metricValue } from './telemetry.mjs';

const axisNumber = new Intl.NumberFormat('es-CO', { maximumFractionDigits: 4 });
const hour = new Intl.DateTimeFormat('es-CO', { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
const minute = new Intl.DateTimeFormat('es-CO', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

function limits(metric, minValue, maxValue) {
  let low = minValue;
  let high = maxValue;
  if (low === Infinity) return metric.defaultRange;

  const spread = Math.max(high - low, metric.unit === '°C' ? 2 : 0.04);
  low = metric.unit === '°C' ? low - spread * 0.14 : Math.max(0, low - spread * 0.14);
  high += spread * 0.19;
  const roughTick = (high - low) / 4;
  const base = 10 ** Math.floor(Math.log10(roughTick));
  const interval = base * ([1, 2, 2.5, 5, 10].find(tick => tick >= roughTick / base) ?? 10);
  return [Math.floor(low / interval) * interval, Math.ceil(high / interval) * interval];
}

function plotPoints(samples, key, left, width, start, end) {
  const segments = [];
  let segment = [];
  let bucket = null;
  let previousTime = null;
  let min = Infinity;
  let max = -Infinity;

  function flush() {
    if (!bucket) return;
    const ordered = new Set([bucket.first, bucket.min, bucket.max, bucket.last]);
    segment.push(...[...ordered].sort((a, b) => a.timestamp - b.timestamp));
    bucket = null;
  }

  for (const sample of samples) {
    const value = metricValue(sample, key);
    if (value === null || (previousTime !== null && sample.timestamp - previousTime >= SIGNAL_TIMEOUT)) {
      flush();
      if (segment.length) segments.push(segment);
      segment = [];
    }
    previousTime = sample.timestamp;
    if (value === null) continue;

    min = Math.min(min, value);
    max = Math.max(max, value);
    const x = left + (sample.timestamp - start) * width / (end - start);
    const point = { x, value, timestamp: sample.timestamp };
    const pixel = Math.floor(x);
    if (pixel !== bucket?.pixel) {
      flush();
      bucket = { pixel, first: point, last: point, min: point, max: point };
    } else {
      bucket.last = point;
      if (value < bucket.min.value) bucket.min = point;
      if (value > bucket.max.value) bucket.max = point;
    }
  }
  flush();
  if (segment.length) segments.push(segment);
  return { segments, min, max };
}

export class HistoryChart {
  constructor(canvas, empty, tooltip) {
    this.canvas = canvas;
    this.context = canvas.getContext('2d');
    this.empty = empty;
    this.tooltip = tooltip;
    canvas.addEventListener('pointermove', event => {
      this.pointer = event.clientX - canvas.getBoundingClientRect().left;
      this.paint();
    });
    canvas.addEventListener('pointerleave', () => {
      this.pointer = null;
      this.paint();
    });
    new ResizeObserver(([entry]) => {
      if (this.input && entry.contentRect.width > 0 && entry.contentRect.height > 0) this.draw(...this.input);
    }).observe(canvas);
  }

  draw(samples, key, start, end, demo) {
    this.input = [samples, key, start, end, demo];
    const metric = metricFor(key, demo);
    const rect = this.canvas.getBoundingClientRect();
    const width = rect.width;
    const height = rect.height;
    const size = { width, height, left: width < 360 ? 42 : 52, right: width - 13, top: 11, bottom: height - 27 };
    this.geometry = size;
    const resolution = window.devicePixelRatio || 1;
    const bufferWidth = Math.round(width * resolution);
    const bufferHeight = Math.round(height * resolution);
    if (this.canvas.width !== bufferWidth) this.canvas.width = bufferWidth;
    if (this.canvas.height !== bufferHeight) this.canvas.height = bufferHeight;
    this.context.setTransform(resolution, 0, 0, resolution, 0, 0);
    this.plot = plotPoints(samples, key, size.left, size.right - size.left, start, end);
    this.canvas.setAttribute('aria-label', `Gráfico histórico de ${metric.name.toLowerCase()} en ${metric.unit}`);
    this.empty.hidden = this.plot.segments.length > 0;
    this.empty.textContent = samples.length ? 'Las lecturas de esta variable están por confirmar.' : 'Sin lecturas en este intervalo.';
    this.paint();
    return this.plot;
  }

  paint() {
    if (!this.input) return;
    const [, key, start, end, demo] = this.input;
    const { segments, min, max } = this.plot;
    const metric = metricFor(key, demo);
    const { width, height, left, right, top, bottom } = this.geometry;
    if (width < 90 || height < 60) return;
    const ctx = this.context;
    const [low, high] = limits(metric, min, max);
    const y = value => bottom - (bottom - top) * (value - low) / (high - low);
    const columns = width < 420 ? 3 : 5;
    ctx.clearRect(0, 0, width, height);
    ctx.lineWidth = 1;
    ctx.strokeStyle = '#23334a';
    ctx.fillStyle = '#9dacc2';
    ctx.font = '12px Consolas, monospace';
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'right';
    for (let i = 0; i <= 4; i++) {
      const value = low + (high - low) * i / 4;
      const row = y(value);
      ctx.beginPath();
      ctx.moveTo(left, row);
      ctx.lineTo(right, row);
      ctx.stroke();
      ctx.fillText(axisNumber.format(value), left - 7, row);
    }
    const formatter = end - start > 300_000 ? minute : hour;
    for (let i = 0; i <= columns; i++) {
      const x = left + (right - left) * i / columns;
      ctx.textAlign = i === 0 ? 'left' : i === columns ? 'right' : 'center';
      ctx.fillText(formatter.format(start + (end - start) * i / columns), x, bottom + 17);
    }
    for (const threshold of [metric.min, metric.max]) {
      if (threshold < low || threshold > high) continue;
      ctx.beginPath();
      ctx.strokeStyle = '#e97d908f';
      ctx.setLineDash([5, 5]);
      ctx.moveTo(left, y(threshold));
      ctx.lineTo(right, y(threshold));
      ctx.stroke();
      ctx.setLineDash([]);
    }
    const gradient = ctx.createLinearGradient(0, top, 0, bottom);
    gradient.addColorStop(0, metric.color + '38');
    gradient.addColorStop(1, metric.color + '06');
    let hover = null;
    for (const points of segments) {
      ctx.beginPath();
      const first = points[0];
      const last = points.at(-1);
      ctx.moveTo(first.x, y(first.value));
      for (const point of points) {
        ctx.lineTo(point.x, y(point.value));
        const distance = Math.abs(point.x - this.pointer);
        if (this.pointer != null && distance < 28 && (!hover || distance < hover.distance)) {
          hover = { ...point, distance };
        }
      }
      ctx.strokeStyle = metric.color;
      ctx.lineWidth = 2;
      ctx.stroke();
      if (points.length === 1) {
        ctx.beginPath();
        ctx.arc(first.x, y(first.value), 3, 0, 2 * Math.PI);
        ctx.fillStyle = metric.color;
      } else {
        ctx.lineTo(last.x, bottom);
        ctx.lineTo(first.x, bottom);
        ctx.closePath();
        ctx.fillStyle = gradient;
      }
      ctx.fill();
    }
    this.tooltip.hidden = !hover;
    if (hover) {
      ctx.beginPath();
      ctx.strokeStyle = '#778ca9';
      ctx.lineWidth = 1;
      ctx.moveTo(hover.x, top);
      ctx.lineTo(hover.x, bottom);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(hover.x, y(hover.value), 4, 0, 2 * Math.PI);
      ctx.fillStyle = metric.color;
      ctx.fill();
      this.tooltip.textContent = `${hour.format(hover.timestamp)} · ${axisNumber.format(hover.value)} ${metric.unit}`;
      const position = Math.min(hover.x + 9, width - this.tooltip.offsetWidth);
      this.tooltip.style.left = `${Math.max(0, position)}px`;
      this.tooltip.style.top = `${Math.max(top, y(hover.value) - 33)}px`;
    }
  }
}
