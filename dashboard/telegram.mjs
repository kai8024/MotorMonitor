const notifications = {
  web: ['neutral', 'Los avisos de Telegram están disponibles en el panel local.'],
  ready: ['good', 'Configurado para el ESP32 y la simulación.'],
  unconfigured: ['neutral', 'Vincula tu chat con python server.py --vincular-telegram.'],
  invalid_config: ['warning', 'Vuelve a vincular tu chat de Telegram.'],
  unavailable: ['warning', 'Abre el panel con Iniciar dashboard.cmd para habilitar el canal.'],
  sending: ['info', 'Enviando aviso a Telegram…'],
  accepted: ['good', 'Telegram confirmó el envío.'],
  suppressed: ['neutral', 'Aviso repetido en el intervalo de envío.'],
  rejected: ['warning', 'Telegram rechazó la solicitud.'],
  unconfirmed: ['warning', 'No se pudo confirmar el envío en Telegram.'],
  invalid_alert: ['warning', 'El servidor rechazó los datos del aviso.'],
};

export class TelegramNotifier {
  constructor(onStatus) {
    this.onStatus = onStatus;
    this.local = ['127.0.0.1', 'localhost', '[::1]'].includes(location.hostname);
    this.sequence = 0;
    this.pending = new Map();
    this.delivery = Promise.resolve();
  }

  show(status, label, providerCode) {
    const [tone, description] = notifications[status] ?? notifications.unavailable;
    const code = providerCode ? ` Código ${providerCode}.` : '';
    this.onStatus(status, tone, label ? `${label} · ${description}${code}` : description);
  }

  async check() {
    if (!this.local) {
      this.show('web');
      return;
    }
    const sequence = this.sequence;
    try {
      const response = await fetch('/api/telegram');
      if (!response.ok) throw new Error();
      const result = await response.json();
      if (sequence === this.sequence) this.show(result.status);
    } catch {
      if (sequence === this.sequence) this.show('unavailable');
    }
  }

  forward(source, events, active, sample) {
    if (!this.local || events.length === 0) return;
    const previous = this.pending.get(source);
    // Keep an alert and its rapid recovery as two distinct notifications.
    if (events.some(event => {
      const previousTone = previous?.changes.get(event.key);
      return previousTone && (previousTone === 'good') !== (event.tone === 'good');
    })) this.flush(source);

    const queued = this.pending.get(source);
    const changes = queued?.changes ?? new Map();
    for (const event of events) changes.set(event.key, event.tone);
    const faults = Array.from(active, ([key, tone]) => ({ key, tone }));
    const { temperature, vibration } = sample ?? {};
    const readings = sample ? { temperature, vibration } : null;
    this.pending.set(source, {
      label: source === 'demo' ? 'Simulación' : 'ESP32',
      changes,
      timer: queued?.timer ?? setTimeout(() => this.flush(source), 700),
      alert: { source, faults, timestamp: events[0].timestamp, sample: readings },
    });
  }

  flush(source) {
    const queued = this.pending.get(source);
    if (!queued) return;
    clearTimeout(queued.timer);
    this.pending.delete(source);
    const { alert, label, changes } = queued;
    alert.changes = Array.from(changes, ([key, tone]) => ({ key, tone }));
    alert.event_id = crypto.randomUUID();
    const notification = alert.changes.some(({ tone }) => tone === 'good') ? 'Estabilización' : 'Aviso';
    this.delivery = this.delivery.then(() => this.submit('/api/telegram/alerts', `${label} · ${notification}`, alert));
  }

  async test() {
    await this.submit('/api/telegram/test', 'Mensaje de prueba');
  }

  async submit(path, label, alert) {
    const sequence = ++this.sequence;
    this.show('sending', label);
    try {
      const options = { method: 'POST', keepalive: true };
      if (alert) {
        options.headers = { 'Content-Type': 'application/json' };
        options.body = JSON.stringify(alert);
      }
      const result = await (await fetch(path, options)).json();
      if (sequence === this.sequence) this.show(result.status, label, result.code);
    } catch {
      if (sequence === this.sequence) this.show('unconfirmed', label);
    }
  }
}
