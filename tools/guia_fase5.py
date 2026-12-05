# -*- coding: utf-8 -*-
"""Manual de la Fase 5: chat en tiempo real, producción, varios agentes y canales."""
from pathlib import Path
from pdfkit import Guide, C, diagram


def build(root: Path, out: Path):
    g = Guide(root, "Kipora · Fase 5 · Tiempo real, producción, varios agentes y canales")
    P, H1, H2, H3 = g.P, g.H1, g.H2, g.H3

    g.cover("Kipora",
            "Fase 5<br/>Tiempo real, producción,<br/>varios agentes y canales",
            "Manual de uso: para qué sirve, cómo se instala y cómo se usa bien<br/>"
            "Respuestas en directo · chat para tu web · clientes TS y C# · Docker y HTTPS · métricas y trazas · "
            "supervisor y traspasos · Telegram, WhatsApp, Slack y email",
            "Probado en Windows 11 · Node 24 · pnpm 12 · SQLite y Postgres 17")

    # =================================================================
    H1("0. Para qué sirve esta fase")
    P("Hasta la Fase 4, Kipora funcionaba bien, pero hablar con un agente era «enviar y esperar», solo desde tu código o el panel, "
      "y ponerlo en un servidor de verdad quedaba a tu cargo. Esta fase lo lleva a donde están tus clientes:")
    g.table([
        ["Bloque", "Qué consigues", "Capítulo"],
        ["<b>Chat en tiempo real</b>", "La respuesta aparece mientras el modelo la escribe: en el panel (nueva sección «Probar»), "
         "en tu app (" + C("POST /runs/stream") + ") y en <b>tu web</b> con una sola línea " + C("<script>") + ". Clientes listos para TypeScript y C#.", "2"],
        ["<b>Producción</b>", "Docker + HTTPS automático, " + C("/ready") + " para el balanceador, métricas Prometheus, "
         "trazas OpenTelemetry, límite de peticiones por clave y apagado sin cortar a nadie.", "3"],
        ["<b>Varios agentes</b>", "Un agente <b>supervisor</b> que pide ayuda a especialistas, y <b>traspasos</b> "
         "(recepción → ventas). Cada uno con su propio ledger, enlazado.", "4"],
        ["<b>Canales</b>", "El mismo agente responde por <b>Telegram, WhatsApp, Slack y email</b>, recordando cada conversación.", "5"],
    ], [3.6, 11.4, 2.0])
    H2("¿Lo necesito?")
    g.table([
        ["Tu situación", "Qué usar"],
        ["Pruebas agentes y quieres ver cómo responden sin escribir código.", "Panel → <b>Probar un agente</b> (2.1)."],
        ["Tienes una web y quieres un chat de atención al cliente.", "<b>Widget</b> (2.3) + Docker con HTTPS (3.1)."],
        ["Tu app (web, móvil, .NET) habla con Kipora.", C("@kipora/client") + " o " + C("KiporaClient.cs") + " (2.4)."],
        ["Lo vas a poner en un servidor.", "Todo el capítulo 3."],
        ["Un agente con 30 herramientas se lía.", "Divídelo en especialistas y un supervisor (4.1)."],
        ["Tus clientes escriben por WhatsApp o Telegram.", "Canales (5)."],
    ], [8.6, 8.4])

    # =================================================================
    H1("1. Instalar o actualizar")
    H2("1.1 Desde cero")
    P("Requisitos: <b>Node 22.5+</b> (recomendado 24), <b>pnpm</b> (" + C("corepack enable") + "), Git. Opcionales: Ollama "
      "(modelo local gratis), Docker (Postgres y producción), Python + reportlab (regenerar estas guías).")
    g.code('''cd C:\\Source\\Kipora
pnpm install                 # dependencias de todos los paquetes
copy .env.example .env       # tu configuración (nunca se sube a Git)
pnpm test                    # 240 tests, sin red ni gasto: si pasan, todo está bien''', "PowerShell")
    H2("1.2 Si ya tenías Kipora")
    g.code('''git pull
pnpm install
pnpm test''', "PowerShell")
    P("No hay cambios de base de datos: los runs y el ledger de fases anteriores siguen sirviendo. Las variables nuevas de "
      + C(".env.example") + " (sección «Phase 5») son todas opcionales.")
    g.table([
        ["Paquete o fichero nuevo", "Para qué"],
        [C("@kipora/client"), "Cliente de la API para Node, navegador, Deno y Bun. Sin dependencias."],
        [C("clients/csharp/KiporaClient.cs"), "Cliente para .NET 8+: un solo fichero que copias a tu proyecto."],
        [C("Dockerfile") + " · " + C("docker-compose.prod.yml") + " · " + C("docker/caddy/Caddyfile"), "Producción en un servidor con HTTPS."],
        [C("@kipora/server") + ": " + C("telegramChannel") + ", " + C("whatsappChannel") + ", " + C("slackChannel") + ", " + C("emailChannel"), "Canales."],
        [C("@kipora/core") + ": " + C("MetricsCollector") + ", " + C("otlpTraces") + ", " + C("agents") + " y " + C("handoffs"), "Observabilidad y varios agentes."],
    ], [8.4, 8.6])

    # =================================================================
    H1("2. Chat en tiempo real")
    P("Un modelo tarda de 2 a 20 segundos en escribir una respuesta larga. Sin <i>streaming</i>, el usuario mira una pantalla "
      "quieta todo ese tiempo; con él, ve aparecer el texto palabra a palabra desde el primer segundo. Kipora lo hace con "
      "todos los proveedores que lo permiten (OpenAI y compatibles, Ollama, Anthropic...) sin cambiar nada en tus agentes.")
    g.why("¿Y el ledger? No cambia: sigue guardando la respuesta completa en un solo evento. El streaming es solo «lo que se ve "
          "mientras tanto». Si una llamada falla a mitad y se reintenta, el texto vuelve a empezar (lo verás con otro " + C("stepKey") + ").")

    H2("2.1 Probar un agente desde el panel")
    g.steps([
        "Arranca la API: " + C("pnpm api") + " y abre " + C("http://127.0.0.1:4320/panel") + ". Pega una clave con " + C("runs:write") + ".",
        "Arriba, en <b>Probar</b>, elige el agente. Opcional: un " + C("resourceId") + " (para probar memorias por persona).",
        "Escribe y pulsa Enviar. Verás el texto aparecer, y entre medias las herramientas que usa («Consultando consultar_pedido...»).",
        "Cada mensaje es un run normal: aparece abajo en <b>Runs</b>, con su línea de tiempo, coste y verificación.",
        "<b>Nueva conversación</b> empieza otro " + C("threadId") + " (el agente olvida lo anterior).",
    ])
    g.tip("Si el agente pide una aprobación, el chat lo dice y el run queda en <b>Aprobaciones</b>. Al aprobarlo, la respuesta "
          "final aparece en la lista de runs.")

    H2("2.2 Streaming desde tu código: POST /runs/stream")
    P("Igual que " + C("POST /runs") + " (mismo cuerpo, mismo permiso " + C("runs:write") + "), pero responde con "
      "<i>Server-Sent Events</i>: un flujo de mensajes que llegan según ocurren.")
    g.table([
        ["Evento", "Datos", "Qué hacer"],
        [C("text"), C("{ runId, stepKey, delta }"), "Añadir " + C("delta") + " al texto en pantalla. Si cambia " + C("stepKey") + ", es otra llamada al modelo: empieza un bocadillo nuevo (o reemplaza si es un reintento)."],
        [C("event"), C("{ runId, seq, event, at, data }"), "Un evento del ledger (" + C("tool.called") + ", " + C("approval.requested") + "...). Útil para mostrar «consultando...»."],
        [C("done"), "El resultado, igual que " + C("POST /runs"), "Fin. Usa " + C("output") + " como texto definitivo."],
        [C("error"), C("{ error, message }"), "Algo falló (cuota, agente inexistente...)."],
    ], [2.0, 4.8, 10.2])
    g.code('''curl.exe -N -X POST http://127.0.0.1:4320/runs/stream `
  -H "Authorization: Bearer $env:KIPORA_KEY" -H "Content-Type: application/json" `
  -d '{"agent":"soporte","input":"¿Dónde está mi pedido 1234?","threadId":"chat-1"}' ''', "PowerShell (-N: sin búfer)")
    P("Desde TypeScript puedes escuchar un run concreto: " + C("kipora.run(agente, texto, { stream: (c) => ... })") +
      ", o seguir uno que ya está en marcha con " + C("kipora.subscribe(runId, fn)") + " (devuelve la función para dejar de escuchar).")

    H2("2.3 Chat para tu web (widget)")
    P("Una burbuja de chat en la esquina de tu web, que habla con un agente de Kipora. No necesitas programar nada: una línea de HTML.")
    g.steps([
        "Crea una <b>clave de widget</b>. Es <b>pública</b> (irá en el HTML de tu web), por eso solo sirve para chatear con los agentes y desde las webs que digas:"
        + "<br/>" + C("pnpm api:key web --widget --agent soporte --origin https://mitienda.com"),
        "Añade la entrada que imprime a " + C("KIPORA_API_KEYS") + " de " + C(".env") + " y reinicia la API.",
        "Pega en tu web, antes de " + C("</body>") + ", el fragmento que también imprime:",
    ])
    g.code('''<script src="https://kipora.mitienda.com/widget.js"
        data-key="kpw_..." data-agent="soporte"
        data-title="Atención al cliente" data-welcome="¡Hola! ¿En qué te ayudo?"
        data-color="#0a7d4f" data-position="right" defer></script>''', "HTML")
    g.table([
        ["Atributo", "Para qué", "Por defecto"],
        [C("data-key") + " · " + C("data-agent"), "La clave de widget y el agente (obligatorios).", "—"],
        [C("data-title"), "Título de la ventana.", "Asistente"],
        [C("data-welcome"), "Primer mensaje que se ve al abrir.", "ninguno"],
        [C("data-color"), "Color principal (" + C("#rrggbb") + ").", "azul"],
        [C("data-position"), C("right") + " o " + C("left") + ".", C("right")],
    ], [4.6, 8.4, 4.0])
    H3("Qué protege a tu servidor")
    g.bullets([
        "<b>Origen</b>: el navegador solo deja usar la clave desde las webs de " + C("--origin") + ". (Un script fuera del navegador sí podría: por eso lo siguiente.)",
        "<b>Límite por visitante</b>: 10 mensajes por minuto y 200 al día por IP y clave (" + C("widgetLimits") + "). Detrás de Caddy/nginx pon " + C("KIPORA_TRUST_PROXY=1") + " para ver la IP real.",
        "<b>Conversación firmada</b>: el visitante recibe un identificador de conversación firmado; no puede leer ni continuar la de otro.",
        "<b>Solo texto</b>: al navegador solo le llega el texto de la respuesta y un aviso de «consultando». Nunca herramientas, argumentos, costes ni ids.",
        "El texto se pinta como texto (nunca HTML) dentro de un Shadow DOM: ni el modelo ni el visitante pueden inyectar código en tu web, y el CSS de tu web no rompe el chat.",
    ])
    g.warn("Lo que escribe un visitante anónimo no es de fiar. Para el agente del widget usa " + C("untrustedInput: true") +
           " y aprobación humana en las herramientas que cambian cosas (ver Fase 2).", "Agente público")

    H2("2.4 Clientes para tu app")
    g.code('''import { KiporaClient } from "@kipora/client";

const kipora = new KiporaClient({ baseUrl: "https://kipora.mitienda.com", apiKey: process.env.KIPORA_KEY! });
const r = await kipora.runStreaming("soporte", "¿Dónde está mi pedido?", {
  threadId: "chat-1",
  onText: (delta) => process.stdout.write(delta),
});
console.log(r.status, r.costUsd);''', "TypeScript")
    g.code('''using var kipora = new KiporaClient("https://kipora.mitienda.com", apiKey);
var run = await kipora.RunStreamingAsync("soporte", "¿Dónde está mi pedido?",
    onText: Console.Write, threadId: "chat-1");
Console.WriteLine($"\\n{run.Status} · {run.CostUsd} USD");''', "C# (.NET 8+): copia clients/csharp/KiporaClient.cs a tu proyecto")
    P("Ambos tienen todo lo de la API: " + C("run") + ", " + C("stream") + ", " + C("getRun") + ", " + C("resume") + ", " + C("signal") +
      ", aprobaciones, costes, " + C("verify") + ", borrado RGPD... Los errores llegan como " + C("KiporaApiError") + " / " +
      C("KiporaApiException") + " con " + C("status") + " y " + C("code") + " (por ejemplo " + C("429 rate_limited") + ").")

    # =================================================================
    H1("3. Producción")
    g.drawing(diagram(17, 3.6, {
        "u": (0.0, 1.2, 3.4, 1.2, "Internet", "web, apps, Telegram...", "#EEF3FB"),
        "c": (4.4, 1.2, 3.6, 1.2, "Caddy", "HTTPS :443", "#F7EDDF"),
        "k": (9.0, 1.2, 3.6, 1.2, "Kipora", ":4320 (interno)", "#EEF8EE"),
        "d": (13.6, 1.2, 3.4, 1.2, "Postgres", "sin puerto público", "#EEF3FB"),
    }, [("u", "c", ""), ("c", "k", ""), ("k", "d", "")]),
        "docker-compose.prod.yml: solo Caddy da la cara a Internet. Las claves de API nunca viajan sin cifrar.")
    H2("3.1 Un servidor con Docker y HTTPS")
    P("Necesitas un servidor Linux con Docker, un dominio (por ejemplo " + C("kipora.mitienda.com") + ") apuntando a su IP, y los puertos 80 y 443 abiertos.")
    g.steps([
        "Clona el repositorio en el servidor y crea " + C(".env") + " a partir de " + C(".env.example") + ". Como mínimo: " +
        C("KIPORA_DOMAIN") + ", " + C("KIPORA_PG_ADMIN_PASSWORD") + ", " + C("KIPORA_PG_APP_PASSWORD") + " (contraseñas largas y distintas), " +
        C("KIPORA_API_KEYS") + ", " + C("KIPORA_ENCRYPTION_KEYS") + " y las claves de los proveedores que uses.",
        "Arranca: " + C("docker compose -f docker-compose.prod.yml up -d --build") + ". La primera vez descarga las imágenes "
        "(Node, Postgres, Caddy) y construye la de Kipora.",
        "El servicio " + C("migrate") + " crea las tablas y se para; luego arranca Kipora; Caddy pide el certificado a Let's Encrypt.",
        "Mira que todo va bien: " + C("docker compose -f docker-compose.prod.yml logs -f kipora") + " y abre " + C("https://tu-dominio/panel") + ".",
    ])
    g.check("Desde tu PC: " + C("curl.exe https://kipora.mitienda.com/ready") + " → " + C('{"ok":true}') + ". Y " + C("http://") +
            " redirige solo a " + C("https://") + ".")
    g.table([
        ["Tarea", "Comando"],
        ["Actualizar a una versión nueva", C("git pull") + " y otra vez " + C("docker compose -f docker-compose.prod.yml up -d --build")],
        ["Ver logs", C("docker compose -f docker-compose.prod.yml logs -f kipora")],
        ["Crear una clave de API", C("docker compose -f docker-compose.prod.yml run --rm kipora /app/node_modules/.bin/tsx /app/packages/server/src/keygen-cli.ts nombre")],
        ["Copia de la base de datos", C("docker compose -f docker-compose.prod.yml exec db pg_dump -U kipora_admin kipora > copia.sql")],
        ["Parar (sin perder datos)", C("docker compose -f docker-compose.prod.yml down")],
    ], [5.0, 12.0])
    g.why("Postgres no publica ningún puerto: solo Kipora llega a él por la red interna de Docker. Y Kipora se conecta con el rol "
          + C("kipora_app") + ", que puede añadir eventos pero nunca modificarlos ni borrarlos (Fase 2).")
    g.tip("¿Ollama en el mismo servidor? Kipora lo busca en " + C("http://host.docker.internal:11434/v1") + " (" + C("KIPORA_OLLAMA_URL") +
          "). Si solo usas modelos en la nube, no hace falta.")

    H2("3.2 Salud: /health y /ready")
    g.table([
        ["Ruta", "Responde 200 si...", "Para quién"],
        [C("GET /health"), "El proceso está vivo.", "Reiniciar el contenedor si se cuelga."],
        [C("GET /ready"), "Además llega a la base de datos y no se está apagando (si no: 503).", "El balanceador y el " + C("HEALTHCHECK") + " de Docker: deja de mandarle tráfico."],
    ], [3.0, 7.6, 6.4])

    H2("3.3 Métricas (Prometheus, Grafana)")
    P(C("GET /metrics") + " da las cifras en el formato de Prometheus. Pide una clave con el permiso " + C("metrics:read") +
      " (no viene en las normales): " + C("pnpm api:key prometheus metrics:read") + ".")
    g.table([
        ["Métrica", "Qué cuenta"],
        [C("kipora_runs_started_total{agent}") + " · " + C("kipora_runs_finished_total{agent,status,code}"), "Runs empezados y terminados (completed, failed, paused...)."],
        [C("kipora_model_calls_total{model,outcome}") + " · " + C("kipora_model_latency_seconds"), "Llamadas a modelos, errores y cuánto tardan."],
        [C("kipora_model_tokens_total{model,direction}") + " · " + C("kipora_model_cost_usd_total{model}"), "Tokens y gasto."],
        [C("kipora_tool_calls_total{tool,outcome}") + " · " + C("kipora_approvals_total"), "Herramientas y aprobaciones."],
        [C("kipora_http_requests_total{method,route,status}") + " · " + C("kipora_http_request_duration_seconds"), "Peticiones HTTP por ruta (" + C("/runs/:id") + ", nunca el id)."],
    ], [9.4, 7.6])
    g.code('''scrape_configs:
  - job_name: kipora
    authorization: { credentials: "kip_..." }     # la clave metrics:read
    static_configs: [{ targets: ["kipora:4320"] }]''', "prometheus.yml (desde la red interna)")
    g.why("Las métricas nunca llevan textos, ids de run ni datos de personas: solo nombres de agentes, modelos y herramientas. "
          "Caddy, además, no deja ver " + C("/metrics") + " desde Internet.")

    H2("3.4 Trazas (OpenTelemetry)")
    P("Una traza es la película de un run: cuánto tardó cada llamada al modelo y cada herramienta, en qué orden, y cuál falló. "
      "Kipora las envía en el formato estándar OTLP a la herramienta que uses (Jaeger, Grafana Tempo, Honeycomb, Langfuse, Datadog...).")
    g.code('''KIPORA_OTEL_ENDPOINT=http://localhost:4318/v1/traces
KIPORA_OTEL_HEADERS=authorization=Bearer xxx       # si tu proveedor lo pide
KIPORA_SERVICE_NAME=kipora-tienda''', ".env")
    g.bullets([
        "Cada run es una traza: " + C("invoke_agent soporte") + " con hijos " + C("chat qwen2.5:14b") + " (tokens, modelo, error) y " + C("execute_tool consultar_pedido") + ".",
        "Los runs hijos (workflows, subagentes) aparecen <b>dentro</b> de la traza del padre.",
        "No se envía <b>ningún contenido</b> (ni mensajes ni argumentos): solo tiempos, nombres y cifras. El contenido sigue solo en tu ledger.",
        "Se envían por lotes cada pocos segundos. Si el destino no responde, ese lote se descarta y se avisa en el log: nunca frena ni rompe un run.",
    ])
    g.tip("Para probar en tu PC, Jaeger en Docker (descarga una imagen): " + C("docker run -d -p 16686:16686 -p 4318:4318 jaegertracing/jaeger") +
          " y abre " + C("http://localhost:16686") + ".")

    H2("3.5 Límite de peticiones por clave")
    P("Cada clave de API puede hacer 600 peticiones por minuto (" + C("KIPORA_RATE_LIMIT") + " cambia el valor general). Para una clave "
      "concreta, añade " + C('"rateLimit": "60/minute"') + " a su entrada en " + C("KIPORA_API_KEYS") + ". Al pasarse: " + C("429 rate_limited") +
      " con la cabecera " + C("Retry-After") + " (segundos que esperar). Los clientes TS y C# lo devuelven como error con ese código.")

    H2("3.6 Apagado ordenado")
    P("Al hacer " + C("docker stop") + ", desplegar una versión nueva o pulsar Ctrl+C, Kipora:")
    g.steps([
        "Pone " + C("/ready") + " en 503 (el balanceador deja de enviarle gente) y deja de aceptar conexiones nuevas.",
        "Espera a que terminen las peticiones en curso (hasta 30 s; el compose le da 40 s antes de matarlo).",
        "Envía las trazas pendientes y cierra la base de datos.",
    ])
    g.why("¿Y si un run tarda más? No se pierde: queda «running» en el ledger y " + C("resume()") + " (o " + C("POST /runs/:id/resume") +
          ") lo continúa sin repetir lo hecho. Las herramientas " + C("unsafe") + " a medias esperan a un humano, como siempre.")

    # =================================================================
    H1("4. Varios agentes")
    P("Un agente con muchas herramientas y unas instrucciones larguísimas se equivoca más y cuesta más. Es mejor tener <b>especialistas</b> "
      "pequeños (facturación, envíos, ventas) y uno que coordine. Kipora ofrece las dos formas habituales:")
    g.table([
        ["Forma", "Cómo funciona", "Úsala cuando"],
        ["<b>Supervisor</b> (" + C("agents") + ")", "El agente pide a otro que haga una tarea, recibe su respuesta y sigue él. "
         "Puede consultar a varios y juntar lo que dicen.", "Una pregunta necesita datos de varias áreas («¿llegó mi pedido y está pagada la factura?»)."],
        ["<b>Traspaso</b> (" + C("handoffs") + ")", "El agente pasa la conversación entera a otro, que responde al usuario. "
         "El primero ya no dice nada más.", "Una recepción que enruta: «quiero comprar» → ventas; «no me llega» → envíos."],
    ], [3.6, 7.4, 6.0])

    H2("4.1 Supervisor: agentes como herramientas")
    g.code('''const facturacion = agent({ name: "facturacion", instructions: "Experto en facturas y pagos.", tools: [verFactura], model });
const envios = agent({ name: "envios", instructions: "Experto en envíos.", tools: [consultarPedido], model });
const recepcion = agent({
  name: "recepcion",
  instructions: "Atiendes al cliente. Pide ayuda a los especialistas cuando lo necesites.",
  agents: [
    { agent: "facturacion", description: "Facturas, pagos y reembolsos" },
    "envios",                                 // descripción automática
  ],
  model,
});
new Kipora({ agents: [facturacion, envios, recepcion], ... });''', "TypeScript")
    g.bullets([
        "El modelo de " + C("recepcion") + " ve las herramientas " + C("ask_facturacion") + " y " + C("ask_envios") + " con un campo " + C("task") + ".",
        "Cada consulta es un <b>run hijo</b> completo (su ledger, su coste, su línea de tiempo), enlazado al padre (" + C("parent") + " en " + C("run.started") + "). En el panel lo verás en Runs.",
        "El especialista <b>no ve</b> la conversación del supervisor: solo la tarea. Por eso la descripción por defecto le pide al modelo escribirla completa.",
        "Va con la misma empresa (" + C("tenantId") + ") y persona (" + C("resourceId") + ") que el padre: límites, memorias y borrado RGPD siguen funcionando.",
        "Si el proceso se cae a mitad, al reanudar se encuentra el <b>mismo</b> hijo (su id sale del padre y del paso): nunca se pregunta dos veces.",
    ])

    H2("4.2 Traspasos")
    g.code('''const recepcion = agent({
  name: "recepcion",
  instructions: "Saludas y pasas al cliente a quien corresponda. No respondes tú dudas de ventas ni de envíos.",
  handoffs: ["ventas", { agent: "envios", description: "Pedidos que no llegan, devoluciones" }],
  model: modeloBarato,                       // enrutar es fácil: un modelo pequeño basta
});''', "TypeScript")
    g.bullets([
        "El modelo ve " + C("transfer_to_ventas") + " y " + C("transfer_to_envios") + ". Al usar uno, el otro agente recibe el mensaje y <b>la conversación hasta ahora</b>.",
        "Su respuesta es la respuesta del run (y, en streaming, su texto llega al usuario en directo, con " + C("stepKey") + " " + C("ventas/model:0") + ").",
        "El ledger del padre termina con " + C("run.completed { handoff: { agent: \"ventas\" } }") + ".",
        "En el siguiente mensaje del usuario vuelve a empezar la recepción (que volverá a traspasar si hace falta). Si quieres que siga "
        "directamente el especialista, haz el siguiente run con ese agente y el mismo " + C("threadId") + ".",
    ])

    H2("4.3 Aprobaciones y seguridad entre agentes")
    g.table([
        ["Situación", "Qué hace Kipora"],
        ["El especialista necesita una aprobación humana (p. ej. reembolsar).", "El hijo queda " + C("paused") + " (sale en Aprobaciones) y el padre " +
         C("waiting") + " con " + C("wait.reason = \"child\"") + ". Al aprobar, el hijo termina y el padre continúa solo."],
        ["El padre leyó contenido no fiable (web, email, " + C("untrustedInput") + ").", "El hijo empieza <b>contaminado</b>: su tarea le llega marcada como no fiable y sus "
         "herramientas sensibles piden aprobación (" + C("whenTainted") + "). Un texto malicioso no puede «lavarse» pasando por otro agente."],
        ["El especialista puede leer contenido de fuera.", "Su respuesta vuelve al padre marcada como no fiable."],
        ["Agentes que se llaman en bucle (A → B → A...).", "Máximo 4 niveles: el quinto falla como herramienta y el modelo responde sin él."],
        ["Un agente que se delega a sí mismo, o dos herramientas con el mismo nombre.", "Error al definirlo."],
    ], [6.4, 10.6])

    # =================================================================
    H1("5. Canales: Telegram, WhatsApp, Slack y email")
    g.drawing(diagram(17, 3.4, {
        "p": (0.0, 1.1, 3.6, 1.2, "Telegram...", "un mensaje", "#EEF3FB"),
        "w": (4.6, 1.1, 3.8, 1.2, "POST /channels/x", "firma comprobada · 200", "#F7EDDF"),
        "k": (9.4, 1.1, 3.4, 1.2, "Agente", "run con threadId", "#EEF8EE"),
        "s": (13.8, 1.1, 3.2, 1.2, "Respuesta", "API de la plataforma", "#EEF3FB"),
    }, [("p", "w", ""), ("w", "k", ""), ("k", "s", "")]),
        "La plataforma llama a tu Kipora; Kipora contesta «recibido» al momento y envía la respuesta cuando el agente termina.")
    P("Cada canal es un <i>webhook</i>: la plataforma llama a " + C("https://tu-dominio/channels/<canal>") + " con cada mensaje. "
      "Por eso necesitas Kipora publicado con HTTPS (capítulo 3) o, para probar en tu PC, un túnel (5.6).")
    g.table([
        ["Qué", "Cómo"],
        ["Conversación", "Cada chat (de Telegram, número de WhatsApp, hilo de Slack, dirección de email) es un " + C("threadId") + ": el agente recuerda lo hablado."],
        ["Persona", C("resourceId") + " = " + C("canal:remitente") + " (" + C("telegram:42") + ", " + C("whatsapp:34600111222") + ", " + C("email:ana@x.com") + "): memorias por persona y borrado RGPD con " + C("DELETE /subjects/telegram:42") + "."],
        ["Autenticidad", "Cada plataforma firma sus llamadas; Kipora rechaza (401) las que no cuadran. No usan claves de API."],
        ["Reintentos", "Si la plataforma repite un mensaje, se atiende una sola vez."],
        ["Abusos", "20 mensajes por minuto y 300 al día por remitente (" + C("limits") + "). Con " + C("allow") + ", solo responde a quien digas."],
        ["Aprobaciones", "Si el agente necesita a un humano, el usuario recibe «Tengo que confirmarlo con una persona...» y, al aprobar, la respuesta de verdad."],
        ["Fotos, audios...", "«Por ahora solo puedo leer mensajes de texto.» Todos los avisos se cambian con " + C("texts") + "."],
    ], [3.4, 13.6])
    g.warn("Cualquiera puede escribir a tu bot. Usa un agente con " + C("untrustedInput: true") + " (el ejemplo usa " + C("soporte_publico") +
           ", una copia de " + C("soporte") + " así) y aprobación humana en lo que cambie cosas. Kipora avisa al arrancar si no lo haces.", "Canales públicos")

    H2("5.1 Telegram")
    g.steps([
        "En Telegram, habla con <b>@BotFather</b> → " + C("/newbot") + ". Te da el <b>token</b> del bot.",
        "Inventa un secreto largo (letras, números, " + C("_") + " y " + C("-") + "). Pon ambos en " + C(".env") + ": " + C("KIPORA_TELEGRAM_TOKEN") + " y " + C("KIPORA_TELEGRAM_SECRET") + ". Reinicia la API.",
        "Dile a Telegram dónde está tu webhook (una sola vez, desde el navegador o con curl):<br/>" +
        C("https://api.telegram.org/bot<TOKEN>/setWebhook?url=https://tu-dominio/channels/telegram&secret_token=<SECRETO>"),
        "Escribe a tu bot. Debe responder en unos segundos.",
    ])
    H2("5.2 WhatsApp (Meta Cloud API)")
    g.steps([
        "En developers.facebook.com crea una app de tipo Business y añade el producto <b>WhatsApp</b>. Anota el <b>Phone number ID</b> y genera un <b>token</b> de acceso (mejor de un usuario de sistema, que no caduca).",
        "En Configuración → Básica, copia la <b>clave secreta de la app</b> (App Secret).",
        "Pon en " + C(".env") + ": " + C("KIPORA_WHATSAPP_TOKEN") + ", " + C("KIPORA_WHATSAPP_APP_SECRET") + ", " + C("KIPORA_WHATSAPP_PHONE_ID") +
        " y un " + C("KIPORA_WHATSAPP_VERIFY_TOKEN") + " inventado. Reinicia la API.",
        "En WhatsApp → Configuración → Webhook: URL " + C("https://tu-dominio/channels/whatsapp") + " y el mismo verify token. Meta comprueba la URL al guardar. Suscríbete a <b>messages</b>.",
    ])
    g.tip("WhatsApp solo deja responder libremente durante 24 h desde el último mensaje del cliente. Kipora responde al momento, así que lo normal es estar dentro; "
          "una respuesta que espera una aprobación de más de 24 h no se entregará.")
    H2("5.3 Slack")
    g.steps([
        "En api.slack.com/apps crea una app. En <b>OAuth & Permissions</b> añade los permisos de bot " + C("app_mentions:read") + ", " + C("im:history") + " y " + C("chat:write") + ", e instálala. Copia el <b>Bot Token</b> (" + C("xoxb-...") + ").",
        "En <b>Basic Information</b> copia el <b>Signing Secret</b>. Pon ambos en " + C(".env") + ": " + C("KIPORA_SLACK_BOT_TOKEN") + " y " + C("KIPORA_SLACK_SIGNING_SECRET") + ". Reinicia la API.",
        "En <b>Event Subscriptions</b>: actívalo, Request URL " + C("https://tu-dominio/channels/slack") + " (Slack la verifica), y en bot events añade " + C("app_mention") + " y " + C("message.im") + ".",
        "Invita al bot a un canal y menciónalo (" + C("@kipora ¿cómo pido vacaciones?") + "), o escríbele por privado. Responde en el hilo.",
    ])
    P("En el ejemplo, Slack usa el agente " + C("soporte") + " (no el público), pensando en un Slack interno de tu empresa. Si el Slack es de clientes, cámbialo.")
    H2("5.4 Email")
    P("El email llega a través de tu proveedor de correo, que convierte cada email recibido en una llamada a tu webhook (Postmark Inbound, "
      "SendGrid Inbound Parse, Mailgun Routes, Cloudflare Email Workers...). La respuesta sale por la función que tú des (tu SMTP, Resend, Amazon SES...).")
    g.code('''import { emailChannel, startServer } from "@kipora/server";

const email = emailChannel({
  agent: "soporte_publico",
  secret: process.env.KIPORA_EMAIL_SECRET!,          // 16+ caracteres; el proveedor lo envía como "Authorization: Bearer ..."
  send: async ({ to, subject, text, inReplyTo }) => {
    await miProveedorDeCorreo.enviar({ from: "soporte@mitienda.com", to, subject, text,
      headers: inReplyTo ? { "In-Reply-To": inReplyTo, References: inReplyTo } : {} });
  },
});
await startServer({ kipora, keys, channels: [email] });''', "TypeScript")
    g.bullets([
        "Entiende el formato de Postmark y uno simple " + C("{ from, subject, text, id }") + ". Para otros, pasa " + C("parse") + ".",
        "El asunto llega al agente («Asunto: ...») y la respuesta va con «Re: el asunto» y " + C("In-Reply-To") + ": el cliente lo ve en el mismo hilo.",
        "Cada dirección es una conversación: si Ana escribe tres emails, el agente recuerda los anteriores.",
    ])
    H2("5.5 Tu propio canal")
    P("Un canal es un objeto con " + C("receive(cuerpo, cabeceras)") + " (comprobar la firma y sacar los mensajes) y " + C("send(conversación, texto)") +
      ". Copia uno de " + C("packages/server/src/channels.ts") + " (Discord, Teams, Instagram, tu app móvil...).")
    H2("5.6 Probar en tu PC")
    P("Las plataformas necesitan una dirección pública con HTTPS. En tu PC usa un túnel, por ejemplo Cloudflare Tunnel (descarga " + C("cloudflared") + "):")
    g.code('''pnpm api
cloudflared tunnel --url http://127.0.0.1:4320      # te da https://algo.trycloudflare.com''', "PowerShell, en dos terminales")
    P("Usa esa dirección en el paso del webhook. Al cerrar el túnel, la dirección deja de existir.")

    # =================================================================
    H1("6. Si algo falla")
    g.table([
        ["Síntoma", "Causa y solución"],
        ["El chat del panel no muestra texto hasta el final", "El proveedor no hace streaming, o hay un proxy con búfer. Con Caddy del compose ya está resuelto (" + C("flush_interval -1") + ")."],
        ["El widget no aparece", "Mira la consola del navegador: falta " + C("data-key") + "/" + C("data-agent") + ", o la URL del script es incorrecta."],
        ["Widget: «not allowed on this web site» o error de CORS", "Tu web no está en " + C("--origin") + " de la clave. Ojo con " + C("www.") + " y con " + C("http") + " frente a " + C("https") + "."],
        [C("429 rate_limited"), "Demasiadas peticiones con esa clave (o ese visitante del widget). Espera los segundos de " + C("Retry-After") + " o sube el límite."],
        [C("/ready") + " da 503 «database unreachable»", "Kipora no llega a Postgres: " + C("docker compose ... logs db") + " y revisa " + C("KIPORA_PG_URL") + "."],
        ["Caddy no consigue el certificado", "El dominio no apunta a la IP del servidor, o los puertos 80/443 están cerrados."],
        [C("/metrics") + " da 403", "La clave no tiene " + C("metrics:read") + "."],
        ["No llegan trazas", "Revisa " + C("KIPORA_OTEL_ENDPOINT") + " (termina en " + C("/v1/traces") + ") y el aviso «Trazas: ...» en el log."],
        ["Run padre en " + C("waiting") + " que no avanza", "Un subagente espera una aprobación: búscalo en Aprobaciones (" + C("wait.childRunId") + ")."],
        ["«too many nested agents»", "Agentes que se piden ayuda en círculo. Revisa las listas " + C("agents") + "/" + C("handoffs") + "."],
        ["El bot no responde (cualquier canal)", "Mira el log de la API. Un 401 en " + C("/channels/...") + " es token/secreto/firma incorrectos; nada en el log es que la plataforma no llega (webhook mal puesto)."],
        ["«could not send the answer»", "La plataforma rechazó el envío: token caducado, permisos de bot, o (WhatsApp) fuera de las 24 h."],
        ["Al reiniciar se pierde un aviso de respuesta", "Si la API se reinicia justo cuando un run termina, esa respuesta no se envía al canal (sí queda en el ledger)."],
    ], [6.0, 11.0])

    # =================================================================
    H1("7. Referencia rápida")
    g.table([
        ["Variable (.env)", "Para qué"],
        [C("KIPORA_API_HOST") + " · " + C("KIPORA_TRUST_PROXY=1"), "Escuchar en todas las interfaces (contenedor) · IP real detrás del proxy."],
        [C("KIPORA_RATE_LIMIT"), "Peticiones por clave (" + C("600/minute") + ")."],
        [C("KIPORA_OLLAMA_URL"), "Dónde está Ollama (desde Docker: " + C("http://host.docker.internal:11434/v1") + ")."],
        [C("KIPORA_OTEL_ENDPOINT") + " · " + C("_HEADERS") + " · " + C("KIPORA_SERVICE_NAME"), "Trazas OpenTelemetry."],
        [C("KIPORA_DOMAIN"), "Tu dominio, para Caddy y el HTTPS."],
        [C("KIPORA_TELEGRAM_*") + " · " + C("KIPORA_WHATSAPP_*") + " · " + C("KIPORA_SLACK_*"), "Canales (solo se activan los que tengan sus variables)."],
    ], [7.2, 9.8])
    g.table([
        ["API", "Permiso", "Qué hace"],
        [C("POST /runs/stream"), C("runs:write"), "Ejecutar con respuesta en directo (SSE)."],
        [C("GET /agents"), C("runs:read"), "Agentes que esta clave puede usar."],
        [C("GET /widget.js") + " · " + C("POST /widget/chat"), "— · " + C("widget"), "El chat para webs."],
        [C("GET /health") + " · " + C("GET /ready"), "—", "Vivo · listo para tráfico."],
        [C("GET /metrics"), C("metrics:read"), "Métricas Prometheus."],
        [C("GET|POST /channels/:id"), "firma de la plataforma", "Webhooks de los canales."],
    ], [6.4, 3.6, 7.0])
    g.table([
        ["Código", "Para qué"],
        [C("kipora.run(a, x, { stream })") + " · " + C("kipora.subscribe(runId, fn)"), "Escuchar un run en directo."],
        [C("new Kipora({ observers })") + " · " + C("kipora.observe(fn)"), "Recibir cada evento del ledger (métricas, trazas, lo tuyo)."],
        [C("new MetricsCollector()") + " · " + C("otlpTraces({ endpoint })"), "Métricas y trazas."],
        [C("agent({ agents: [...] })") + " · " + C("agent({ handoffs: [...] })"), "Supervisor · traspasos."],
        [C("startServer({ metrics, channels, shutdown, trustProxy, rateLimit })"), "Opciones de producción."],
        [C("telegramChannel") + " · " + C("whatsappChannel") + " · " + C("slackChannel") + " · " + C("emailChannel"), "Canales."],
        [C("pnpm api:key nombre --widget --agent a --origin https://web"), "Clave pública de widget."],
        [C("pnpm api:key nombre [permisos] [--agent a]"), "Clave limitada a unos agentes."],
    ], [9.6, 7.4])

    # =================================================================
    H1("Anexo A. Cómo está hecho por dentro")
    g.bullets([
        "<b>Streaming</b>: los proveedores que pueden emiten " + C("onText(delta)") + " leyendo SSE (OpenAI: " + C("stream: true") +
        " con uso de tokens al final y las llamadas a herramientas reconstruidas por índice; Anthropic: bloques reconstruidos exactos, "
        "incluido el pensamiento con su firma). Un modelo local que escribe una llamada a herramienta como texto (" + C("{") + " al principio) no se muestra.",
        "<b>Eventos en directo</b>: el ledger avisa de cada evento añadido; Kipora los reparte a quien escucha ese run, sin los campos pesados "
        "(" + C("response") + ", " + C("history") + "...). Un oyente que falla nunca rompe el run.",
        "<b>Widget</b>: hilo firmado con HMAC (clave del servidor), CORS solo para los orígenes de las claves de widget, límite por IP + clave.",
        "<b>Métricas y trazas</b> sin dependencias: formato de texto de Prometheus y OTLP/HTTP JSON con las convenciones GenAI de OpenTelemetry. "
        "El id de traza es un hash del id del run (" + C("sha256") + "), y los hijos usan el del padre.",
        "<b>Subagentes</b>: herramientas " + C("idempotent") + " generadas en cada ejecución; el id del hijo es un hash de padre + paso. "
        "La espera del padre es " + C("run.paused { reason: \"waiting_child\" }") + "; al terminar el hijo se despierta como en los workflows.",
        "<b>Canales</b>: respuesta 200 inmediata; las respuestas se envían desde un observador de " + C("run.completed") + " / " + C("run.paused") +
        " / " + C("run.failed") + " de los runs cuyo " + C("threadId") + " es " + C("channel:<id>:<chat en base64url>") + ".",
        "<b>Tests</b>: streaming (modelos y core), " + C("production.test.ts") + " (6), " + C("multiagent.test.ts") + " (6), " +
        C("channels.test.ts") + " (7), " + C("client.test.ts") + " (5). " + C("pnpm test") + " → 240 tests.",
    ])

    H1("Qué viene")
    g.table([
        ["Fase", "Contenido", "Estado"],
        ["1", "Agentes, herramientas, router local/nube, ledger durable", "<b>Hecho</b>"],
        ["2", "Aprobaciones, API, datos no fiables, workflows, cifrado, panel", "<b>Hecho</b>"],
        ["3", "Memoria y RAG, evals, todos los proveedores, viaje en el tiempo, MCP, sandbox, firma", "<b>Hecho</b>"],
        ["4", "Varias empresas (tenants, límites, claves propias) y derecho de supresión RGPD", "<b>Hecho</b>"],
        ["5", "Tiempo real, widget, clientes, producción, varios agentes y canales", "<b>Hecho</b> (esta guía)"],
        ["6 (propuesta)", "Panel tipo «Studio»: trazas y diagrama de workflows en el panel, editor de prompts y evals desde el navegador, voz", "Pendiente"],
    ], [2.4, 11.0, 3.6])

    g.build(out, "Kipora · Fase 5", "Tiempo real, producción, varios agentes y canales")
