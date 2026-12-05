# -*- coding: utf-8 -*-
"""Guía pedagógica: cómo construir la Fase 1 de Kipora paso a paso."""
from pathlib import Path
from reportlab.lib.units import cm
from pdfkit import Guide, C, diagram


def build(root: Path, out: Path):
    g = Guide(root, "Kipora · Fase 1 · Guía de construcción")
    P, H1, H2, H3 = g.P, g.H1, g.H2, g.H3

    g.cover("Kipora",
            "Construye tu propio framework de agentes de IA<br/>con registro durable y auditable",
            "Fase 1 · Guía paso a paso para principiantes<br/>TypeScript · Node.js · Zod · SQLite · Ollama · Claude",
            "Probada en Windows 11 · Node 24 · pnpm 12 · Ollama con qwen2.5:14b")

    # =================================================================
    H1("0. Antes de empezar")
    P("Esta guía explica, desde cero, cómo construir la <b>Fase 1 de Kipora</b>: un pequeño <i>framework</i> "
      "(una base de código reutilizable) para crear <b>agentes de inteligencia artificial</b>. No hace falta que sepas "
      "qué es un agente ni cómo funciona un modelo de lenguaje: lo explicamos todo por el camino.")
    P("Al terminar tendrás un proyecto que:")
    g.bullets([
        "Permite crear <b>agentes</b> que conversan y usan <b>herramientas</b> (consultar una base de datos, enviar un email...).",
        "Elige automáticamente el <b>modelo de IA</b>: primero uno gratis en tu PC (Ollama) y, si falla, uno en la nube (Claude).",
        "Controla el <b>gasto</b> con presupuestos por ejecución.",
        "<b>Registra cada paso</b> en un libro de registro (<i>ledger</i>) a prueba de manipulaciones.",
        "Si el programa se cae a mitad de una tarea, <b>continúa donde iba</b> sin repetir nada peligroso.",
    ])
    H2("Cómo leer esta guía")
    g.bullets([
        "Los capítulos 1 y 2 son <b>teoría</b>: qué vamos a construir y por qué. Léelos aunque tengas prisa.",
        "Del capítulo 3 al 12 hay <b>pasos prácticos</b>. Cada paso termina con un recuadro verde "
        "<i>Comprueba que funciona</i>. No sigas hasta que funcione.",
        "Los recuadros azules (<i>¿Por qué?</i>) explican las decisiones de diseño. Los amarillos son advertencias.",
        "Todo el código aparece completo. También está en la carpeta " + C("C:\\Source\\Kipora") + ".",
    ])
    H2("Idiomas del proyecto")
    P("Kipora es un proyecto latino, pero sigue las convenciones internacionales del software:")
    g.bullets([
        "<b>En inglés</b>: nombres en el código (variables, funciones, tipos), comentarios nuevos, mensajes de commit y nombres de ramas. "
        "Así cualquier desarrollador del mundo puede leer y contribuir.",
        "<b>En español</b>: estas guías, la documentación para usuarios y los ejemplos de negocio (" + C("consultar_pedido") + ", " + C("pedidos") + "...).",
        "La primera versión tenía comentarios en español; en el Paso 9 (capítulo 12) se pasaron todos a inglés. Los nombres de negocio de los ejemplos siguen en español.",
    ])
    H2("Vocabulario mínimo")
    g.table([
        ["Palabra", "Qué significa"],
        ["<b>LLM / modelo</b>", "<i>Large Language Model</i>. Un programa que, dado un texto, escribe la continuación más probable. Claude, GPT, Qwen o Llama son modelos."],
        ["<b>Proveedor</b>", "Quien ejecuta el modelo: Anthropic (Claude), OpenAI, o tú mismo con Ollama en tu PC."],
        ["<b>Token</b>", "El trozo de texto con el que trabaja el modelo. Aproximadamente ¾ de una palabra. Se paga por tokens."],
        ["<b>Prompt</b>", "Las instrucciones y mensajes que le enviamos al modelo."],
        ["<b>Agente</b>", "Un programa que deja al modelo decidir qué hacer en varios pasos, usando herramientas, hasta terminar una tarea."],
        ["<b>Tool (herramienta)</b>", "Una función de tu código que el modelo puede pedir que se ejecute, por ejemplo " + C("consultar_pedido") + "."],
        ["<b>Run (ejecución)</b>", "Una tarea concreta de un agente, desde la pregunta hasta la respuesta final."],
        ["<b>Ledger</b>", "Libro de registro donde se apunta cada paso de cada run, en orden y sin poder borrar."],
        ["<b>Hash</b>", "Una «huella digital» de un texto: si cambia una sola letra, la huella cambia por completo."],
        ["<b>Monorepo</b>", "Un único repositorio que contiene varios paquetes relacionados."],
    ], [3.6, 13.4])

    # =================================================================
    H1("1. Las ideas clave")
    H2("1.1 ¿Qué es un agente?")
    P("Un modelo de lenguaje, por sí solo, solo sabe <b>escribir texto</b>. No puede mirar tu base de datos ni enviar un "
      "email. Un <b>agente</b> le da esa capacidad con un truco sencillo:")
    g.steps([
        "Le decimos al modelo qué <b>herramientas</b> existen (nombre, descripción y qué datos necesitan).",
        "Si el modelo necesita una, en lugar de responder escribe algo como: <i>«llama a consultar_pedido con pedidoId = 1234»</i>.",
        "Nuestro código ejecuta esa función de verdad y le devuelve el resultado al modelo.",
        "El modelo lee el resultado y decide: ¿otra herramienta, o ya puedo responder?",
        "Se repite hasta que el modelo responde sin pedir herramientas. Ese es el final del <i>run</i>.",
    ])
    g.drawing(diagram(17, 6.2, {
        "u": (0.2, 4.3, 3.4, 1.4, "Usuario", "«¿Dónde está mi\npedido 1234?»", "#ffffff"),
        "m": (6.3, 4.3, 4.2, 1.4, "Modelo (LLM)", "decide el siguiente paso", "#ebeaf6"),
        "t": (6.3, 0.4, 4.2, 1.4, "Tool", "consultar_pedido(1234)", "#f7eddf"),
        "r": (13.4, 4.3, 3.4, 1.4, "Respuesta", "«Está enviado\ncon Correos»", "#e6efe9"),
    }, [("u", "m", "pregunta"), ("m", "t", "pide una tool", 14), ("t", "m", "resultado", 14), ("m", "r", "responde")]),
        "El ciclo del agente: el modelo pide herramientas hasta que puede responder.")

    H2("1.2 El problema que resuelve Kipora")
    P("Ese ciclo es fácil de programar en 50 líneas. Lo difícil aparece en un sistema real:")
    g.bullets([
        "<b>¿Y si el programa se cae en mitad del ciclo?</b> Un corte de luz, un reinicio del servidor... ¿Repetimos todo? "
        "Si ya se había enviado un email, el cliente recibiría dos.",
        "<b>¿Y si el modelo está caído o tarda demasiado?</b> Necesitamos un plan B automático.",
        "<b>¿Cuánto nos está costando?</b> Un agente que entra en un bucle puede gastar mucho dinero en minutos.",
        "<b>¿Qué hizo exactamente el agente?</b> Si un cliente reclama, hay que poder demostrar cada paso.",
    ])
    P("La idea central de Kipora responde a las cuatro preguntas a la vez: <b>cada paso se apunta en un registro "
      "antes de seguir</b>. Ese registro se llama <b>ledger</b>.")
    g.analogy([
        "Los incas no tenían escritura, pero llevaban la contabilidad de un imperio con los <b>quipus</b>: cuerdas con "
        "nudos. Cada nudo era un dato, en orden. El nombre <b>Kipora</b> viene de ahí (quipu + ágora).",
        "Nuestro ledger es un quipu digital: cada evento es un nudo, y cada nudo está «atado» al anterior mediante un hash. "
        "Si alguien cambia un nudo antiguo, la cuerda deja de cuadrar y se nota."])

    H2("1.3 Cómo el ledger permite continuar tras una caída")
    P("Imagina que el agente va por el paso 5 y el programa se cae. Al reanudar, Kipora vuelve a recorrer el ciclo "
      "desde el principio, pero <b>antes de cada paso mira el ledger</b>:")
    g.bullets([
        "¿Este paso ya está apuntado como terminado? → Usa el resultado apuntado. No llama al modelo (gratis) ni repite la herramienta.",
        "¿No está? → Lo ejecuta de verdad y lo apunta.",
    ])
    P("Así, los pasos 1 a 4 se «reproducen» en milisegundos y solo el 5 se ejecuta de nuevo. Esta técnica se llama "
      "<b>event sourcing</b> con <b>replay</b>, y es la misma que usan sistemas profesionales como Temporal.")
    g.warn(["Hay un caso delicado: la herramienta se <b>empezó</b> (apuntamos <i>tool.called</i>) pero el programa se cayó antes de "
            "apuntar que <b>terminó</b>. ¿Se envió el email o no? No lo sabemos.",
            "Por eso cada herramienta declara su tipo de efecto: " + C("read") + " (solo lee, se repite sin miedo), " +
            C("idempotent") + " (se repite con la misma clave y el sistema externo no duplica) o " + C("unsafe") +
            " (Kipora se detiene y un humano decide)."], "El caso peligroso")

    H2("1.4 La cadena de hashes")
    P("Un <b>hash</b> SHA-256 convierte cualquier texto en 64 caracteres. Mismo texto → mismo hash. Una letra distinta → un hash "
      "totalmente distinto. Cada evento guarda el hash del evento anterior y su propio hash, calculado sobre su contenido "
      "<b>más</b> el hash anterior:")
    g.drawing(diagram(17, 3.0, {
        "a": (0.1, 0.6, 3.7, 1.8, "Evento 1", "run.started\nprev: GENESIS · hash: 6eaa…", "#ebeaf6"),
        "b": (4.5, 0.6, 3.7, 1.8, "Evento 2", "model.requested\nprev: 6eaa… · hash: 1c44…", "#ebeaf6"),
        "c": (8.9, 0.6, 3.7, 1.8, "Evento 3", "model.responded\nprev: 1c44… · hash: 0a43…", "#ebeaf6"),
        "d": (13.3, 0.6, 3.6, 1.8, "Evento 4", "tool.called\nprev: 0a43… · hash: 8e30…", "#ebeaf6"),
    }, [("a", "b", ""), ("b", "c", ""), ("c", "d", "")]),
        "Si alguien modifica el evento 2, su hash ya no coincide, y el «prev» del evento 3 tampoco.")
    P("Para comprobar la cadena, " + C("verify()") + " recalcula todos los hashes desde el principio. Si alguno no coincide, "
      "dice exactamente en qué evento se rompió.")

    H2("1.5 El router de modelos")
    P("En lugar de atar el agente a un solo modelo, le damos una <b>lista ordenada</b>, del más barato al más capaz. "
      "Kipora empieza por el primero y <b>sube de nivel</b> (escala) si:")
    g.bullets([
        "<b>error</b>: el proveedor no responde o devuelve un error (caído, sin conexión, error 5xx).",
        "<b>timeout</b>: tarda más del tiempo máximo.",
        "<b>invalid_output</b>: el modelo se equivoca dos veces seguidas con los datos de una herramienta.",
    ])
    g.drawing(diagram(17, 2.6, {
        "l": (0.2, 0.5, 4.6, 1.6, "Nivel 1: local", "Ollama · qwen2.5:14b · 0 USD", "#e6efe9"),
        "h": (6.2, 0.5, 4.6, 1.6, "Nivel 2: nube barata", "Claude Haiku", "#ebeaf6"),
        "s": (12.2, 0.5, 4.6, 1.6, "Nivel 3: nube potente", "Claude Sonnet", "#f7eddf"),
    }, [("l", "h", "si falla"), ("h", "s", "si falla")]))
    P("Con la opción " + C('privacy: "local-only"') + " Kipora descarta todos los modelos de la nube: los datos sensibles "
      "nunca salen de tu máquina, aunque eso signifique que la tarea falle.")

    # =================================================================
    H1("2. La arquitectura")
    P("Kipora es un <b>monorepo</b> con cuatro paquetes. Cada uno tiene <b>una sola responsabilidad</b> y solo conoce a los que "
      "están debajo de él:")
    g.drawing(diagram(17, 7.2, {
        "ex": (0.2, 5.6, 16.6, 1.3, "examples/soporte-basico", "Tu aplicación: define agentes y tools, y llama a kipora.run()", "#ffffff"),
        "core": (0.2, 3.4, 16.6, 1.4, "@kipora/core", "Kipora (motor), agent(), tool(): el ciclo del agente, replay, políticas, presupuestos", "#ebeaf6"),
        "models": (0.2, 0.3, 7.9, 2.2, "@kipora/models", "Proveedores (Anthropic, compatible con OpenAI/Ollama)\nrouter, costos, mock para tests", "#f7eddf"),
        "ledger": (8.9, 1.6, 7.9, 1.15, "@kipora/ledger", "eventos · hashes · redacción · interfaz Store", "#e6efe9"),
        "sqlite": (8.9, 0.1, 7.9, 1.0, "@kipora/store-sqlite", "implementa Store en un archivo .db", "#e6efe9"),
    }, [("ex", "core", ""), ("core", "models", ""), ("core", "ledger", ""), ("sqlite", "ledger", "")]),
        "Las flechas indican «usa a». El núcleo nunca habla directamente con SQLite: solo con la interfaz Store.")
    g.table([
        ["Paquete", "Responsabilidad", "Archivos principales"],
        ["@kipora/ledger", "Tipos de eventos, cadena de hashes, redacción de secretos, la interfaz " + C("Store") + " y un almacén en memoria.", "types.ts, hash.ts, redact.ts, ledger.ts, memory-store.ts"],
        ["@kipora/store-sqlite", "Guardar runs y eventos en un archivo SQLite, con protección «solo-añadir».", "index.ts"],
        ["@kipora/models", "Hablar con los proveedores de IA en un formato común, el router y los costos.", "types.ts, openai-compatible.ts, anthropic.ts, router.ts, mock.ts"],
        ["@kipora/core", "El motor: ejecutar el ciclo, reproducir desde el ledger, aplicar políticas y presupuestos.", "tool.ts, agent.ts, kipora.ts"],
    ], [3.4, 8.2, 5.4])
    g.why(["<b>¿Por qué separar en paquetes?</b> Porque cada pieza se puede cambiar sin tocar las demás. Mañana añadirás " +
           C("@kipora/store-postgres") + " y el núcleo no cambiará ni una línea: solo necesita algo que cumpla la interfaz " + C("Store") + ".",
           "<b>¿Por qué TypeScript?</b> Es JavaScript con tipos: el editor te avisa de errores antes de ejecutar. Y es el lenguaje "
           "de la web, así que Kipora se integra fácilmente con tus aplicaciones Next.js."])

    H2("Los tipos de evento")
    g.table([
        ["Evento", "Cuándo se apunta"],
        [C("run.started") + " / " + C("run.completed") + " / " + C("run.failed"), "Al empezar, al terminar bien y al terminar mal un run."],
        [C("run.paused") + " / " + C("run.resumed"), "Cuando Kipora se detiene a esperar a un humano, y cuando se reanuda."],
        [C("model.requested") + " / " + C("model.responded"), "Antes y después de cada llamada al modelo (con la respuesta completa, la latencia y el costo)."],
        [C("model.failed") + " / " + C("model.escalated"), "Cuando un modelo falla y cuando se sube al siguiente nivel."],
        [C("tool.called") + " / " + C("tool.completed") + " / " + C("tool.failed"), "Antes y después de ejecutar una herramienta."],
        [C("tool.blocked"), "Cuando una política impide usar una herramienta."],
        [C("budget.exceeded"), "Cuando se agota el presupuesto."],
    ], [7.0, 10.0])

    # =================================================================
    H1("3. Preparar el ordenador")
    P("Necesitas cuatro programas. Abre <b>PowerShell</b> y comprueba si ya los tienes:")
    g.code("node -v        # necesitas 22.5 o superior (se probó con 24)\npnpm -v        # gestor de paquetes\ngit --version\nollama --version", "PowerShell")
    g.table([
        ["Programa", "Para qué", "Cómo instalarlo"],
        ["<b>Node.js</b>", "Ejecuta JavaScript/TypeScript fuera del navegador. Incluye SQLite integrado desde la versión 22.5.", "nodejs.org → versión LTS"],
        ["<b>pnpm</b>", "Instala librerías y gestiona el monorepo. Más rápido y estricto que npm.", C("npm install -g pnpm")],
        ["<b>Git</b>", "Guarda el historial de cambios del código.", "git-scm.com"],
        ["<b>Ollama</b>", "Ejecuta modelos de IA en tu PC, gratis y sin enviar datos fuera.", "ollama.com → Download"],
        ["<b>Docker Desktop</b>", "Ejecuta Postgres en un contenedor, sin instalarlo en Windows (capítulo 11).", "docker.com → Docker Desktop"],
    ], [2.6, 8.6, 5.8])
    P("Después descarga un modelo que sepa usar herramientas. Con una tarjeta de 16 GB, " + C("qwen2.5:14b") + " va muy bien:")
    g.code("ollama pull qwen2.5:14b\nollama list                 # debe aparecer en la lista", "PowerShell")
    g.tip("Si tu tarjeta gráfica tiene menos memoria, prueba " + C("qwen2.5:7b") + " o " + C("llama3.1:8b") + ". Son más rápidos, "
          "pero se equivocan más con las herramientas. Para eso está el escalado a la nube.")
    g.check("Los cuatro comandos muestran un número de versión, y " + C("ollama list") + " muestra el modelo.")

    # =================================================================
    H1("4. Paso 1: el monorepo")
    P("Crea la carpeta, inicia Git y crea la estructura de carpetas:")
    g.code("mkdir C:\\Source\\Kipora\ncd C:\\Source\\Kipora\ngit init -b main\n"
           "mkdir packages\\ledger\\src, packages\\ledger\\test, packages\\models\\src, packages\\models\\test\n"
           "mkdir packages\\core\\src, packages\\core\\test, packages\\store-sqlite\\src, packages\\store-sqlite\\test\n"
           "mkdir examples\\soporte-basico, tools", "PowerShell")
    H2("Los archivos de configuración")
    P("El " + C("package.json") + " raíz describe el proyecto y define los comandos (" + C("pnpm test") + ", " + C("pnpm demo") + "...):")
    g.code_file("package.json")
    P(C("pnpm-workspace.yaml") + " le dice a pnpm dónde están los paquetes del monorepo:")
    g.code_file("pnpm-workspace.yaml")
    P(C("tsconfig.json") + " configura TypeScript. Lo más importante es " + C('"strict": true') + ": el compilador será muy exigente y "
      "encontrará errores por ti.")
    g.code_file("tsconfig.json")
    g.code_file("vitest.config.ts")
    P("Cada paquete tiene su propio " + C("package.json") + " mínimo. Por ejemplo el del ledger:")
    g.code_file("packages/ledger/package.json")
    g.why("El campo " + C('"exports": "./src/index.ts"') + " apunta directamente al código TypeScript, sin compilar. Para trabajar es lo más "
          "simple: las herramientas (" + C("tsx") + ", " + C("vitest") + ") entienden TypeScript directamente. Para publicar Kipora "
          "como librería, en el Paso 9 (capítulo 12) añadimos " + C("publishConfig") + ", que apunta al código compilado en " + C("dist") + ".")
    H2("Instalar las dependencias")
    g.code("pnpm add -w -D typescript vitest tsx @types/node\npnpm add -w zod\n"
           "pnpm --filter @kipora/core add zod \"@kipora/ledger@workspace:*\" \"@kipora/models@workspace:*\"\n"
           "pnpm --filter @kipora/core add -D \"@kipora/store-sqlite@workspace:*\"\n"
           "pnpm --filter @kipora/store-sqlite add \"@kipora/ledger@workspace:*\"", "PowerShell")
    g.table([
        ["Librería", "Para qué la usamos"],
        ["<b>typescript</b>", "El compilador: comprueba los tipos (" + C("pnpm typecheck") + ")."],
        ["<b>tsx</b>", "Ejecuta archivos .ts directamente, sin compilar antes."],
        ["<b>vitest</b>", "Ejecuta los tests automáticos."],
        ["<b>zod</b>", "Describe la forma de los datos (por ejemplo, «pedidoId es un texto») y la comprueba. También genera el esquema JSON que entiende el modelo."],
    ], [3.2, 13.8])
    g.why(C("workspace:*") + " significa «usa la versión que está en este mismo monorepo». Así el núcleo siempre usa tu ledger, no uno descargado de internet.")

    # =================================================================
    H1("5. Paso 2: el ledger")
    P("Empezamos por abajo: el registro. Todo lo demás se apoya en él.")
    H2("5.1 Los tipos")
    P("Primero describimos <b>qué forma tienen</b> los datos: un evento, un run, y lo que debe saber hacer cualquier almacén "
      "(" + C("Store") + "). Una <i>interface</i> en TypeScript es un contrato: «quien diga ser un Store, debe tener estas funciones».")
    g.code_file("packages/ledger/src/types.ts")
    H2("5.2 El hash")
    P("Para calcular un hash, el contenido tiene que convertirse a texto <b>siempre igual</b>. Pero " + C("{a:1, b:2}") + " y " +
      C("{b:2, a:1}") + " son el mismo objeto escrito distinto. Por eso usamos <b>JSON canónico</b>: las claves siempre ordenadas.")
    g.code_file("packages/ledger/src/hash.ts")
    H2("5.3 La redacción de secretos")
    P("El ledger no se puede borrar. Si un usuario escribe su clave de API o su tarjeta en un mensaje, eso quedaría guardado para "
      "siempre. La redacción lo oculta <b>antes</b> de guardar: claves tipo " + C("sk-...") + ", cabeceras " + C("Bearer") + ", "
      "números de tarjeta (comprobados con el algoritmo de Luhn para no confundirlos con teléfonos) y campos llamados " +
      C("password") + ", " + C("token") + ", etc.")
    g.code_file("packages/ledger/src/redact.ts")
    H2("5.4 El Ledger")
    P("La clase " + C("Ledger") + " es la <b>única puerta</b> para escribir eventos. Así nos aseguramos de que siempre se calculan el "
      "número de orden, el hash y la redacción. Además guarda en memoria el último evento de cada run (" + C("heads") + ") para "
      "no leer la base de datos en cada paso.")
    g.code_file("packages/ledger/src/ledger.ts")
    H2("5.5 Un almacén en memoria")
    P("Para los tests y prototipos, un " + C("Store") + " que guarda todo en memoria. Fíjate en " + C("appendEvent") + ": si ya existe un "
      "evento con ese número, lanza un error. Eso es lo que hace al ledger «solo-añadir».")
    g.code_file("packages/ledger/src/memory-store.ts")
    g.code_file("packages/ledger/src/index.ts")
    H2("5.6 Los tests del ledger")
    P("Un <b>test</b> es código que comprueba que otro código hace lo que debe. Se escribe una vez y se ejecuta siempre que "
      "cambies algo. Aquí comprobamos: 100 eventos en orden, que se detecta un evento modificado, que no se pueden duplicar números "
      "y que la redacción funciona.")
    g.code_file("packages/ledger/test/ledger.test.ts")
    g.check(["Ejecuta " + C("pnpm test") + ". Deben pasar los 6 tests del ledger.",
             "Experimento: en el test <i>detecta un evento modificado</i>, cambia el evento manipulado de 3 a 5 y el valor esperado de " +
             C("brokenAt") + " también a 5. Vuelve a ejecutar: " + C("verify()") + " señala exactamente el evento alterado."])

    # =================================================================
    H1("6. Paso 3: guardar en SQLite")
    P("La memoria se pierde al cerrar el programa. Para que un run sobreviva a una caída necesitamos guardarlo en disco. "
      "<b>SQLite</b> es una base de datos completa dentro de un solo archivo, y Node la incluye desde la versión 22.5 "
      "(" + C("node:sqlite") + "): no hay que instalar nada.")
    g.code_file("packages/store-sqlite/src/index.ts")
    g.why(["<b>Los triggers</b> son reglas dentro de la propia base de datos. " + C("events_no_update") + " y " + C("events_no_delete") +
           " hacen que SQLite rechace cualquier " + C("UPDATE") + " o " + C("DELETE") + " sobre la tabla de eventos, venga de Kipora o de "
           "alguien que abra el archivo con otro programa.",
           "<b>WAL</b> (" + C("journal_mode = WAL") + ") es un modo de escritura más seguro ante cortes de luz y que permite leer mientras se escribe.",
           "<b>UNIQUE (run_id, seq)</b> garantiza a nivel de base de datos que no puede haber dos eventos con el mismo número en un run."])
    g.code_file("packages/store-sqlite/test/sqlite.test.ts")
    g.warn("Node muestra el aviso <i>«SQLite is an experimental feature»</i>. Es normal: el módulo funciona bien, solo avisa de que "
           "su API todavía puede cambiar en versiones futuras de Node.")
    g.check("Ejecuta " + C("pnpm test") + ". Ahora pasan también los 2 tests de SQLite, incluido el que intenta borrar eventos y falla a propósito.")

    # =================================================================
    H1("7. Paso 4: hablar con los modelos")
    P("Cada proveedor de IA tiene su propio «idioma» (formato de API). Definimos un <b>formato común</b> y escribimos un "
      "<b>adaptador</b> por proveedor que traduce entre los dos. El resto de Kipora solo conoce el formato común.")
    H2("7.1 El formato común")
    g.code_file("packages/models/src/types.ts")
    P("Una ayuda para hacer peticiones HTTP con un manejo de errores uniforme. Distingue errores que <b>vale la pena reintentar</b> "
      "(caídas, 5xx, 429 «demasiadas peticiones») de los que no (401 «clave incorrecta»).")
    g.code_file("packages/models/src/http.ts")
    H2("7.2 El adaptador compatible con OpenAI (sirve para Ollama)")
    P("Muchísimos servidores imitan la API " + C("/chat/completions") + " de OpenAI: Ollama, LM Studio, llama.cpp, vLLM, OpenRouter, "
      "Groq... Con un solo adaptador los cubrimos todos. Si la URL es " + C("localhost") + ", el proveedor se marca como " +
      "<b>local</b> y su precio es 0.")
    g.code_file("packages/models/src/openai-compatible.ts")
    H2("7.3 El adaptador de Anthropic (Claude)")
    P("La API de Anthropic es distinta: los resultados de las herramientas no tienen rol propio, van dentro de un mensaje del "
      "usuario como bloques " + C("tool_result") + ". El adaptador hace esa traducción.")
    g.bullets([
        "Los modelos Claude actuales <b>piensan antes de responder</b> (bloques " + C("thinking") + "). La API exige que esos bloques se "
        "devuelvan <b>sin cambios</b> en la siguiente llamada. Por eso la respuesta guarda los bloques originales en " + C("raw") + " y "
        + C("toAnthropic") + " los reenvía tal cual si el modelo es el mismo.",
        "Si Claude se niega a responder por seguridad, la API devuelve " + C('stop_reason: "refusal"') + ". Kipora lo trata como salida "
        "inválida: reintenta y, si sigue, escala al siguiente modelo.",
        C("ANTHROPIC_PRICING") + " trae los precios oficiales (USD por millón de tokens) de Haiku 5.5, Sonnet 5.5 y Opus 5.5.",
    ])
    g.code_file("packages/models/src/anthropic.ts")
    H2("7.4 El router")
    P("El " + C("ModelRouter") + " conoce a todos los proveedores, sabe qué modelos se pueden usar (respetando la privacidad), llama "
      "con un <b>tiempo máximo</b> (" + C("AbortSignal.timeout") + ") y calcula el <b>costo</b> con la tabla de precios por millón de tokens.")
    g.code_file("packages/models/src/router.ts")
    g.why("El router <b>no decide</b> cuándo escalar: solo informa del motivo del fallo (" + C("error") + " o " + C("timeout") + "). "
          "La decisión la toma el núcleo, porque es él quien debe <b>apuntarla en el ledger</b>. Separar «hacer» de «decidir y registrar» "
          "mantiene cada pieza simple.")
    H2("7.5 Un proveedor de mentira para los tests")
    P("Para probar Kipora sin gastar dinero ni depender de internet, " + C("mockProvider") + " devuelve respuestas preparadas en orden "
      "y puede simular caídas y timeouts. " + C("say()") + " y " + C("callTool()") + " son atajos para escribir esos guiones.")
    g.code_file("packages/models/src/mock.ts")
    g.code_file("packages/models/src/index.ts")
    g.code_file("packages/models/test/router.test.ts")
    H2("7.6 Cuando el modelo local escribe la llamada como texto")
    P("Al probar con Ollama de verdad apareció un fallo real: a veces " + C("qwen2.5") + " no usa el campo " + C("tool_calls") + " de la API, "
      "sino que <b>escribe</b> la llamada dentro del texto, rodeada de basura:")
    g.code('SCII\n{"name": "consultar_pedido", "arguments": {"pedidoId": "1234"}}\nSCII')
    P("La función " + C("recoverTextToolCalls") + " (al final de " + C("openai-compatible.ts") + ") busca en el texto objetos JSON con la forma " +
      C('{"name": ..., "arguments": {...}}') + " y los convierte en llamadas reales, <b>solo</b> si el nombre es el de una herramienta que se "
      "ofreció en esa petición. Para no tocar respuestas de la nube, solo se activa por defecto con proveedores locales. Los tests usan " +
      C("vi.stubGlobal(\"fetch\", ...)") + " para simular la respuesta del servidor sin red:")
    g.code_file("packages/models/test/openai-compatible.test.ts")
    g.check(C("pnpm test") + " → pasan también los tests del router y del adaptador.")

    # =================================================================
    H1("8. Paso 5: el núcleo")
    H2("8.1 Las herramientas")
    P(C("tool()") + " define una herramienta. Lo más interesante: gracias a Zod, TypeScript <b>deduce el tipo</b> de los argumentos "
      "a partir del esquema. Si el esquema dice " + C("pedidoId: z.string()") + ", dentro de " + C("run") + " el editor sabe que " +
      C("pedidoId") + " es un texto.")
    g.code_file("packages/core/src/tool.ts")
    g.table([
        ["effect", "Ejemplos", "Si el proceso se cae a mitad"],
        [C("read"), "Consultar un pedido, buscar un cliente, leer un archivo.", "Se repite automáticamente: leer dos veces no hace daño."],
        [C("idempotent"), "Crear una factura con id único, «poner estado = enviado».", "Se repite con la <b>misma</b> " + C("idempotencyKey") + ". La API externa debe usarla para no duplicar."],
        [C("unsafe"), "Enviar un email, cobrar, publicar, borrar.", "<b>Pausa</b>. Un humano decide: " + C('resume(id, { unsafe: "retry" })') + " o " + C('"skip"') + "."],
    ], [2.4, 6.6, 8.0])
    H2("8.2 Los agentes")
    g.code_file("packages/core/src/agent.ts")
    H2("8.3 El motor: kipora.ts")
    P("Es el archivo más largo, así que primero lo recorremos con palabras. " + C("execute()") + " es el ciclo del agente:")
    g.steps([
        "<b>Reconstruir el estado</b> a partir del ledger (" + C("replayState") + "): qué pasos están hechos, en qué nivel de modelo vamos "
        "y cuánto se ha gastado. En un run nuevo, todo está vacío.",
        "Para cada paso " + C("model:N") + ": si ya está en el ledger, usar la respuesta guardada. Si no, comprobar " + C("maxSteps") +
        " y el presupuesto, y llamar al modelo (" + C("callModel") + ").",
        "Si la respuesta no pide herramientas → " + C("run.completed") + ". Fin.",
        "Si pide herramientas, para cada una (" + C("tool:N:J") + "): detectar bucles, y si ya está en el ledger usar el resultado guardado; "
        "si no, " + C("runTool") + ".",
        "Si el modelo se equivoca con los argumentos 2 veces seguidas → escalar al siguiente modelo.",
    ])
    P(C("runTool") + " aplica los controles <b>en este orden</b>, y cada decisión queda en el ledger:")
    g.table([
        ["#", "Control", "Si falla"],
        ["1", "¿La herramienta existe y la tiene este agente?", C("tool.blocked") + " (el modelo pudo «inventarse» una herramienta)"],
        ["2", "¿Los argumentos cumplen el esquema Zod?", C("tool.failed") + " con " + C("invalid: true") + ". El modelo recibe el error y puede corregirse."],
        ["3", "Políticas: " + C("maxPerRun") + ", regla " + C("args") + " y " + C("rateLimit"), C("tool.blocked") + " con el motivo"],
        ["4", "¿Quedó a medias en una ejecución anterior y es " + C("unsafe") + "?", "Pausa (" + C("run.paused") + ") salvo decisión humana"],
        ["5", "Ejecutar: " + C("tool.called") + " → función → " + C("tool.completed"), "Si la función lanza un error: " + C("tool.failed") + " (el modelo lo ve)"],
    ], [0.7, 8.3, 8.0])
    P(C("callModel") + " prueba el modelo del nivel actual. Si falla por un motivo incluido en " + C("escalateOn") + " y hay otro nivel, "
      "apunta " + C("model.failed") + " y " + C("model.escalated") + " y lo intenta con el siguiente. El nivel alcanzado se mantiene "
      "durante el resto del run. Si la respuesta llega <b>cortada</b> (se agotaron los tokens y no pidió herramientas), "
      "se trata como salida inválida, igual que una <b>llamada mal formada</b> en el texto (por ejemplo " + C('spNeticiar_pedido {"pedidoId": "1234"}') + ", "
      "otro caso real), o una <b>negativa</b> del modelo (" + C("refusal") + "). En todos esos casos, y ante errores transitorios del proveedor (500, 429, red), Kipora <b>reintenta una vez con el mismo "
      "modelo</b>; si vuelve a fallar, escala; y si no hay más niveles, el run falla. Nunca se entrega basura como respuesta final. "
      "La respuesta rechazada queda en el ledger marcada con " + C("rejected: true") + ", y el replay la ignora.")
    g.why(["<b>¿Por qué los errores de base de datos no se capturan?</b> Si el ledger no se puede escribir, no podemos garantizar nada. "
           "Lo más seguro es detenerse en seco: el run queda en " + C("running") + " y " + C("resume()") + " lo continuará después. "
           "Es exactamente lo que pasaría con un corte de luz.",
           "<b>¿Por qué el presupuesto se comprueba antes de llamar?</b> Porque una vez hecha la llamada, el dinero ya está gastado. "
           "La estimación usa «4 caracteres ≈ 1 token» más el máximo de tokens de salida."])
    P("Ahora el código completo:")
    g.code_file("packages/core/src/kipora.ts")
    g.code_file("packages/core/src/index.ts")

    # =================================================================
    H1("9. Paso 6: los tests del núcleo")
    P("Estos tests son la prueba de que Kipora cumple lo que promete. Para simular una caída usamos un truco: un " + C("CrashingStore") +
      " que lanza un error la primera vez que se intenta guardar cierto evento, exactamente como si el proceso muriera en ese instante.")
    g.table([
        ["Test", "Qué demuestra"],
        ["ciclo básico", "El agente usa una herramienta, responde, y el ledger tiene los 8 eventos esperados con la cadena íntegra."],
        ["resume tras caída", "Tras la caída, el modelo se llama 2 veces en total (no 3): el paso ya hecho no se repite."],
        ["unsafe interrumpida", "El email no se reenvía solo: el run queda en pausa hasta que un humano elige " + C("skip") + "."],
        ["unsafe + retry", "Al repetir, la clave de idempotencia es <b>la misma</b>."],
        ["SQLite + otro proceso", "Una instancia nueva de Kipora, con el mismo archivo, continúa el run de otra."],
        ["escalado", "Proveedor caído → nube. Timeout → siguiente. Argumentos mal 2 veces → modelo mayor."],
        ["respuesta cortada / mal formada / negativa", "No se da por buena: reintento con el mismo modelo, luego escalado o fallo controlado."],
        ["bloques raw", "La respuesta original del proveedor (con su «thinking») llega intacta a la siguiente llamada."],
        ["error transitorio", "Un 500 del proveedor se reintenta una vez sin subir a la nube."],
        ["bloqueo por run", "Dos " + C("resume()") + " a la vez del mismo run: uno gana, el otro recibe " + C("RunLockedError") + "."],
        ["local-only", "Aunque lo local falle, la nube no recibe ni una llamada."],
        ["políticas", "Monto > 100 bloqueado, " + C("maxPerRun") + ", herramienta inventada bloqueada."],
        [C("rateLimit"), "La tercera llamada de " + C('"2/hour"') + " se bloquea aunque sea en otro run (memoria, SQLite y sin store)."],
        ["límites", "Bucles, presupuesto, " + C("maxSteps") + " y que los secretos no llegan al ledger."],
    ], [4.2, 12.8])
    g.code_file("packages/core/test/kipora.test.ts")
    g.check(["Ejecuta " + C("pnpm typecheck") + " (sin errores) y " + C("pnpm test") + ". Resultado esperado:",
             C("Test Files  7 passed (7)") + "<br/>" + C("Tests  66 passed (66)"),
             "Si Postgres no está arrancado, sus 9 tests aparecen como <i>skipped</i> (saltados): es normal."])

    # =================================================================
    H1("10. Paso 7: el ejemplo de soporte")
    P("Un agente de soporte de una tienda online, con dos herramientas: " + C("consultar_pedido") + " (" + C("read") + ") y " +
      C("enviar_email") + " (" + C("unsafe") + ", como máximo una vez por run).")
    g.code_file("examples/soporte-basico/agente.ts")
    g.code_file("examples/soporte-basico/mostrar.ts")
    H2("10.1 Demo sin conexión")
    P("Muestra los tres comportamientos clave con modelos de mentira, sin internet ni claves:")
    g.code_file("examples/soporte-basico/demo-offline.ts")
    g.code("pnpm demo", "PowerShell")
    g.check(["Verás tres bloques. En el 2 aparece " + C("model.escalated  local/qwen2.5:14b -> anthropic/claude-haiku-5-5 (error)") + ".",
             "En el 3: " + C("resume() -> paused") + " y al final " + C("Emails enviados en total: 1 (nunca duplicado)") + "."])
    H2("10.2 Demo real con Ollama")
    g.code_file("examples/soporte-basico/demo-ollama.ts")
    g.code("pnpm demo:ollama\npnpm demo:ollama \"¿Cómo va mi pedido 5678?\"\n\n"
           "# Opcional: segundo nivel en la nube\n$env:ANTHROPIC_API_KEY = \"tu-clave\"\npnpm demo:ollama", "PowerShell")
    P("Resultado real obtenido al escribir esta guía (RTX 5060 Ti, qwen2.5:14b):")
    g.code("Respuesta: Tu pedido 1234 ha sido enviado con Correos. El total del pedido es de 59.9€. ...\n"
           "Costo:     0.000000 USD · tokens 623 in / 78 out\n"
           " 2. model.requested  local/qwen2.5:14b\n"
           " 3. model.responded  local/qwen2.5:14b  44662 ms     <- la primera vez Ollama carga el modelo\n"
           " 4. tool.called      consultar_pedido {\"pedidoId\":\"1234\"}\n"
           " 5. tool.completed   consultar_pedido {\"estado\":\"enviado\",...}\n"
           " 7. model.responded  local/qwen2.5:14b  5983 ms\n"
           "Cadena de hashes: OK íntegra")
    g.tip("La primera llamada tarda mucho porque Ollama carga el modelo en la tarjeta gráfica. Las siguientes son rápidas. "
          "Por eso la demo usa " + C("timeoutMs: 120_000") + ".")

    H2("10.3 Kipora como servicio HTTP")
    P("Para usar Kipora desde otros lenguajes (por ejemplo C#, como en LoRA Studio), un servidor HTTP mínimo con el módulo "
      + C("node:http") + " de Node. Solo escucha en " + C("127.0.0.1") + " porque aún no tiene autenticación.")
    g.code_file("examples/soporte-basico/servidor.ts")
    g.code("pnpm --filter soporte-basico servidor", "PowerShell")
    g.warn(["Siempre envía JSON en <b>UTF-8</b>: si no, los acentos llegan corruptos. El servidor rechaza con error 400 cualquier cuerpo que no "
            "sea UTF-8 (" + C("HttpClient") + " con " + C("JsonContent") + " en C# ya usa UTF-8).",
            "Lección de las pruebas reales: con " + C("qwen2.5:14b") + " en Ollama, aproximadamente 1 de cada 5 ejecuciones el modelo producía "
            "basura (tokens corruptos o bucles). Con el reintento automático, en las pruebas finales se completaron 6 de 6. Y en una de ellas el modelo "
            "<b>envió un email que nadie había pedido</b>: las instrucciones no bastan, hacen falta controles en el código (la aprobación humana de la Fase 2)."],
           "Lecciones de las pruebas reales")

    # =================================================================
    H1("11. Paso 8: Postgres con Docker")
    P("SQLite es perfecto para empezar, pero un solo archivo no sirve para <b>varios procesos o servidores</b> a la vez. Para eso usamos "
      "<b>Postgres</b>, una base de datos profesional, ejecutada dentro de <b>Docker</b> para no tener que instalarla en Windows.")
    g.analogy("Docker es como una caja de transporte estándar: dentro va Postgres ya configurado. La misma caja funciona igual en tu PC "
              "y en cualquier servidor.", "¿Qué es Docker?")
    H2("11.1 El contenedor")
    g.code_file("docker-compose.yml")
    P("La primera vez que se crea el volumen de datos, Postgres ejecuta los scripts de " + C("docker/postgres/init") + ". El nuestro crea un "
      "<b>segundo usuario</b>, " + C("kipora_app") + ", con permisos mínimos:")
    g.code_file("docker/postgres/init/01-app-role.sh")
    g.why(["<b>Dos usuarios.</b> " + C("kipora_admin") + " crea las tablas (solo se usa en " + C("pnpm db:migrate") + "). La aplicación se conecta como " +
           C("kipora_app") + ", que puede <b>leer y añadir</b> eventos, pero <b>no tiene permiso</b> para modificarlos ni borrarlos. "
           "Si alguien roba la contraseña de la aplicación, tampoco puede alterar el ledger.",
           "<b>Puerto 5434 y solo localhost.</b> En este PC los puertos 5432 y 5433 ya los usan otros proyectos. " + C("127.0.0.1") +
           " hace que la base de datos no sea accesible desde la red.",
           "<b>Ollama no va en Docker:</b> en Windows, dar acceso a la tarjeta gráfica desde Docker requiere configuración extra. Funciona mejor nativo."])
    P("Las contraseñas de desarrollo están en " + C(".env.example") + ". Cópialo a " + C(".env") + " (que Git ignora):")
    g.code_file(".env.example")
    g.code("copy .env.example .env\npnpm db:up          # docker compose up -d --wait\npnpm db:migrate     # crea tablas, triggers y permisos", "PowerShell")
    H2("11.2 El esquema")
    g.code_file("packages/store-postgres/src/schema.ts")
    g.warn(["<b>¿Por qué " + C("at") + " es TEXT y no una fecha?</b> El hash se calcula sobre el texto exacto de la fecha. Postgres devolvería una "
            "columna de fecha en otro formato, y " + C("verify()") + " fallaría.",
            "<b>¿Y JSONB no cambia el orden de las claves?</b> Sí, lo cambia. Por eso usamos JSON canónico (claves ordenadas) para el hash: "
            "el orden en que se guarden da igual. Hay un test que lo comprueba con claves desordenadas, acentos y emojis."], "Dos detalles sutiles")
    H2("11.3 El store y el bloqueo por run")
    P("Igual que el de SQLite, pero con " + C("pg") + " (node-postgres) y un pool de conexiones. Lo nuevo es " + C("acquireRunLock") + ": un "
      "<b>advisory lock</b> de Postgres, un candado con nombre que solo un proceso puede tener. Si el proceso muere, Postgres lo libera solo.")
    g.code_file("packages/store-postgres/src/index.ts")
    g.code_file("packages/store-postgres/src/migrate-cli.ts")
    P("El núcleo usa el candado en " + C("run()") + " y " + C("resume()") + " (" + C("withLock") + " en " + C("kipora.ts") + "). Si otro proceso ya "
      "está ejecutando ese run, lanza " + C("RunLockedError") + ". Los stores de memoria y SQLite tienen un candado más simple (" +
      C("LocalRunLocks") + ") que solo protege dentro del mismo proceso.")
    H2("11.4 Los tests de integración")
    P("Estos tests usan el Postgres real de Docker. Si no está arrancado, se <b>saltan</b> automáticamente en lugar de fallar.")
    g.code_file("packages/store-postgres/test/postgres.test.ts")
    g.check(["Con " + C("pnpm db:up") + " y " + C("pnpm db:migrate") + " hechos, " + C("pnpm test") + " → " + C("Tests  66 passed (66)") + ".",
             "Con " + C(".env") + " creado, " + C("pnpm demo:ollama") + " muestra " + C("Ledger:   Postgres") + "."])

    # =================================================================
    paso9(g, P, H1, H2, C)

    # =================================================================
    H1("13. Si algo falla")
    g.table([
        ["Síntoma", "Causa probable y solución"],
        [C("Cannot find package '@kipora/...'"), "Falta enlazar el paquete. Añádelo con " + C('pnpm --filter <paquete> add "@kipora/x@workspace:*"') + "."],
        [C("Could not reach local"), "Ollama no está abierto. Ábrelo (icono de la bandeja) o ejecuta " + C("ollama serve") + "."],
        [C("local returned 404 ... model not found"), "El modelo no está descargado: " + C("ollama pull qwen2.5:14b") + "."],
        ["El modelo responde sin usar la herramienta", "Modelo demasiado pequeño o sin soporte de tools. Usa uno mayor o añade un nivel en la nube."],
        [C("exceeded the time limit"), "Sube " + C("timeoutMs") + " en el router (la primera carga del modelo es lenta)."],
        [C("anthropic returned 401"), "Clave incorrecta en " + C("ANTHROPIC_API_KEY") + "."],
        [C("anthropic returned 404 ... model"), "Nombre de modelo mal escrito. Usa los de " + C("ANTHROPIC_PRICING") + ", por ejemplo " + C("claude-haiku-5-5") + "."],
        [C("model refused (stop_reason: refusal)"), "Claude se negó por seguridad. Kipora ya reintentó y escaló; revisa la pregunta o añade otro nivel."],
        [C("reached its rate limit"), "Funciona como debe: la herramienta ya se usó el máximo de veces en la ventana. Espera o sube el límite."],
        [C("Budget exhausted"), "Funciona como debe. Sube " + C("budget.maxUsd") + " si el límite era demasiado bajo."],
        ["Run en estado " + C("running") + " para siempre", "El proceso se cayó. Llama a " + C("kipora.resume(id)") + "."],
        [C("RunLockedError"), "Otro proceso está ejecutando ese run. Espera a que termine."],
        [C("ERR_PNPM_IGNORED_BUILDS"), "pnpm bloquea scripts de instalación. Ya está permitido esbuild en " + C("pnpm-workspace.yaml") + " (" + C("allowBuilds") + ")."],
        [C("KIPORA_REQUIRE_PG=1 but Postgres is not reachable"), "En el CI la base de datos debe existir; en local, quita esa variable o arranca " + C("pnpm db:up") + "."],
        [C("ECONNREFUSED 127.0.0.1:5434"), "Postgres no está arrancado: " + C("pnpm db:up") + " (Docker Desktop debe estar abierto)."],
        [C('relation "kipora_runs" does not exist'), "Falta crear las tablas: " + C("pnpm db:migrate") + "."],
        [C("permission denied for table kipora_events"), "Correcto si intentabas modificar eventos: el usuario de la aplicación no puede."],
    ], [6.0, 11.0])

    # =================================================================
    H1("14. Qué falta y qué viene después")
    H2("Limitaciones conocidas de la Fase 1")
    P("Es importante conocerlas antes de usar Kipora con datos reales:")
    g.bullets([
        "<b>SQLite: un solo proceso.</b> Su candado solo protege dentro del proceso. Para varios procesos o servidores, usa Postgres.",
        "<b>El presupuesto es una estimación.</b> Se comprueba antes de cada llamada, pero una sola llamada puede superar el límite. Pon márgenes.",
        "<b>El escalado es permanente dentro de un run.</b> Si se sube a la nube, el resto del run sigue en la nube.",
        "<b>La redacción afecta al replay.</b> Tras reanudar, el modelo ve los resultados redactados (" + C("sk-***") + "), no los originales.",
        "<b>Los modelos locales fallan a veces.</b> Kipora reintenta y escala, pero con un solo modelo local algunas ejecuciones terminarán en " + C("failed") + ". Añade un nivel en la nube si necesitas fiabilidad.",
        "<b>El modelo puede usar herramientas sin que se lo pidan</b> (se vio con " + C("enviar_email") + "). Hasta la aprobación humana de la Fase 2, limita las herramientas " + C("unsafe") + " con políticas.",
        "<b>La pausa es manual.</b> Hoy se decide con código (" + C("resume(id, { unsafe })") + "). Las notificaciones llegan en la Fase 2.",
        "<b>" + C("rateLimit") + " es un límite suave entre procesos.</b> Dos procesos pueden pasar la comprobación en el mismo instante. Dentro de un proceso es exacto.",
        "<b>Los precios de " + C("ANTHROPIC_PRICING") + " están fijados en el código</b> (noviembre de 2026). Si cambian, pásale " + C("pricing") + " propio al adaptador.",
    ])
    H2("El plan")
    g.table([
        ["Fase", "Contenido"],
        ["<b>Fase 2</b>", "Workflows durables · aprobación humana con notificaciones (email, WhatsApp, Slack) · marcado de datos no confiables "
                          "(defensa contra prompt injection) · control de red anti-SSRF · cifrado en reposo · panel de costos · API HTTP con autenticación (Hono)."],
        ["<b>Fase 3</b>", "Memoria estructurada · replay con otro prompt o modelo · evals y tests de regresión · debugger «time-travel» · "
                          "sandbox de código · seguridad MCP · firma del ledger."],
        ["<b>Fase 4</b>", "Multi-tenant · autenticación y roles · borrado de datos (RGPD) · documentación pública."],
    ], [2.4, 14.6])
    H2("Resumen")
    P("Has construido, entendiendo cada línea:")
    g.bullets([
        "Un <b>ledger</b> con cadena de hashes, redacción de secretos y protección solo-añadir en la base de datos.",
        "Un <b>formato común</b> de modelos con adaptadores para Claude y para todo lo compatible con OpenAI, incluido Ollama.",
        "Un <b>router</b> con niveles, timeouts, costos y privacidad " + C("local-only") + ".",
        "Un <b>motor durable</b>: reanuda tras una caída sin repetir llamadas, y nunca repite a ciegas una acción peligrosa.",
        "Un <b>store Postgres</b> en Docker con doble protección del ledger (triggers y permisos) y <b>bloqueo por run</b> entre procesos.",
        "<b>Políticas</b> (también " + C("rateLimit") + "), <b>presupuestos</b>, detección de <b>bucles</b>, reintentos y <b>66 tests</b> que lo demuestran.",
        "Paquetes <b>compilados</b> listos para publicar y un <b>CI</b> que lo comprueba todo en cada cambio.",
    ])
    P("Siguiente lectura: la <b>Guía de la Fase 2, parte 1</b> (aprobación humana y API HTTP), y la <b>Guía de uso</b>.", "h3")

    g.build(out, "Kipora · Fase 1 · Guía de construcción", "Cómo construir un framework de agentes durable, paso a paso")


def paso9(g, P, H1, H2, C):
    """Chapter 12: the debt that was left after Phase 1, closed."""
    H1("12. Paso 9: listo para producción")
    P("Al terminar la Fase 1 quedaba una pequeña «deuda»: cosas que no impiden usar Kipora, pero que hay que cerrar antes de "
      "confiar en él. Este paso las cierra todas:")
    g.table([
        ["Deuda", "Solución"],
        ["El adaptador de Claude no se había probado contra la API real", "Revisado contra la referencia oficial, con 3 arreglos, tests sin red y un test real opcional."],
        ["Comentarios y errores mezclados en español", "Todo el código en inglés (las guías y los ejemplos siguen en español)."],
        ["Sin límite de uso de herramientas en el tiempo", "Nueva política " + C("rateLimit") + ", por ejemplo " + C('"10/hour"') + "."],
        ["Los paquetes no se podían publicar", "Paso de compilación con " + C("tsc -b") + " y " + C("publishConfig") + "."],
        ["Nadie comprobaba los cambios automáticamente", "CI en GitHub Actions, con Postgres incluido."],
    ], [7.0, 10.0])

    H2("12.1 El adaptador de Claude, revisado")
    P("Comparando el adaptador con la documentación actual de la API de Anthropic aparecieron tres problemas reales:")
    g.bullets([
        "<b>Los bloques de «thinking» se perdían.</b> Los modelos Claude actuales piensan antes de responder, y la API exige recibir esos bloques "
        "intactos en la siguiente llamada. El adaptador reconstruía el mensaje solo con texto y herramientas. Ahora la respuesta guarda los bloques "
        "originales en " + C("raw") + ", el núcleo los pasa en el historial y " + C("toAnthropic") + " los reenvía tal cual.",
        "<b>Las negativas no se trataban.</b> Con " + C('stop_reason: "refusal"') + " el run terminaba «bien» con una respuesta vacía. "
        "Ahora es una salida inválida: reintento, escalado o fallo controlado.",
        "<b>1024 tokens eran pocos.</b> El pensamiento cuenta dentro de " + C("max_tokens") + ". El valor por defecto de " + C("maxTokensPerCall") + " pasa a 4096.",
    ])
    P("Además el adaptador trae los precios oficiales en " + C("ANTHROPIC_PRICING") + ", y nunca se manda un mensaje vacío (la API lo rechaza).")
    g.code_file("packages/models/test/anthropic.test.ts")
    H2("12.2 La prueba real con Claude")
    P("Los tests normales no gastan dinero: usan un " + C("fetch") + " falso. Para probar con la API de verdad hay un test aparte que "
      "<b>solo se ejecuta si tú lo pides</b> con " + C("pnpm test:live") + ", y se salta si no hay clave:")
    g.code_file("vitest.live.config.ts")
    g.code_file("packages/core/test/anthropic.live.test.ts")
    g.code("# 1. Pon tu clave en .env (Git lo ignora):  ANTHROPIC_API_KEY=...\n# 2. Lanza la prueba (cuesta una fracción de céntimo con Haiku 5.5)\npnpm test:live", "PowerShell")
    g.warn(["La clave la escribes <b>tú</b> en " + C(".env") + ". Nunca la pegues en un chat, un commit ni un issue.",
            "Para probar otro modelo: " + C("KIPORA_CLOUD_MODEL=claude-sonnet-5-5") + " en " + C(".env") + "."], "Tu clave")
    g.check(["Con clave: " + C("[live] completed | $0.000... | ... tokens | Tu pedido 1234 ...") + " y " + C("1 passed") + ".",
             "Sin clave: " + C("1 skipped") + ". También es correcto."])

    H2("12.3 La política rateLimit")
    P(C("maxPerRun") + " limita dentro de una conversación. Pero hay herramientas que no deben usarse demasiado en <b>total</b>: "
      "enviar SMS, llamar a una API de pago... Para eso está " + C("rateLimit") + ":")
    g.code("const enviarSms = tool({\n  name: \"enviar_sms\",\n  ...\n  effect: \"idempotent\",\n"
           "  policy: { rateLimit: \"100/hour\" },   // como máximo 100 por hora, sumando TODOS los runs\n  run: ...\n});")
    g.bullets([
        "Las ventanas aceptadas son " + C("second") + ", " + C("minute") + ", " + C("hour") + " y " + C("day") + " (o " + C("s/m/h/d") + "). "
        "Un formato incorrecto falla al <b>definir</b> la herramienta, no a mitad de un run.",
        "La cuenta se hace con los eventos " + C("tool.called") + " del <b>ledger</b>, así que sobrevive a reinicios. Cada store sabe contarlos "
        "(" + C("countToolCalls") + "); en Postgres y SQLite hay un índice para que sea rápido.",
        "Si se supera, el modelo recibe " + C("Blocked by policy: ... reached its rate limit") + " y puede responder sin la herramienta.",
    ])
    g.why("<b>¿Por qué «suave» entre procesos?</b> Dos procesos pueden contar a la vez, ver 99 y ejecutar los dos. Hacerlo exacto exigiría un "
          "candado global en cada llamada. Para limitar costos y abusos, pasarse en uno o dos es aceptable; dentro de un proceso es exacto.")

    H2("12.4 Compilar los paquetes")
    P("En desarrollo los paquetes apuntan a " + C("src/*.ts") + ". Para usarlos desde otro proyecto (o publicarlos) hacen falta archivos "
      + C(".js") + " y sus tipos " + C(".d.ts") + ". Cada paquete tiene un " + C("tsconfig.build.json") + ":")
    g.code_file("packages/core/tsconfig.build.json")
    g.code_file("tsconfig.build.json")
    g.bullets([
        C("composite") + " y " + C("references") + " forman un <b>build por proyectos</b>: " + C("tsc -b") + " compila cada paquete en orden "
        "(primero el ledger, luego models...), y cada uno usa los tipos ya compilados de sus dependencias.",
        C("rewriteRelativeImportExtensions") + " cambia " + C("./tool.ts") + " por " + C("./tool.js") + " en el código compilado.",
        C("publishConfig.exports") + " solo se aplica al empaquetar: el paquete publicado apunta a " + C("dist") + ", y el workspace sigue con " + C("src") + ".",
    ])
    g.code_file("packages/core/package.json")
    g.code("pnpm build                       # compila todo en packages/*/dist\ncd packages\\core; pnpm pack      # crea kipora-core-0.1.0.tgz", "PowerShell")
    g.check(["Se probó instalando los 4 " + C(".tgz") + " en una carpeta vacía con " + C("npm install") + " y ejecutando un agente con "
             + C("node") + " a secas (sin " + C("tsx") + "): " + C("completed done true") + "."])

    H2("12.5 Integración continua (CI)")
    P("El CI es un robot de GitHub que, en cada " + C("push") + " o pull request, prepara una máquina limpia y comprueba que todo sigue funcionando. "
      "Si algo se rompe, lo verás en rojo antes de fusionar.")
    g.code_file(".github/workflows/ci.yml")
    g.why(["<b>Postgres como «service».</b> GitHub arranca el mismo Postgres 17 que usas con Docker, en el mismo puerto 5434.",
           "<b>El mismo script de rol.</b> El CI ejecuta " + C("docker/postgres/init/01-app-role.sh") + ": se prueba lo mismo que usas en local.",
           "<b>" + C("KIPORA_REQUIRE_PG=1") + ".</b> En tu PC los tests de Postgres se saltan si no está arrancado. En el CI eso escondería un fallo, "
           "así que con esa variable fallan en lugar de saltarse."])
    g.check(["El flujo se simuló en local con un Postgres nuevo y vacío: rol creado, migración y " + C("Tests  66 passed (66)") + ".",
             "En GitHub: pestaña <b>Actions</b> del repositorio, tras el primer " + C("git push") + "."])
