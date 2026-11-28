# Motor Monitor

Dashboard local para el sketch de ESP32 del proyecto. Recibe dos mediciones por USB serial a 9600 baudios y registra la hora de llegada en el computador.

## Publicar gratis con GitHub Pages

1. Sube el código a la rama `main` de [kai8024/MotorMonitor](https://github.com/kai8024/MotorMonitor).
2. En **Settings → Pages → Source**, selecciona **GitHub Actions**. GitHub Free ofrece Pages para repositorios públicos.
3. En **Actions → Publicar panel en GitHub Pages**, pulsa **Run workflow** si el despliegue inicial no se ejecuta. Los siguientes cambios de `main` despliegan el panel automáticamente.
4. Abre [Motor Monitor](https://kai8024.github.io/MotorMonitor/) cuando el despliegue termine. Conecta la ESP32 por USB al computador que abre el sitio y elige el puerto desde Chrome o Edge de escritorio.

El historial y los límites se guardan en el navegador para cada dirección. GitHub Pages sirve el panel estático. Para recibir avisos de Telegram, usa el panel local con `Iniciar dashboard.cmd` en el computador conectado a la ESP32. El archivo `telegram.local.json` se guarda solo en ese computador.

## Arranque en Windows

1. Asegúrate de tener Python 3 y Google Chrome o Microsoft Edge de escritorio.
2. Abre **Iniciar dashboard.cmd** y deja abierta la ventana. También puedes ejecutar el siguiente comando desde PowerShell en esta carpeta.

   ```powershell
   python server.py
   ```

3. El iniciador abre [Motor Monitor](http://127.0.0.1:8765/panel-telegram/) en una pestaña nueva. Usa Chrome o Edge de escritorio para conectar el ESP32. Si aún no hay historial real, el panel arranca en **Simulación**.
4. Conecta la placa con un cable USB de datos y cierra el Monitor Serial o el Serial Plotter de Arduino IDE. Presiona **Conectar ESP32** y elige el puerto COM de la placa. Si el puerto no aparece, verifica el cable y busca la placa en el Administrador de dispositivos de Windows.
5. En **Histórico de mediciones**, selecciona **Todas** para ver las dos gráficas juntas o pulsa una variable para verla individualmente. Ambas vistas usan el intervalo seleccionado. La tabla muestra las seis muestras más recientes y **Exportar CSV** guarda el intervalo completo de la fuente activa.
6. Presiona **Desconectar** para liberar el puerto. Para detener el servidor, usa `Ctrl+C` en su ventana.

## Firmware y límites de alerta

Carga `firmware/MotorMonitorAC/MotorMonitorAC.ino` con Arduino IDE. Instala `LiquidCrystal_I2C`, `OneWire`, `DallasTemperature` y `MPU9250_asukiaaa`. El sketch usa GPIO 4 para el DS18B20 y GPIO 21/22 para I²C. Envía `TV1,temperatura_c,vibracion_g` por USB a 9600 baudios. Un campo vacío indica fallo de lectura. El panel también lee temperatura y vibración de los formatos anteriores.

En **Estado operativo**, edita los cuatro campos de **Límites de alerta** y pulsa **Guardar límites**. Los valores se guardan en el navegador. El panel avisa automáticamente al recibir una medición inferior al mínimo o igual o superior al máximo. Una lectura dentro del rango restablece el estado. Los límites se aplican en el panel mientras está abierto.

Los límites iniciales son 0 a 32 °C y 0 a 3,00 g. El CSV del 28 de noviembre de 2026 registra de 42,75 a 43,00 °C y de 0,0017 a 2,4655 g. Con los límites iniciales, esas muestras activan la alerta de temperatura y quedan en rango para vibración.

El panel guarda 24 horas de lecturas en IndexedDB. El historial y el CSV muestran los estados según los límites vigentes. Si el ESP32 deja de enviar tramas durante 3 s, el panel avisa de la interrupción.

## Demostración y Telegram

En **Modo demo**, usa los botones **Normal** y **Alerta** para probar los límites de cada variable. **Enviar mensaje de prueba** comprueba el chat vinculado. Los avisos automáticos incluyen las dos mediciones y la hora de Bogotá. Mantén abiertos el servidor y el navegador durante el monitoreo.

### Vincula tu chat privado

1. Abre [@BotFather](https://t.me/BotFather) en Telegram y envía `/newbot`. Ponle un nombre, elige un usuario que termine en `bot` y copia el token que te entrega. Usa un bot dedicado a Motor Monitor. [Documentación de bots de Telegram](https://core.telegram.org/bots/features#creating-a-new-bot)
2. Desde la carpeta del proyecto, ejecuta el comando y pega el token cuando la terminal lo pida. La entrada queda oculta.

   ```powershell
   python server.py --vincular-telegram
   ```

   Si Windows reconoce el lanzador `py`, también puedes usar `py -3 server.py --vincular-telegram`.

3. Con la cuenta de Telegram que usas en tu teléfono, abre el enlace de la terminal y pulsa **Iniciar**. El enlace vence tras tres minutos. La terminal también muestra el comando `/start` completo por si prefieres escribirlo en el chat privado con el bot. Motor Monitor guarda el token y el `chat_id` en `telegram.local.json`. [Identificadores y enlaces de bots](https://core.telegram.org/bots/features#deep-linking)
4. Reinicia **Iniciar dashboard.cmd**, recarga el navegador, activa **Modo demo** y usa **Enviar mensaje de prueba** en **Eventos de alerta**. Revisa el chat del bot. Después conecta el ESP32 para recibir avisos automáticamente.

El estado **Telegram confirmó el envío** significa que la API devolvió el mensaje enviado. Si Telegram rechaza el aviso, el panel muestra el código. Ante un resultado incierto, el servidor cuenta el intento para evitar duplicados. [Bot API de Telegram](https://core.telegram.org/bots/api#sendmessage)

## Mantenimiento de la app

| Frecuencia | Tarea | Evidencia |
| --- | --- | --- |
| Al cerrar un ensayo | Exportar el intervalo necesario y archivar el CSV con la fecha, carga y versión del firmware. | Se puede abrir el CSV e identificar a qué ensayo pertenece. |
| Cada trimestre y tras actualizar el navegador o el firmware | Probar la conexión a 9600 baudios, la secuencia térmica del simulador, el aviso por falta de tramas, la exportación y la recuperación de lecturas al recargar. | Registro de pruebas y versión que quedó aprobada. |
| Al cambiar un sensor, motor o carga de referencia | Repetir mediciones en arranque y régimen. Comparar con una referencia y revisar los umbrales antes de aplicar cambios. | Tabla de mediciones y justificación de los umbrales. |

Guarden una copia de la versión funcional de la app y el firmware, y asignen a una persona la verificación posterior a cada cambio. Para seguir enviando con la pestaña cerrada, el siguiente paso sería trasladar la captura serial a un servicio de ejecución continua y añadir confirmaciones de entrega.

## Documentación

En `documentos` están el informe general y las arquitecturas de hardware y software corregidas en Word. Los PDF de la carpeta principal conservan la propuesta original.

La presentación **Motor Monitor — presupuesto y mantenimiento** incluye las notas de exposición. Las cifras son referencias del proyecto en COP, con el ACS712 y el MPU9250 pendientes de cotización.
