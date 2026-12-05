# -*- coding: utf-8 -*-
"""Guía pedagógica: Fase 2, parte 3 — workflows durables, cifrado en reposo y panel de costos."""
from pathlib import Path
from pdfkit import Guide, C, diagram


def build(root: Path, out: Path):
    g = Guide(root, "Kipora · Fase 2 · Parte 3")
    P, H1, H2 = g.P, g.H1, g.H2

    g.cover("Kipora",
            "Fase 2 · Parte 3<br/>Procesos que duran días, datos cifrados y el gasto a la vista",
            "Workflows durables (pasos, esperas, señales, agentes hijos)<br/>Cifrado en reposo · panel web de costos y aprobaciones",
            "Probada en Windows 11 · Node 24 · pnpm 12 · SQLite y Postgres 17")

    # =================================================================
    H1("0. Antes de empezar")
    P("Esta es la última parte de la Fase 2. Hasta ahora, un <i>run</i> era un agente respondiendo a una pregunta: segundos o minutos. "
      "Ahora Kipora puede llevar <b>procesos de negocio completos</b> que duran días, con esperas, respuestas de clientes y aprobaciones "
      "por medio, sin perder nada si el servidor se reinicia.")
    g.table([
        ["Construimos", "Para qué"],
        ["<b>Workflows durables</b>", "Una función normal (" + C("async") + ") con pasos que se guardan: " + C("ctx.step") + ", " + C("ctx.sleep") +
         ", " + C("ctx.waitForSignal") + " y " + C("ctx.agent") + ". Puede esperar días."],
        ["<b>Planificador</b>", "Despierta los workflows cuya espera terminó (" + C("wakeDue") + ", " + C("startScheduler") + ")."],
        ["<b>Cifrado en reposo</b>", "La base de datos solo guarda texto cifrado (AES-256-GCM) de entradas, salidas y eventos."],
        ["<b>Panel web</b>", C("/panel") + ": gasto por día, agente o modelo; aprobar o rechazar con un clic; lista de runs."],
    ], [4.2, 12.8])
    H2("Lo que necesitas")
    g.bullets([
        "Las partes 1 y 2 funcionando: " + C("pnpm test") + " en verde.",
        "Si usas Postgres: " + C("pnpm db:migrate") + " otra vez (añade la columna " + C("wake_at") + " y el estado " + C("waiting") + ").",
    ])

    # =================================================================
    H1("1. Las ideas clave")
    H2("1.1 Un workflow es una receta con marcadores")
    g.analogy("Cocinas un guiso que tarda dos días. Apuntas en una libreta cada cosa que haces: «cebolla picada», «carne dorada», "
              "«en reposo hasta el jueves». Si te vas y vuelves, lees la libreta desde arriba y no vuelves a picar la cebolla: "
              "sigues donde lo dejaste. La libreta es el ledger.", "La receta con libreta")
    P("Un workflow es una función. Cada vez que el run continúa (tras una espera, una señal o una caída), la función se ejecuta "
      "<b>otra vez desde el principio</b>, pero los pasos que ya terminaron no se repiten: devuelven lo que quedó guardado en el ledger.")
    g.code('''const seguimiento = workflow({
  name: "seguimiento_pedido",
  input: z.object({ pedidoId: z.string(), espera: z.string().default("3d") }),
  run: async (ctx, { pedidoId, espera }) => {
    const pedido = await ctx.step("consultar", () => db.pedido(pedidoId));  // una vez
    await ctx.sleep("esperar_entrega", espera);                  // puede apagarse
    const email = await ctx.agent("escribir_cliente", "soporte", "...");    // hijo
    const v = await ctx.waitForSignal("valoracion", { timeout: "1d" });    // o null
    await ctx.step("guardar_valoracion", () => db.guardar(pedidoId, v));
    return { emailEnviado: email.status === "completed", nota: v?.nota ?? null };
  },
});''', "examples\\soporte-basico\\seguimiento.ts (resumido)")
    g.drawing(diagram(17, 2.8, {
        "a": (0.1, 0.6, 3.6, 1.6, "ctx.step", "trabajo guardado\n(una sola vez)", "#ebeaf6"),
        "b": (4.5, 0.6, 3.6, 1.6, "ctx.sleep", "status waiting\nwakeAt = fecha", "#f7eddf"),
        "c": (8.9, 0.6, 3.6, 1.6, "ctx.agent", "run hijo; si pide\naprobación, espera", "#e6efe9"),
        "d": (13.3, 0.6, 3.6, 1.6, "ctx.waitForSignal", "kipora.signal(...)\no plazo vencido", "#ebeaf6"),
    }, [("a", "b", ""), ("b", "c", ""), ("c", "d", "")]))
    g.warn(["<b>La regla de oro:</b> todo lo que hable con el mundo exterior (base de datos, APIs, emails, la hora actual, números al azar) "
            "va <b>dentro</b> de un " + C("ctx.step") + ". Fuera de los pasos, el código debe dar siempre el mismo resultado, "
            "porque se vuelve a ejecutar en cada continuación.",
            "Cada nombre de paso es único dentro del workflow: es la llave con la que Kipora encuentra el resultado guardado."],
           "Determinismo")

    H2("1.2 Esperar sin ocupar nada")
    P("Cuando un workflow llega a " + C("ctx.sleep") + " o a " + C("ctx.waitForSignal") + ", Kipora guarda la espera en el ledger, pone el run en "
      "estado " + C("waiting") + " con la fecha de despertar (" + C("wakeAt") + ") y <b>termina</b>. No queda nada en memoria. "
      "El planificador (" + C("startScheduler") + ", que " + C("startServer") + " arranca solo) mira cada 5 segundos qué runs tienen que "
      "despertar y los continúa. Con varios servidores no hay problema: cada run tiene su candado.")
    g.table([
        ["Herramienta", "Cuándo continúa"],
        [C("ctx.sleep(nombre, \"3d\")") + " / " + C("ctx.sleepUntil(nombre, fecha)"), "Cuando llega la fecha (planificador)."],
        [C("ctx.waitForSignal(nombre, { timeout })"), "Cuando alguien llama " + C("kipora.signal(runId, nombre, datos)") + " (o " + C("POST /runs/{id}/signals/{nombre}") +
         "). Si vence el plazo, devuelve " + C("null") + ". Una señal que llega antes de tiempo se guarda hasta que el workflow la pida."],
        [C("ctx.agent(nombre, agente, entrada)"), "Cuando el run hijo termina. Si el hijo pide aprobación, al decidir con " + C("decide()") + " el padre continúa solo."],
    ], [6.5, 10.5])

    H2("1.3 Pasos que fallan y pasos peligrosos")
    g.bullets([
        C("{ retries: 2 }") + ": si el paso lanza un error, se reintenta (hasta 3 intentos en total). Cada intento queda en el ledger.",
        "Si falla del todo, lanza " + C("StepError") + " dentro del workflow: puedes atraparlo y hacer otra cosa (avisar, compensar).",
        C("{ effect: \"unsafe\" }") + ": igual que con las herramientas. Si el proceso muere <b>en mitad</b> de un paso así (un cobro), Kipora no lo "
        "repite: el run queda en " + C("paused") + " hasta que una persona decida " + C("resume(id, { unsafe: \"retry\" | \"skip\" })") + ".",
        "Cada paso recibe " + C("idempotencyKey") + ": el mismo valor en todos los intentos. Pásalo a la API externa para que no duplique.",
    ])

    H2("1.4 Cifrado en reposo")
    g.analogy("Una caja fuerte con ventanilla: dentro van los papeles con datos personales, pero en la puerta hay una etiqueta "
              "(«reembolso, 30 €, modelo qwen») para poder ordenar las cajas sin abrirlas.", "La caja fuerte etiquetada")
    P(C("encryptedStore(store, claves)") + " envuelve cualquier almacén. Cifra la entrada y la salida de cada run y los campos de cada evento, "
      "salvo unos pocos que el motor y el panel necesitan consultar (" + C("tool") + ", " + C("model") + ", " + C("stepKey") + ", " + C("costUsd") +
      ", " + C("tokensIn") + "...). Lo que veas en la base de datos es esto:")
    g.code('''{"name":"escribir_cliente","childRunId":"run_1bb7...","status":"completed","costUsd":0,
 "_enc":"kenc1:k1:pLO+eudA2YNtvmOk:XyzpFzAcBCAw639LJahxhg==:NaYm620wjI45Qifvpzs/..."}''', "Un evento en SQLite (child.finished)")
    g.table([
        ["Decisión", "Por qué"],
        ["AES-256-GCM", "Cifra y además detecta cualquier cambio: un texto cifrado modificado no se descifra."],
        ["El cifrado va «atado» a su sitio (run + número de evento)", "Nadie puede copiar el cifrado de un evento a otro."],
        ["La cadena de hashes se calcula sobre el texto <b>sin</b> cifrar", C("verify()") + " sigue funcionando igual, con o sin cifrado."],
        ["Varias claves: " + C("k2:...,k1:..."), "Se cifra con la primera y se descifra con cualquiera. Así se <b>rotan</b> sin perder lo antiguo."],
    ], [7.5, 9.5])
    g.warn(["<b>Si pierdes la clave, pierdes los datos.</b> Guárdala en un gestor de contraseñas y en la configuración segura del servidor, "
            "nunca en el código ni en Git.",
            "El cifrado protege la base de datos (copias de seguridad, un disco robado, alguien con acceso a la BD). No protege de quien "
            "tenga la clave y el servidor a la vez."], "Las claves de cifrado")

    H2("1.5 El panel")
    P(C("http://127.0.0.1:4320/panel") + " es una página servida por la propia API. No contiene datos: pide una clave de API, la guarda solo "
      "mientras la pestaña está abierta y llama a las mismas rutas que cualquier otro programa. Muestra:")
    g.bullets([
        "<b>Gasto</b> por día, agente o modelo, con el total y los tokens, en gráfico y en tabla.",
        "<b>Aprobaciones pendientes</b> con los argumentos, el aviso de datos no confiables (parte 2) y los botones Aprobar / Rechazar con nota.",
        "<b>Runs</b> recientes, filtrables por estado (" + C("waiting") + " incluido).",
    ])
    g.why("<b>¿Por qué sin React ni build?</b> Porque es una página pequeña y así no añade dependencias ni pasos de compilación. "
          "Tiene una política de seguridad estricta (CSP): solo ejecuta su propio JavaScript y solo habla con su propio servidor.")

    # =================================================================
    H1("2. Paso 1: estado waiting, wakeAt e informes de gasto")
    P("El ledger aprende los eventos de los workflows y el estado " + C("waiting") + ". La interfaz " + C("Store") + " gana dos métodos opcionales:")
    g.code('''export type RunStatus = "running" | "completed" | "failed" | "paused" | "waiting";

export interface RunRecord { ...; wakeAt?: string | null }

export interface Store {
  ...
  listDueRuns?(now: string, limit?: number): Promise<RunRecord[]>;   // waiting con wakeAt <= now
  costReport?(query: CostQuery): Promise<CostRow[]>;                // gasto por day | agent | model
}''', "Archivo: packages\\ledger\\src\\types.ts (fragmento)")
    P("En Postgres la migración añade la columna y amplía la restricción de estados (se puede ejecutar sobre una base existente):")
    g.code('''ALTER TABLE kipora_runs ADD COLUMN IF NOT EXISTS wake_at TEXT;
ALTER TABLE kipora_runs DROP CONSTRAINT IF EXISTS kipora_runs_status_check;
ALTER TABLE kipora_runs ADD CONSTRAINT kipora_runs_status_check
  CHECK (status IN ('running', 'completed', 'failed', 'paused', 'waiting'));
CREATE INDEX IF NOT EXISTS kipora_runs_wake_idx ON kipora_runs (wake_at) WHERE status = 'waiting';''', "Archivo: packages\\store-postgres\\src\\schema.ts (fragmento)")
    g.why("El gasto por modelo sale de los eventos " + C("model.responded") + ", que ahora llevan " + C("tokensIn") + " y " + C("tokensOut") +
          " en primer nivel. Así se pueden sumar con SQL, incluso con el cifrado activado.")

    # =================================================================
    H1("3. Paso 2: el motor de workflows")
    P("Todo el motor está en un archivo. " + C("createContext") + " lee los eventos del run, reconstruye qué pasos terminaron, qué esperas hay "
      "y qué señales llegaron, y devuelve el objeto " + C("ctx") + ":")
    g.code_file("packages/core/src/workflow.ts")
    P("En " + C("Kipora") + " se añaden " + C("run()") + " para workflows (mismo método que para agentes: decide por el nombre), " + C("signal()") +
      ", " + C("wakeDue()") + ", " + C("startScheduler()") + " y " + C("executeWorkflow()") + ":")
    g.code('''const stop = control();               // ¿el workflow pidió esperar o se encontró un paso interrumpido?
if (stop instanceof WaitSignal) {
  await this.ledger.append(runId, "run.paused", { reason: `waiting_${stop.wait.reason}`, name: stop.wait.name, ... });
  await this.store.updateRun(runId, { status: "waiting", wakeAt: stop.wait.until ?? null });
  return { ..., wait: stop.wait };
}''', "Archivo: packages\\core\\src\\kipora.ts (fragmento)")
    g.why(["<b>¿Por qué " + C("control()") + " y no solo " + C("catch")  + "?</b> Si el código del workflow tiene un " + C("try/catch") + " que lo atrapa todo, "
           "se «tragaría» la señal de espera y el workflow seguiría como si nada. " + C("control()") + " recuerda que se pidió esperar, "
           "aunque el código lo haya atrapado por error.",
           "<b>Agente hijo que pide aprobación:</b> el padre queda en " + C("waiting") + ". Cuando alguien aprueba al hijo con " + C("decide()") +
           ", Kipora mira el evento " + C("run.started") + " del hijo (lleva " + C("parent") + ") y continúa al padre."])
    g.code_file("packages/core/src/kipora.ts")

    # =================================================================
    H1("4. Paso 3: el cifrado")
    g.code_file("packages/ledger/src/encrypt.ts")
    P("Para crear una clave:")
    g.code("pnpm enc:key k1\n# KIPORA_ENCRYPTION_KEYS=k1:Jx8...   (pégala en .env y guárdala en tu gestor de contraseñas)", "PowerShell")
    g.code('''const base = postgresStore(process.env.KIPORA_PG_URL!);
const store = encryptedStore(base, parseEncryptionKeys(process.env.KIPORA_ENCRYPTION_KEYS));
const kipora = new Kipora({ store, ... });''', "Uso")
    g.tip("Para rotar: crea " + C("k2") + " y pon " + C("KIPORA_ENCRYPTION_KEYS=k2:...,k1:...") + ". Lo nuevo se cifra con k2 y lo antiguo se sigue "
          "leyendo con k1. No quites k1 mientras queden datos cifrados con ella.")

    # =================================================================
    H1("5. Paso 4: la API y el panel")
    g.table([
        ["Ruta nueva", "Permiso", "Qué hace"],
        [C("POST /runs") + " " + C("{ agent | workflow, input }"), C("runs:write"), "Ahora también arranca workflows (valida su " + C("input") + ": 400 si no cumple)."],
        [C("POST /runs/{id}/signals/{nombre}") + " " + C("{ data? }"), C("runs:write"), "Entrega una señal. 409 si ya se entregó o venció."],
        [C("GET /costs?groupBy=day|agent|model&from=&to="), C("runs:read"), "Informe de gasto."],
        [C("GET /runs?status=waiting"), C("runs:read"), "Workflows esperando."],
        [C("GET /panel"), "ninguno", "La página del panel (sin datos)."],
    ], [7.0, 2.8, 7.2])
    g.code_file("packages/server/src/app.ts")
    P(C("startServer") + " arranca el planificador automáticamente (" + C("scheduler: false") + " para desactivarlo):")
    g.code_file("packages/server/src/index.ts")
    P("El panel son tres textos (HTML, CSS y JavaScript) dentro de " + C("panel.ts") + ". Todo lo que viene de la API se escribe con "
      + C("textContent") + ", nunca como HTML, para que un dato malicioso no pueda inyectar código en la página.")
    g.code_file("packages/server/src/panel.ts")

    # =================================================================
    H1("6. Paso 5: los tests")
    g.table([
        ["Test", "Qué demuestra"],
        ["pasos", "Se ejecutan una vez; un paso fallido sigue fallido al reanudar; reintentos; valores JSON; validación de entrada."],
        ["nombres y StepError", "Un nombre repetido falla con un mensaje claro; " + C("StepError") + " se puede atrapar."],
        ["paso unsafe interrumpido", "Pausa sin repetir; " + C("resume({ unsafe: \"skip\" })") + " continúa sin hacerlo."],
        ["sleep + wakeDue", "Espera 3 días (reloj simulado), otra instancia la despierta, la cadena verifica."],
        ["señales", "Entrega, segunda entrega rechazada, plazo vencido, señal que llega antes de tiempo."],
        ["agente hijo", "El hijo pide aprobación, el padre espera; tras " + C("decide()") + " el padre termina solo."],
        ["cifrado", "En la BD no hay texto plano; rotación de claves; un cifrado movido o cambiado no se descifra."],
        ["Postgres", "Workflow cifrado que duerme, otra instancia lo despierta, y el informe de gasto lo ve."],
        ["API", "Workflow + señal + 409, informes de gasto, panel sin clave pero con CSP y sin datos."],
    ], [4.6, 12.4])
    g.code_file("packages/core/test/workflow.test.ts")
    g.check([C("pnpm test") + " → " + C("Test Files  13 passed (13)") + " y " + C("Tests  118 passed (118)") + " (con Postgres arrancado).",
             "Los tests de esperas usan un reloj simulado: no esperan días de verdad."])

    # =================================================================
    H1("7. Paso 6: probarlo")
    g.code("pnpm demo:workflow", "PowerShell")
    P("La demo (sin conexión, con la base cifrada) recorre el workflow completo. La espera es de 2 segundos en lugar de 3 días:")
    g.code('''=== 2. Pasa el tiempo; el planificador lo despierta (wakeDue) ===
  Estado: waiting · espera al agente hijo run_1bb77a74-...
=== 3. El agente hijo quiere enviar un email: pide aprobación ===
  enviar_email {"pedidoId":"1234","asunto":"¿Todo bien con tu pedido?",...}
  Aprobado → email enviado (1) · el workflow sigue: waiting, espera la valoración
=== 4. Llega la valoración del cliente (una señal) ===
  Estado: completed · resultado {"pedidoId":"1234","emailEnviado":true,"nota":5}
=== 6. Lo que hay de verdad en la base de datos (cifrado) ===
  runs.input = {"_enc":"kenc1:demo:pLO+eudA2YNtvmOk:XyzpFzAcBCAw639LJahxhg==:NaYm620w...''')
    H2("Con la API y el panel")
    g.code('''pnpm enc:key k1             # opcional: pega KIPORA_ENCRYPTION_KEYS en .env
pnpm api
# Kipora API en http://127.0.0.1:4320 · ... · ledger SQLite cifrado
# Panel: http://127.0.0.1:4320/panel''', "PowerShell")
    g.code('''$h = @{ Authorization = "Bearer $k" }
$b = [Text.Encoding]::UTF8.GetBytes('{"workflow":"seguimiento_pedido","input":{"pedidoId":"1234","espera":"1m"}}')
$run = Invoke-RestMethod -Method Post -Uri http://127.0.0.1:4320/runs -Headers $h -ContentType "application/json; charset=utf-8" -Body $b
$run.wait            # espera "esperar_entrega" hasta dentro de 1 minuto
# ... al minuto el planificador lo despierta; el agente pide aprobar el email (míralo en el panel)
$s = [Text.Encoding]::UTF8.GetBytes('{"data":{"nota":4}}')
Invoke-RestMethod -Method Post -Uri "http://127.0.0.1:4320/runs/$($run.id)/signals/valoracion" -Headers $h `
  -ContentType "application/json; charset=utf-8" -Body $s''', "PowerShell")
    g.tip("El panel se probó en el navegador al escribir esta guía: gasto por día y por agente, la aprobación pendiente con sus argumentos, "
          "y al pulsar Aprobar el run continuó.")

    # =================================================================
    H1("8. Si algo falla")
    g.table([
        ["Síntoma", "Causa probable y solución"],
        [C('Step name "x" is used twice'), "Dos pasos con el mismo nombre. Si están en un bucle, pon el índice en el nombre: " + C("`enviar_${i}`") + "."],
        ["Un paso se ejecuta dos veces", "Seguramente no está dentro de " + C("ctx.step") + ", o el nombre cambia entre ejecuciones (usa nombres fijos)."],
        ["El workflow no despierta", "No hay planificador: " + C("startServer") + " lo arranca; en un script, llama " + C("kipora.wakeDue()") + " o " + C("startScheduler()") + "."],
        [C("violates check constraint kipora_runs_status_check"), "La base de Postgres es antigua: ejecuta " + C("pnpm db:migrate") + "."],
        [C('Cannot decrypt: key "k1" is not configured'), "Falta esa clave en " + C("KIPORA_ENCRYPTION_KEYS") + " (¿la quitaste al rotar?)."],
        [C("409 Signal ... already delivered"), "Cada señal se entrega una vez por run. Usa otro nombre para una segunda respuesta."],
        ["El panel dice «Clave no válida»", "La clave no está en " + C("KIPORA_API_KEYS") + ", o la API se reinició con otras claves."],
    ], [6.2, 10.8])

    # =================================================================
    H1("9. La Fase 2, completa")
    g.table([
        ["Parte", "Contenido", "Estado"],
        ["1", "Aprobación humana · avisos · API HTTP con claves", "<b>Hecho</b>"],
        ["2", "Datos no confiables (prompt injection) · peticiones web seguras (anti-SSRF)", "<b>Hecho</b>"],
        ["3", "Workflows durables · cifrado en reposo · panel de costos y aprobaciones", "<b>Hecho</b> (esta guía)"],
    ], [1.3, 11.7, 4.0])
    P("Lo que queda para más adelante (Fase 3 y siguientes): memoria entre conversaciones (hecho en la Fase 3, parte 1), evaluaciones automáticas de los agentes, "
      "varios usuarios/empresas en la misma instalación (multi-tenant) y el borrado de datos personales (RGPD) compatible con un ledger que no se borra.")

    g.build(out, "Kipora · Fase 2 · Parte 3", "Workflows durables, cifrado en reposo y panel de costos")
