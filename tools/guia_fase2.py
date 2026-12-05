# -*- coding: utf-8 -*-
"""Guía pedagógica: Fase 2, parte 1 — aprobación humana, avisos y API HTTP con claves."""
from pathlib import Path
from pdfkit import Guide, C, diagram


def build(root: Path, out: Path):
    g = Guide(root, "Kipora · Fase 2 · Parte 1")
    P, H1, H2, H3 = g.P, g.H1, g.H2, g.H3

    g.cover("Kipora",
            "Fase 2 · Parte 1<br/>Un humano decide antes de lo importante",
            "Aprobación humana · avisos por Slack o webhook<br/>API HTTP con claves y permisos (Hono)",
            "Probada en Windows 11 · Node 24 · pnpm 12 · Ollama con qwen2.5:14b · Postgres 17")

    # =================================================================
    H1("0. Antes de empezar")
    P("Esta guía continúa la <b>Guía de construcción de la Fase 1</b>. Allí construiste el ledger, el router de modelos y el motor "
      "durable. Si no la has seguido, empieza por ella: aquí se da por sabido qué es un <i>run</i>, una herramienta y el ledger.")
    P("La Fase 2 tiene varias partes. Esta primera resuelve el problema que vimos en las pruebas reales de la Fase 1: "
      "<b>el modelo envió un email que nadie había pedido</b>. Las instrucciones no bastan; hace falta un control en el código.")
    g.table([
        ["Construimos", "Para qué"],
        ["<b>Aprobación humana</b>", "Antes de una acción importante (enviar, cobrar, borrar), el run se detiene y espera a que una persona diga sí o no."],
        ["<b>Avisos</b> (notificadores)", "La persona se entera al momento: Slack, un webhook (n8n, Make, tu backend) o la consola."],
        ["<b>API HTTP con claves</b>", "Para aprobar desde otra aplicación (por ejemplo LoRA Studio en C#), con claves de acceso y permisos."],
    ], [4.5, 12.5])
    H2("Lo que necesitas")
    g.bullets([
        "El proyecto de la Fase 1 funcionando: " + C("pnpm test") + " en verde.",
        "Docker con " + C("pnpm db:up") + " si quieres probar con Postgres (opcional: con SQLite también funciona).",
        "Ollama con " + C("qwen2.5:14b") + " para la prueba real del final (opcional).",
    ])

    # =================================================================
    H1("1. Las ideas clave")
    H2("1.1 Aprobación humana")
    g.analogy("En una empresa, un empleado nuevo puede consultar pedidos sin pedir permiso, pero un reembolso necesita la firma del "
              "supervisor. El empleado prepara el reembolso, lo deja en la bandeja del supervisor y espera. Kipora hace lo mismo con el agente.",
              "La firma del supervisor")
    P("Marcas una herramienta con " + C("approval: true") + " (o con una regla, por ejemplo «solo si el monto pasa de 50»). Cuando el modelo "
      "quiere usarla, Kipora:")
    g.drawing(diagram(17, 2.8, {
        "a": (0.1, 0.6, 3.6, 1.6, "1. El modelo pide", "enviar_email {...}", "#ebeaf6"),
        "b": (4.5, 0.6, 3.6, 1.6, "2. Kipora pausa", "approval.requested\nrun.paused", "#f7eddf"),
        "c": (8.9, 0.6, 3.6, 1.6, "3. Aviso", "Slack · webhook\nconsola", "#e6efe9"),
        "d": (13.3, 0.6, 3.6, 1.6, "4. Un humano decide", "sí → se ejecuta\nno → el modelo lo sabe", "#ebeaf6"),
    }, [("a", "b", ""), ("b", "c", ""), ("c", "d", "")]))
    g.bullets([
        "La herramienta <b>no se ejecuta</b> hasta que alguien decide. El run queda en " + C("paused") + ", guardado en la base de datos: "
        "puede esperar horas, y el servidor puede reiniciarse entre medias.",
        "La decisión queda en el ledger con <b>quién</b> decidió y una <b>nota</b> opcional (" + C("approval.granted") + " / " + C("approval.denied") + ").",
        "Si se rechaza, el modelo recibe el motivo y responde al cliente sin hacer la acción. Si la nota dice qué corregir, "
        "el modelo puede preparar una versión mejor y <b>volver a pedir permiso</b> (lo verás en la prueba real).",
    ])
    g.why("<b>¿Por qué no basta con decirle al modelo «pide confirmación»?</b> Porque el modelo puede ignorarlo, equivocarse o ser "
          "engañado por un texto malicioso (prompt injection). La pausa está en el código: el modelo no tiene forma de saltársela.")

    H2("1.2 Avisos")
    P("Un <b>notificador</b> es un objeto con un método " + C("approvalRequested(petición)") + ". Kipora llama a todos los que configures "
      "justo después de guardar la pausa. Incluimos dos:")
    g.table([
        ["Notificador", "Qué hace"],
        [C("consoleNotifier()"), "Escribe la petición en la consola. Útil en desarrollo."],
        [C("webhookNotifier({ url })"), "Hace un POST con la petición en JSON. Con " + C('format: "slack"') + " envía un mensaje de Slack. "
                                        "Email o WhatsApp se consiguen con un webhook de n8n, Make o Zapier que los envíe."],
    ], [5.5, 11.5])
    g.why("<b>Un aviso que falla no rompe el run.</b> Si Slack está caído, la pausa ya está guardada y la aprobación sigue pendiente. "
          "Kipora apunta " + C("notification.failed") + " en el ledger para que se sepa, y nada más.")

    H2("1.3 Una API con claves y permisos")
    P("En la Fase 1 el servidor HTTP de ejemplo no tenía autenticación. Ahora cada petición lleva una <b>clave de API</b> en la cabecera "
      + C("Authorization: Bearer kip_...") + ", y cada clave tiene <b>permisos</b> (scopes):")
    g.table([
        ["Permiso", "Qué permite"],
        [C("runs:read"), "Ver runs, eventos, verificar el ledger y ver aprobaciones pendientes."],
        [C("runs:write"), "Lanzar y reanudar runs."],
        [C("approvals:decide"), "Aprobar o rechazar acciones."],
    ], [4.5, 12.5])
    g.bullets([
        "<b>Solo se guarda la huella (hash) de la clave</b>, nunca la clave. Si alguien lee tu " + C(".env") + ", no puede usarla.",
        "<b>Una clave por persona o aplicación.</b> Quién aprobó sale de la clave (su nombre), no de lo que diga la petición: nadie puede "
        "aprobar «en nombre de» otro.",
        "Por defecto la API solo escucha en " + C("127.0.0.1") + ". Para exponerla, siempre detrás de HTTPS (ver capítulo 9).",
    ])

    # =================================================================
    H1("2. Paso 1: eventos nuevos y listar runs")
    P("El ledger aprende cinco tipos de evento nuevos (" + C("approval.requested") + ", " + C("approval.granted") + ", " + C("approval.denied") +
      ", " + C("notification.sent") + ", " + C("notification.failed") + "). Y la interfaz " + C("Store") + " gana un método opcional, "
      + C("listRuns") + ", para poder buscar los runs en pausa:")
    g.code_file("packages/ledger/src/types.ts")
    P("Cada store lo implementa con su base de datos. En SQLite, por ejemplo:")
    g.code('''async listRuns(filter: ListRunsFilter = {}): Promise<RunRecord[]> {
  const rows = this.db
    .prepare(`SELECT * FROM runs WHERE (?1 IS NULL OR status = ?1) AND (?2 IS NULL OR agent = ?2)
              ORDER BY created_at DESC, rowid DESC LIMIT ?3`)
    .all(filter.status ?? null, filter.agent ?? null, clampLimit(filter.limit)) as Record<string, any>[];
  return rows.map(toRun);
}''', "Archivo: packages\\store-sqlite\\src\\index.ts (fragmento)")
    g.why(C("clampLimit") + " obliga a que el límite esté entre 1 y 500. Así nadie puede pedir «todos los runs» de golpe y tumbar el servidor.")

    # =================================================================
    H1("3. Paso 2: la política approval")
    P("En " + C("tool.ts") + " añadimos el campo " + C("approval") + " a las políticas:")
    g.code('''export interface ToolPolicy<I> {
  maxPerRun?: number;
  rateLimit?: string;
  args?: (args: I) => true | string;
  approval?: boolean | ((args: I) => boolean);   // NUEVO
}''', "Archivo: packages\\core\\src\\tool.ts (fragmento)")
    P("Y en el motor, " + C("runTool") + " tiene un control nuevo, el <b>3b</b>, justo después de las demás políticas:")
    g.table([
        ["#", "Control", "Si falla"],
        ["1", "¿La herramienta existe y la tiene el agente?", C("tool.blocked")],
        ["2", "¿Los argumentos cumplen el esquema Zod?", C("tool.failed") + " (el modelo puede corregirse)"],
        ["3", "Políticas: " + C("maxPerRun") + ", " + C("args") + ", " + C("rateLimit"), C("tool.blocked")],
        ["<b>3b</b>", "<b>¿Necesita aprobación?</b> Sin decisión → pausa. Rechazada → bloqueo con la nota.", C("run.paused") + " / " + C("tool.blocked")],
        ["4", "¿Quedó a medias y es " + C("unsafe") + "?", "Pausa salvo decisión humana"],
        ["5", "Ejecutar", C("tool.completed") + " o " + C("tool.failed")],
    ], [0.9, 10.1, 6.0])
    P("Los métodos nuevos de " + C("Kipora") + " son tres:")
    g.table([
        ["Método", "Qué hace"],
        [C("decide(runId, stepKey, { approved, by, note? })"), "Guarda la decisión y continúa el run. Lanza " + C("ApprovalError") + " si no hay nada pendiente en ese paso."],
        [C("pendingApprovals({ agent?, limit? })"), "Lista lo que espera a un humano (necesita " + C("listRuns") + ")."],
        [C("agentNames()"), "Los agentes registrados (lo usa la API para validar)."],
    ], [7.5, 9.5])
    g.why(["<b>¿Por qué la decisión se busca en el ledger y no en una tabla aparte?</b> Porque así funciona igual que todo lo demás: al reanudar, "
           + C("replayState") + " lee los eventos y sabe qué se pidió y qué se decidió. Un proceso puede pedir la aprobación y otro distinto "
           "(otro servidor, días después) puede decidir.",
           "<b>¿Y si se reanuda sin decisión?</b> El run vuelve a pausarse, pero sin pedir ni avisar otra vez: la petición ya está en el ledger.",
           "<b>¿Qué ve el aviso?</b> Los argumentos ya redactados, igual que en el ledger: una tarjeta aparece como " + C("****1111") + "."])
    P("El código completo del motor, con los cambios:")
    g.code_file("packages/core/src/kipora.ts")

    # =================================================================
    H1("4. Paso 3: los notificadores")
    g.code_file("packages/core/src/notify.ts")
    g.tip("Para recibir avisos en Slack: crea una <i>Incoming Webhook</i> en tu espacio de Slack, copia la URL y pásala con "
          + C('format: "slack"') + ". Para email: un flujo de n8n con un nodo Webhook seguido de un nodo de email.")
    P("Se registran al crear Kipora:")
    g.code('''const kipora = new Kipora({
  store, providers, agents,
  notifiers: [consoleNotifier(), webhookNotifier({ url: process.env.KIPORA_WEBHOOK_URL!, format: "slack" })],
});''')

    # =================================================================
    H1("5. Paso 4: los tests de aprobación")
    g.table([
        ["Test", "Qué demuestra"],
        ["flujo completo", "Pausa antes de ejecutar, avisa una vez, y tras aprobar se ejecuta sin repetir la llamada al modelo."],
        ["rechazo", "La herramienta nunca se ejecuta y el modelo recibe la nota."],
        ["regla", "Con " + C("(a) => a.monto > 50") + ", 20 € pasa sin pedir permiso."],
        ["resume sin decisión", "Sigue en pausa, sin pedir ni avisar de nuevo."],
        ["errores de decide()", "Paso inexistente, doble decisión o " + C("by") + " vacío: " + C("ApprovalError") + "."],
        ["dos instancias", "Una pide (proceso A), otra decide (proceso B) sobre el mismo SQLite."],
        ["redacción", "El aviso recibe la tarjeta como " + C("****1111") + "."],
        ["aviso que falla", "Queda " + C("notification.failed") + " y el run sigue en pausa correctamente."],
        ["webhook", "Formato JSON con enlace para decidir, formato Slack, y error con respuesta 500."],
    ], [4.2, 12.8])
    g.code_file("packages/core/test/approvals.test.ts")
    g.check(C("pnpm test") + " → los 11 tests de " + C("approvals.test.ts") + " en verde.")

    # =================================================================
    H1("6. Paso 5: la API HTTP")
    P("Creamos un paquete nuevo, " + C("@kipora/server") + ", con <b>Hono</b>: un framework web pequeño y rápido, escrito para TypeScript, "
      "que funciona en Node y en otros entornos. Se instala con:")
    g.code("mkdir packages\\server\\src, packages\\server\\test\n"
           "pnpm --filter @kipora/server add hono @hono/node-server zod \"@kipora/core@workspace:*\" \"@kipora/ledger@workspace:*\"\n"
           "pnpm --filter @kipora/server add -D \"@kipora/models@workspace:*\" \"@kipora/store-sqlite@workspace:*\"", "PowerShell")
    H2("6.1 Las claves")
    g.code_file("packages/server/src/auth.ts")
    g.why(["<b>SHA-256 sin «sal» es suficiente aquí</b> porque la clave es aleatoria y larga (256 bits). Las contraseñas humanas necesitan "
           "algoritmos lentos (bcrypt, argon2) porque son cortas y adivinables; una clave de 256 bits no se puede adivinar.",
           "<b>" + C("timingSafeEqual") + "</b> compara en tiempo constante: un atacante no puede deducir la clave midiendo cuánto tarda la respuesta."])
    H2("6.2 Las rutas")
    g.table([
        ["Método y ruta", "Permiso", "Qué hace"],
        [C("GET /health"), "ninguno", "¿Está viva la API?"],
        [C("POST /runs") + " " + C("{ agent, input }"), C("runs:write"), "Lanza un run y devuelve el resultado (201)."],
        [C("GET /runs?status=&agent=&limit="), C("runs:read"), "Lista runs, los más nuevos primero."],
        [C("GET /runs/{id}"), C("runs:read"), "Estado y resultado."],
        [C("GET /runs/{id}/events"), C("runs:read"), "El ledger del run."],
        [C("GET /runs/{id}/verify"), C("runs:read"), "Comprueba la cadena de hashes."],
        [C("POST /runs/{id}/resume") + " " + C("{ unsafe? }"), C("runs:write"), "Reanuda."],
        [C("GET /approvals"), C("runs:read"), "Aprobaciones pendientes."],
        [C("POST /runs/{id}/approvals/{stepKey}") + " " + C("{ approved, note? }"), C("approvals:decide"), "Decide y continúa el run."],
    ], [7.6, 3.2, 6.2])
    g.table([
        ["Código", "Cuándo"],
        ["400", "JSON mal formado o datos que no cumplen el esquema."],
        ["401", "Falta la clave o no es válida."],
        ["403", "La clave no tiene el permiso necesario."],
        ["404", "No existe el run, el agente o la ruta."],
        ["409", "Ya decidido / nada pendiente, o el run se está ejecutando en otro proceso."],
        ["413", "Cuerpo de más de 1 MB."],
    ], [2.0, 15.0])
    g.code_file("packages/server/src/app.ts")
    g.code_file("packages/server/src/index.ts")
    H2("6.3 Crear claves")
    g.code_file("packages/server/src/keygen-cli.ts")
    g.code("pnpm api:key admin\npnpm api:key lora-studio runs:read runs:write\npnpm api:key ana runs:read approvals:decide", "PowerShell")
    P("Cada comando muestra la clave <b>una sola vez</b> y la entrada para " + C("KIPORA_API_KEYS") + " en " + C(".env") + " "
      "(un array JSON en una sola línea):")
    g.code('KIPORA_API_KEYS=[{"name":"admin","hash":"sha256:9f2c...","scopes":["runs:read","runs:write","approvals:decide"]},'
           '{"name":"ana","hash":"sha256:41ab...","scopes":["runs:read","approvals:decide"]}]', ".env")
    g.warn(["Guarda cada clave en un gestor de contraseñas en cuanto la veas: Kipora no puede volver a mostrarla.",
            "Si una clave se filtra: borra su entrada de " + C("KIPORA_API_KEYS") + ", reinicia la API y crea otra."], "Las claves")

    # =================================================================
    H1("7. Paso 6: los tests de la API")
    P("Hono permite probar la API sin abrir ningún puerto, con " + C("app.request(ruta, opciones)") + ". Los tests cubren claves, permisos, "
      "cabeceras de seguridad, el flujo completo de aprobación, errores de validación y la configuración de claves.")
    g.code_file("packages/server/test/api.test.ts")
    g.check([C("pnpm test") + " → " + C("Test Files  9 passed (9)") + " y " + C("Tests  86 passed (86)") + ".",
             C("pnpm build") + " compila también " + C("@kipora/server") + "."])

    # =================================================================
    H1("8. Paso 7: probarlo de verdad")
    P("El ejemplo " + C("api.ts") + " arranca la API con el agente de soporte, pero ahora " + C("enviar_email") + " necesita aprobación:")
    g.code_file("examples/soporte-basico/api.ts")
    g.code("pnpm api:key admin            # pega la entrada en KIPORA_API_KEYS de .env\npnpm api\n"
           "# Kipora API en http://127.0.0.1:4320 · modelos local/qwen2.5:14b · ledger Postgres", "PowerShell")
    P("En otra ventana de PowerShell (" + C("$k") + " es tu clave):")
    g.code('''$k = "kip_..."
$h = @{ Authorization = "Bearer $k" }
$json = '{"agent":"soporte","input":"Hola, ¿dónde está mi pedido 1234? Envíame un email con el estado."}'
$body = [Text.Encoding]::UTF8.GetBytes($json)        # PowerShell 5.1: enviar los acentos en UTF-8
$run = Invoke-RestMethod -Method Post -Uri http://127.0.0.1:4320/runs -Headers $h `
         -ContentType "application/json; charset=utf-8" -Body $body
$run.status; $run.pause

Invoke-RestMethod -Uri http://127.0.0.1:4320/approvals -Headers $h

$d = [Text.Encoding]::UTF8.GetBytes('{"approved":true}')
Invoke-RestMethod -Method Post -Uri "http://127.0.0.1:4320/runs/$($run.id)/approvals/$($run.pause.stepKey)" `
  -Headers $h -ContentType "application/json; charset=utf-8" -Body $d''', "PowerShell")
    H2("Lo que pasó en la prueba real")
    P("Prueba hecha al escribir esta guía, con " + C("qwen2.5:14b") + " y Postgres:")
    g.steps([
        "El modelo pidió <b>a la vez</b> " + C("consultar_pedido") + " y " + C("enviar_email") + ". Es decir, escribió el email "
        "(«estamos verificando el estado...») <b>antes</b> de conocer el estado. Kipora consultó el pedido y pausó el email.",
        "Lo rechazamos con la nota «El email no dice el estado real. Consulta primero el pedido y escribe el estado exacto».",
        "El modelo leyó la nota, escribió un email nuevo con el dato correcto («enviado con Correos, 59.9 €») y <b>volvió a pedir permiso</b>.",
        "Lo aprobamos: el email se envió una vez y el run terminó. El ledger tiene 23 eventos y la cadena verifica.",
    ])
    g.code(''' 6. approval.requested   enviar_email
 7. run.paused           enviar_email
 8. notification.sent    console
 9. approval.denied      by=ana
11. tool.blocked         enviar_email
14. approval.requested   enviar_email      <- versión corregida
17. approval.granted     by=ana
19. tool.called          enviar_email
20. tool.completed       enviar_email  Email enviado a ana@ejemplo.com
23. run.completed''')
    g.why("Esta prueba resume la Fase 2: el modelo hizo algo razonable pero <b>mal</b> (un email inútil), y sin la aprobación se habría "
          "enviado. Con ella, el humano lo frenó, explicó por qué, y el resultado final fue correcto.")
    H2("Desde C# (LoRA Studio)")
    g.code('''using System.Net.Http.Headers;
using System.Net.Http.Json;

var http = new HttpClient { BaseAddress = new Uri("http://127.0.0.1:4320"), Timeout = TimeSpan.FromMinutes(3) };
http.DefaultRequestHeaders.Authorization =
    new AuthenticationHeaderValue("Bearer", Environment.GetEnvironmentVariable("KIPORA_API_KEY"));

var resp = await http.PostAsJsonAsync("/runs", new { agent = "soporte", input = "¿Dónde está mi pedido 1234?" });
resp.EnsureSuccessStatusCode();
var run = await resp.Content.ReadFromJsonAsync<KiporaRun>();

if (run!.Status == "paused" && run.Pause?.Reason == "approval_required")
{
    // Mostrar run.Pause.Args en tu interfaz y, cuando el usuario decida:
    var path = $"/runs/{run.Id}/approvals/{Uri.EscapeDataString(run.Pause.StepKey)}";
    run = await (await http.PostAsJsonAsync(path, new { approved = true, note = "Revisado" }))
        .Content.ReadFromJsonAsync<KiporaRun>();
}

public record KiporaPause(string Reason, string Tool, string StepKey, System.Text.Json.JsonElement? Args);
public record KiporaRun(string Id, string Status, string? Output, decimal CostUsd, KiporaPause? Pause, string? Error);''', "C#")

    # =================================================================
    H1("9. Seguridad de la API")
    g.table([
        ["Riesgo", "Defensa"],
        ["Alguien sin clave llama a la API", "401 en todas las rutas salvo " + C("/health") + "."],
        ["Una clave de solo lectura intenta aprobar", "403: cada ruta exige su permiso."],
        ["Alguien roba el " + C(".env"), "Solo contiene hashes: no sirven para llamar a la API."],
        ["Aprobar «en nombre de» otra persona", "El " + C("by") + " sale de la clave, el campo del cuerpo se ignora (hay un test)."],
        ["Adivinar claves midiendo tiempos", "Comparación en tiempo constante."],
        ["Peticiones gigantes", "Límite de 1 MB por petición (413)."],
        ["Robar la clave por la red", "Por defecto solo " + C("127.0.0.1") + ". Para exponerla: proxy con <b>HTTPS</b> (Caddy, nginx). Nunca HTTP plano."],
    ], [6.0, 11.0])
    g.warn(["Da a cada clave <b>solo los permisos que necesita</b>: LoRA Studio quizá solo " + C("runs:read runs:write") +
            "; las personas que aprueban, " + C("runs:read approvals:decide") + ".",
            "Aún no hay límite de peticiones por clave ni registro de accesos fallidos. Si la expones a internet, pon el límite en el proxy."],
           "Buenas prácticas")

    # =================================================================
    H1("10. Si algo falla")
    g.table([
        ["Síntoma", "Causa probable y solución"],
        [C("No API keys configured"), "Falta " + C("KIPORA_API_KEYS") + " en " + C(".env") + ". Crea una con " + C("pnpm api:key admin") + "."],
        [C("KIPORA_API_KEYS is not valid JSON"), "Todo el array debe ir en <b>una sola línea</b>, con comillas dobles."],
        [C("401 Missing or invalid API key"), "Falta " + C("Authorization: Bearer ...") + " o la clave no coincide con ningún hash."],
        [C('403 lacks the "runs:write" scope'), "La clave no tiene ese permiso. Crea otra con los permisos adecuados."],
        [C("409 No pending approval"), "Ya se decidió, o el " + C("stepKey") + " no es el de la pausa. Mira " + C("GET /approvals") + "."],
        [C("400 Body must be valid JSON (UTF-8)"), "En PowerShell 5.1 envía el cuerpo como bytes UTF-8 (ver capítulo 8)."],
        ["El run queda en pausa y nadie se entera", "No hay notificador o falló: busca " + C("notification.failed") + " en los eventos."],
        [C("EADDRINUSE :4320"), "El puerto está ocupado. Usa " + C("KIPORA_API_PORT") + " para cambiarlo."],
    ], [6.2, 10.8])

    # =================================================================
    H1("11. Qué falta de la Fase 2")
    g.table([
        ["Parte", "Contenido", "Estado"],
        ["1", "Aprobación humana · avisos · API HTTP con claves", "<b>Hecho</b> (esta guía)"],
        ["2", "Marcado de datos no confiables (defensa contra prompt injection) · control de red anti-SSRF", "<b>Hecho</b> (guía parte 2)"],
        ["3", "Workflows durables (pasos programados, esperas largas) · cifrado en reposo · panel de costos", "<b>Hecho</b> (guía parte 3)"],
    ], [1.3, 11.7, 4.0])
    g.bullets([
        "Los avisos de email y WhatsApp nativos llegarán cuando haga falta; hoy se hacen con un webhook (n8n, Make).",
        "Una interfaz web para aprobar (botones en vez de llamadas HTTP) encaja bien en LoRA Studio o en el panel de costos.",
    ])

    g.build(out, "Kipora · Fase 2 · Parte 1", "Aprobación humana, avisos y API HTTP con claves")
