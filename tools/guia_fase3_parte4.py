# -*- coding: utf-8 -*-
"""Guía pedagógica: Fase 3, partes 4 y 5 — viaje en el tiempo, MCP, sandbox de código, firma del ledger e inspector web."""
from pathlib import Path
from pdfkit import Guide, C, diagram


def build(root: Path, out: Path):
    g = Guide(root, "Kipora · Fase 3 · Partes 4 y 5")
    P, H1, H2 = g.P, g.H1, g.H2

    g.cover("Kipora",
            "Fase 3 · Partes 4 y 5<br/>Viajar en el tiempo, abrirse al mundo y firmar",
            "Depurador «viaje en el tiempo» y bifurcaciones · herramientas MCP · sandbox de código<br/>Firma Ed25519 del ledger · inspector de runs en el panel",
            "Probada en Windows 11 · Node 24 · pnpm 12")

    # =================================================================
    H1("0. Antes de empezar")
    P("Con esta guía se cierra la Fase 3. Son dos partes en una, porque comparten una idea: <b>el ledger ya lo sabe todo</b>. "
      "Si cada paso del agente está apuntado (qué vio el modelo, qué contestó, qué devolvió cada herramienta), podemos "
      "<b>volver atrás</b> para entender un fallo, <b>bifurcar</b> para probar otra cosa sin repetir lo que ya funcionó, y "
      "<b>firmar</b> ese registro para que nadie pueda reescribirlo. Y ya que el agente es auditable, podemos dejarle usar "
      "herramientas de terceros (MCP) y ejecutar código, con las mismas reglas de siempre.")
    g.table([
        ["Construimos", "Para qué"],
        ["<b>Línea de tiempo</b> (" + C("kipora.timeline()") + ")", "Cada evento del ledger como un paso legible, con la conversación tal y como la veía el modelo en ese momento."],
        ["<b>Bifurcar</b> (" + C("kipora.fork()") + ")", "Un run nuevo que reutiliza los pasos hasta un punto y sigue desde ahí con otro modelo u otras instrucciones."],
        ["<b>Cliente MCP</b> (" + C("mcpTools()") + ")", "Las herramientas de cualquier servidor MCP (GitHub, Postgres, ficheros...) como herramientas de Kipora."],
        ["<b>Sandbox de código</b> (" + C("codeTool()") + ")", "El agente escribe JavaScript y lo ejecuta en un proceso aislado: sin red, sin ficheros, con límites."],
        ["<b>Firma del ledger</b>", "Ed25519 sobre la cabeza de la cadena al final de cada ejecución. " + C("pnpm ledger:verify") + " lo comprueba sin servidor."],
        ["<b>Inspector</b> en el panel", "Un deslizador para recorrer el run, bifurcar desde cualquier paso, ver la firma y descargar el export."],
    ], [4.8, 12.2])

    # =================================================================
    H1("1. Las ideas clave")
    H2("1.1 El viaje en el tiempo sale gratis del ledger")
    g.analogy("La caja negra de un avión: no sirve para volar, sirve para saber qué pasó. Pero la nuestra es mejor: además de "
              "reproducir el vuelo, nos deja <b>repetirlo desde el minuto 12 con otro piloto</b> y comparar.", "La caja negra")
    P("Desde la Fase 1, " + C("execute()") + " reconstruye el estado leyendo el ledger: si un paso ya tiene su respuesta apuntada "
      "(" + C("model:2") + ", " + C("tool:2:0") + "), la usa en lugar de volver a llamar al modelo o a la herramienta. Eso era para "
      "sobrevivir a caídas. Ahora lo aprovechamos para dos cosas más:")
    g.bullets([
        "<b>Mirar</b>: " + C("buildTimeline(events)") + " convierte los eventos en pasos («qwen pide consultar_pedido», «consultar_pedido devolvió...») "
        "y " + C("conversationAt(t, seq)") + " devuelve los mensajes que el modelo tenía delante justo después de ese evento.",
        "<b>Bifurcar</b>: " + C("fork(runId, { atSeq, model, instructions })") + " crea un run nuevo, le copia los eventos hasta " + C("atSeq") +
        " y lo ejecuta. Lo copiado se reproduce (sin llamadas, sin efectos); solo lo que viene después es nuevo.",
    ])
    g.drawing(diagram(17, 3.6, {
        "a": (0.0, 1.9, 2.5, 1.2, "run.started", "«¿mi pedido?»", "#EEF3FB"),
        "b": (3.1, 1.9, 2.7, 1.2, "qwen responde", "pide consultar_pedido", "#EEF3FB"),
        "c": (6.4, 1.9, 2.7, 1.2, "tool.completed", "«enviado, SEUR»", "#EEF3FB"),
        "d": (10.9, 1.9, 3.2, 1.2, "qwen responde", "«no sé nada» (mal)", "#FBEEEE"),
        "e": (10.9, 0.1, 3.2, 1.2, "llama responde", "«enviado con SEUR» (bien)", "#EEF8EE"),
        "f": (14.6, 0.1, 2.4, 1.2, "run nuevo", "soporte~llama", "#EEF8EE"),
    }, [("a", "b", ""), ("b", "c", ""), ("c", "d", ""), ("c", "e", "rama"), ("e", "f", "")]),
        "Arriba, el run original. Abajo, la rama desde el paso 5: los pasos 1-5 se copian del ledger; solo el 6 en adelante es nuevo (con otro modelo).")
    P("Reglas al copiar (para que la rama sea coherente):")
    g.bullets([
        "Se quitan los eventos de «final» (" + C("run.completed") + ", " + C("run.failed") + ", " + C("run.paused") + ", " +
        C("run.resumed") + ", " + C("run.signed") + ", avisos): la rama decide su propio final.",
        "Se quita una herramienta <b>a medias</b> (" + C("tool.called") + " sin resultado) y una aprobación <b>sin decidir</b>: se volverán a hacer/pedir.",
        "Si cambias de modelo, se quitan las escaladas (" + C("model.escalated") + "): el nuevo modelo empieza en su primer nivel.",
        "El dinero no se cuenta dos veces: en la copia, " + C("costUsd") + " y los tokens van a 0 y lo original queda en " + C("copied") +
        ". El coste de la rama es solo lo nuevo.",
        "Solo se puede bifurcar en un punto <b>limpio</b> (" + C("forkable") + "): el inicio, una respuesta válida del modelo o el resultado de una herramienta.",
    ])
    g.why("¿Por qué una rama y no «rebobinar» el run original? Porque el ledger es de solo añadir: borrar el final del run original "
          "rompería la cadena y la auditoría. La rama es un run nuevo, con " + C("forkedFrom: { runId, seq }") + " en su " +
          C("run.started") + ": se ve de dónde viene y los dos quedan intactos.")

    H2("1.2 MCP: el enchufe universal de herramientas")
    g.analogy("Si la parte 3 fue «el enchufe universal de modelos», MCP (Model Context Protocol) es el de herramientas: cientos de "
              "servicios (GitHub, Slack, Postgres, Notion, ficheros...) publican un servidor MCP, y cualquier agente que hable MCP puede usarlos.",
              "Una regleta")
    P("Kipora habla MCP de dos formas: <b>stdio</b> (el servidor es un programa que Kipora arranca, lo más común) y <b>HTTP</b> "
      "(un servidor remoto, «Streamable HTTP»). La conversación es JSON-RPC: " + C("initialize") + " → " + C("tools/list") +
      " → " + C("tools/call") + ".")
    g.code('''const gh = McpClient.stdio({
  command: "npx", args: ["-y", "@modelcontextprotocol/server-github"],
  env: { GITHUB_PERSONAL_ACCESS_TOKEN: process.env.GITHUB_TOKEN! },   // SOLO lo que necesita
});
const tools = await mcpTools(gh, {
  prefix: "gh",                                   // gh_search_issues, gh_create_issue...
  include: ["search_issues", "create_issue"],     // dale al agente solo lo que necesita
  policies: { create_issue: { approval: true } }, // crear una issue: con aprobación humana
});
agent({ name: "triaje", tools, ... })''')
    g.warn(["<b>Un servidor MCP es código de terceros.</b> Por eso los valores por defecto son prudentes:",
            "Por stdio, el servidor <b>no hereda tu entorno</b>: solo PATH y unas pocas variables del sistema, más lo que pongas en " + C("env") +
            ". Tus claves de OpenAI o de la base de datos no le llegan (hay un test que lo comprueba).",
            "Sus resultados son <b>" + C("untrusted") + "</b>: pueden traer instrucciones escondidas (inyección). Leer de un servidor MCP «mancha» el run "
            "y las herramientas peligrosas pasan a pedir aprobación, igual que con una web (Fase 2, parte 3).",
            "Una herramienta es <b>" + C("unsafe") + "</b> salvo que el servidor la marque de solo lectura (" + C("readOnlyHint") +
            ") o tú digas otra cosa con " + C("effects") + ".",
            "Por HTTP sin cifrar solo se permite " + C("localhost") + "; a cualquier otro sitio, " + C("https") + "."], "Seguridad MCP")
    P("El esquema de argumentos lo da el servidor en JSON Schema. Zod 4 lo convierte (" + C("z.fromJSONSchema") + "), así que Kipora "
      "<b>valida los argumentos antes de llamar</b>, igual que con tus herramientas; y al modelo se le da el esquema original del servidor "
      "(nuevo campo " + C("Tool.jsonSchema") + ").")

    H2("1.3 Un sandbox para el código que escribe el agente")
    P("Los modelos son malos con la aritmética exacta, las fechas o un CSV de 500 filas, y buenos escribiendo código que lo hace. "
      + C("codeTool()") + " le da al agente una herramienta " + C("run_code") + ": escribe el cuerpo de una función, " + C("return") +
      " el resultado, y Kipora lo ejecuta en un proceso nuevo que muere al terminar.")
    g.table([
        ["Capa", "Qué impide"],
        [C("--permission") + " (modelo de permisos de Node)", "Leer o escribir ficheros, lanzar procesos, crear workers, cargar addons nativos."],
        [C("--disallow-code-generation-from-strings"), C("eval") + " y " + C("new Function") + " en todo el proceso: cierra el truco clásico para escapar de " + C("vm") + "."],
        ["Contexto " + C("vm") + " vacío", "El código solo ve JavaScript puro: ni " + C("require") + ", ni " + C("process") + ", ni " + C("fetch") + "."],
        ["Bloqueo de red", "El modelo de permisos de Node 24 <b>no cubre la red</b>: el runner bloquea " + C("net") + ", " + C("http") + ", " + C("dns") + "... y borra " + C("fetch") + "/" + C("WebSocket") + " antes de empezar."],
        ["Límites", "Tiempo (se mata el proceso), memoria (" + C("--max-old-space-size") + "), tamaño de la salida, entorno mínimo (sin tus claves)."],
    ], [5.8, 11.2])
    g.warn("Estas capas están probadas contra los escapes conocidos (hay diez en los tests), pero un proceso de Node no es una frontera "
           "tan fuerte como el kernel. Si el código puede venir de gente en la que no confías (varios clientes en la misma máquina), usa "
           + C("runtime: \"docker\"") + ": el mismo runner dentro de un contenedor con " + C("--network none") + ", sistema de ficheros de "
           "solo lectura, sin capacidades, usuario sin privilegios y límites de memoria, CPU y procesos.", "Hasta dónde llega")

    H2("1.4 Firmar el ledger: quién controla la base de datos ya no basta")
    P("La cadena de hashes detecta si alguien cambia <b>un</b> evento. Pero quien controla la base de datos podría cambiarlo y "
      "<b>recalcular todos los hashes siguientes</b>: la cadena volvería a cuadrar. La firma cierra ese hueco.")
    g.analogy("El notario: no guarda tus papeles, pero sella la última página. Si alguien reescribe el documento y vuelve a numerar "
              "las páginas, el sello ya no corresponde, y sin el sello del notario no se puede rehacer.", "El sello del notario")
    g.bullets([
        "Al final de cada ejecución (completado, fallido, en pausa, esperando), Kipora firma la cabeza de la cadena con una clave "
        "<b>Ed25519 que no vive en la base de datos</b> y lo apunta como evento " + C("run.signed") + ".",
        "Se firma " + C("kipora-ledger-v1|run|hasta-seq|hash|fecha|clave") + ": el run, hasta qué evento y su hash.",
        "Con la clave pública, cualquiera comprueba la firma: " + C("kipora.verify()") + ", la API (" + C("/runs/:id/verify") + ") o "
        + C("pnpm ledger:verify run.json") + " sobre un export, sin servidor ni base de datos.",
        "Rotar claves: firma con la nueva y deja las públicas antiguas en " + C("KIPORA_VERIFY_KEYS") + " (separadas por comas).",
    ])
    g.why("¿Por qué firmar al final de cada ejecución y no cada evento? Firmar la cabeza cubre todo lo anterior (cada evento "
          "incluye el hash del previo), cuesta un evento por ejecución y la firma se hace dentro del candado del run: nada puede "
          "colarse entre el último evento y la firma.")

    # =================================================================
    H1("2. Paso 1: la línea de tiempo")
    P("Un recorrido por los eventos que acumula coste y tokens y decide, para cada uno, qué mensaje añade a la conversación y si es un punto "
      "limpio para bifurcar.")
    g.code_file("packages/core/src/timeline.ts")

    H1("3. Paso 2: bifurcar")
    P("Dentro de " + C("Kipora") + ": valida el punto, registra la variante (" + C("soporte~llama") + ") si cambias modelo o "
      "instrucciones, copia el prefijo con las reglas de la sección 1.1 y llama al mismo " + C("execute()") + " de siempre.")
    g.code('''const r = await kipora.run("soporte", "¿Dónde está mi pedido 1234?");
const t = await kipora.timeline(r.id);
const punto = t.steps.find((s) => s.type === "tool.completed")!;      // justo después de consultar el pedido
const rama = await kipora.fork(r.id, { atSeq: punto.seq, model: "ollama/llama3.1:8b", label: "llama" });
// rama.output: lo que habría contestado llama con la misma información''')
    g.tip("Una rama de una rama parte de la variante que ejecutó (si sigue registrada), así puedes ir afinando: primero otro "
          "modelo, luego otras instrucciones sobre ese modelo.")

    H1("4. Paso 3: el cliente MCP")
    g.code_file("packages/core/src/mcp.ts")

    H1("5. Paso 4: el sandbox")
    g.code_file("packages/core/src/sandbox.ts")

    H1("6. Paso 5: la firma")
    g.code_file("packages/ledger/src/sign.ts")
    P("Y en " + C("Kipora") + ", dos opciones nuevas:")
    g.code('''new Kipora({
  ...,
  signer: parseSigningKey(process.env.KIPORA_SIGNING_KEY),   // firma al final de cada ejecución
  verifyKeys: process.env.KIPORA_VERIFY_KEYS,                // públicas antiguas, tras rotar
});''')

    H1("7. Paso 6: la API y el inspector")
    g.table([
        ["Ruta", "Permiso", "Qué hace"],
        [C("GET /runs/:id/timeline"), C("runs:read"), "La línea de tiempo."],
        [C("POST /runs/:id/fork"), C("runs:write"), C("{ atSeq?, model?, instructions?, label? }") + " → el run nuevo (201)."],
        [C("GET /runs/:id/export"), C("runs:read"), "El run y sus eventos en un JSON (" + C("kipora-run/1") + ") para archivar o dar a un auditor."],
        [C("GET /runs/:id/verify"), C("runs:read"), "Cadena de hashes <b>y firmas</b> (" + C("signatures: { count, valid, lastSignedSeq }") + ")."],
    ], [4.6, 2.6, 9.8])
    P("En el panel, el id de cada run es ahora un enlace que abre el <b>inspector</b>: la lista de pasos, un deslizador para moverse "
      "por ellos, la conversación en ese punto, el sello de verificación (« Íntegro · firmado hasta el evento 8 »), el botón de export "
      "y, en los pasos limpios, el formulario para bifurcar. Todo con " + C("textContent") + " (nada de HTML del run se interpreta) "
      "y la misma política de seguridad estricta de la Fase 2.")

    # =================================================================
    H1("8. Paso 7: los tests")
    g.table([
        ["Fichero", "Qué comprueba"],
        [C("timetravel.test.ts"), "Pasos y conversación; la rama no repite herramientas ni llamadas; no se cuenta el coste dos veces; firma, export y un ledger reescrito con hashes recalculados que la firma delata."],
        [C("mcp.test.ts"), "Un servidor MCP falso: handshake, paginación, errores, que no recibe tus secretos, efectos y confianza, validación de argumentos, HTTP con JSON y con eventos (SSE)."],
        [C("sandbox.test.ts"), "Resultado y logs, diez intentos de escape, bucles infinitos, memoria, tamaño de salida, entorno limpio y el comando de Docker."],
        [C("api.test.ts"), "Las rutas nuevas con sus permisos y errores."],
    ], [4.2, 12.8])
    g.check(C("pnpm test") + " → " + C("Test Files  19 passed (19)") + " y " + C("Tests  187 passed (187)") + ".")

    # =================================================================
    H1("9. Probarlo")
    g.code('''pnpm sign:key k1          # crea el par de claves: pega KIPORA_SIGNING_KEY en .env (la privada, solo en el servidor)
pnpm api                  # "ledger SQLite y firmado (clave k1)"
# en el panel: abre un run → mueve el deslizador → "Descargar export"
pnpm ledger:verify run_xxx.json --keys "k1:MCow..."''', "PowerShell")
    g.code('''Run run_xxx: 9 events
  Hash chain:  ✔ intact
  Signatures:  1 found · ✔ valid, cover events 1..8''', "pnpm ledger:verify")
    g.warn("La clave privada se muestra una sola vez. Guárdala en tu gestor de secretos o en el " + C(".env") + " del servidor, "
           "nunca en Git. La pública (" + C("KIPORA_VERIFY_KEYS") + ") sí puedes repartirla.", "La clave de firma")

    # =================================================================
    H1("10. Si algo falla")
    g.table([
        ["Síntoma", "Causa probable y solución"],
        [C("Event N is not a point a run can branch from"), "Ese paso no es limpio (por ejemplo, " + C("model.requested") + "). En el panel solo aparece el formulario en los pasos válidos."],
        [C("Run ... is still running"), "No se bifurca un run en marcha: espera a que pare (o reanúdalo)."],
        [C("MCP server exited (...)"), "El servidor MCP no arrancó: falta el programa, o necesita una variable que no le has pasado en " + C("env") + "."],
        [C("MCP over plain http is only allowed to localhost"), "Usa la dirección " + C("https://") + " del servidor."],
        [C("The code never finished"), "El código esperó algo que nunca llega (una promesa sin resolver)."],
        [C("unknown signing key") + " al verificar", "Falta la pública de esa clave en " + C("KIPORA_VERIFY_KEYS") + " (¿rotaste?)."],
        [C("event N no longer has the signed hash"), "Alguien cambió el ledger después de firmarlo. Es justo lo que la firma debe detectar."],
    ], [6.2, 10.8])

    # =================================================================
    H1("11. Fase 3 completa · qué viene")
    g.table([
        ["Parte", "Contenido", "Estado"],
        ["1", "Conversaciones · bases de conocimiento (RAG) · memoria por cliente", "<b>Hecho</b>"],
        ["2", "Evaluaciones: casos, comprobaciones, juez, comparar y la puerta", "<b>Hecho</b>"],
        ["3", "Todos los proveedores · precios al día · el más barato y el mejor", "<b>Hecho</b>"],
        ["4", "Depurador «viaje en el tiempo» y bifurcaciones sobre el ledger", "<b>Hecho</b> (esta guía)"],
        ["5", "MCP, sandbox de código, firma del ledger e inspector web", "<b>Hecho</b> (esta guía)"],
        ["Fase 4", "Varios clientes en un mismo Kipora (multi-tenant) y borrado RGPD compatible con un ledger de solo añadir", "<b>Hecho</b> (" + C("Kipora_Fase4_Guia.pdf") + ")"],
    ], [1.6, 11.4, 4.0])

    g.build(out, "Kipora · Fase 3 · Partes 4 y 5", "Viaje en el tiempo, MCP, sandbox, firma del ledger e inspector")
