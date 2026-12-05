# -*- coding: utf-8 -*-
"""Guía pedagógica: Fase 3, parte 1 — conversaciones, bases de conocimiento (RAG) y memoria a largo plazo."""
from pathlib import Path
from pdfkit import Guide, C, diagram


def build(root: Path, out: Path):
    g = Guide(root, "Kipora · Fase 3 · Parte 1")
    P, H1, H2 = g.P, g.H1, g.H2

    g.cover("Kipora",
            "Fase 3 · Parte 1<br/>Agentes que recuerdan y que leen tus documentos",
            "Conversaciones (threads) · bases de conocimiento (RAG)<br/>Memoria por cliente · derecho al olvido",
            "Probada en Windows 11 · Node 24 · pnpm 12 · SQLite, Postgres 17 y Ollama")

    # =================================================================
    H1("0. Antes de empezar")
    P("Hasta ahora cada run empezaba de cero: el agente no sabía qué le habías dicho hace un minuto ni qué pone en el manual de tu tienda. "
      "En esta parte le damos <b>tres tipos de memoria</b>, cada uno con su sitio y sus reglas:")
    g.table([
        ["Memoria", "Para qué", "Cómo se usa"],
        ["<b>Conversación</b> (thread)", "Que el segundo mensaje sepa de qué iba el primero.", C("k.run(agente, texto, { threadId })")],
        ["<b>Base de conocimiento</b> (RAG)", "Que el agente responda con TU manual, tus políticas o tu catálogo.", C("knowledgeBase(...)") + " + " + C("memory.recall") + " o " + C("searchTool")],
        ["<b>Memoria a largo plazo</b>", "Que recuerde preferencias de cada cliente entre conversaciones.", C("rememberTool") + " + " + C("resourceId")],
    ], [4.3, 6.4, 6.3])
    H2("Lo que necesitas")
    g.bullets([
        "La Fase 2 funcionando: " + C("pnpm test") + " en verde.",
        "Si usas Postgres: " + C("pnpm db:migrate") + " otra vez (añade la columna " + C("thread_id") + " y la tabla " + C("kipora_vectors") + ").",
        "Para la demo real: Ollama con " + C("qwen2.5:14b") + " y un modelo de embeddings (" + C("ollama pull all-minilm") + ", o mejor uno multilingüe como " + C("bge-m3") + ").",
    ])

    # =================================================================
    H1("1. Las ideas clave")
    H2("1.1 Conversaciones: el thread")
    g.analogy("El historial de un chat de WhatsApp. Cuando contestas, ves los mensajes anteriores de ESE chat, no los de otros chats.",
              "El chat")
    P("Cada run puede llevar un " + C("threadId") + ". Antes de empezar, Kipora busca los runs <b>terminados</b> de ese thread, toma sus "
      "últimos mensajes (10 por defecto, " + C("memory.lastMessages") + ") y se los da al modelo antes de la pregunta nueva.")
    g.code('''await k.run("soporte", "Hola, soy Ana", { threadId: "chat-1" });
const r = await k.run("soporte", "¿Cómo me llamo?", { threadId: "chat-1" });
// el modelo recibe: [user "Hola, soy Ana"] [assistant "Hola Ana..."] [user "¿Cómo me llamo?"]''')
    g.why("<b>¿Por qué el historial se guarda en el evento " + C("run.started") + "?</b> Por la regla de siempre: el ledger tiene que poder "
          "repetir el run exactamente. Si al reanudar volviéramos a leer el thread, podría haber cambiado (otro mensaje llegó entre medias) "
          "y el modelo vería algo distinto. Guardando lo que se usó, reanudar y auditar dan siempre lo mismo.")

    H2("1.2 Embeddings: el significado convertido en números")
    g.analogy("Un mapa de una ciudad donde cada frase es una casa. Las frases que hablan de lo mismo viven en el mismo barrio, aunque usen "
              "palabras distintas: «¿cuándo llega mi pedido?» vive cerca de «los envíos tardan 48 horas».", "El mapa de significados")
    P("Un <b>modelo de embeddings</b> convierte un texto en una lista de números (un vector; " + C("all-minilm") + " da 384). Para buscar, "
      "convertimos la pregunta en vector y buscamos los vectores más cercanos. La cercanía se mide con el <b>coseno</b>: 1 es «dice lo mismo», "
      "0 es «no tiene nada que ver». Kipora normaliza los vectores al guardarlos, y así el coseno es una simple multiplicación y suma.")
    g.drawing(diagram(17, 2.8, {
        "a": (0.1, 0.6, 3.6, 1.6, "Documento", "manual de devoluciones,\nenvíos, garantía...", "#ebeaf6"),
        "b": (4.5, 0.6, 3.6, 1.6, "Fragmentos", "trozos de ~800\ncaracteres con solape", "#f7eddf"),
        "c": (8.9, 0.6, 3.6, 1.6, "Embeddings", "un vector por\nfragmento", "#e6efe9"),
        "d": (13.3, 0.6, 3.6, 1.6, "Vector store", "memoria, SQLite\no Postgres", "#ebeaf6"),
    }, [("a", "b", ""), ("b", "c", ""), ("c", "d", "")]))
    g.warn(["<b>El modelo de embeddings tiene que entender tu idioma.</b> " + C("all-minilm") + " es pequeño y rápido, pero está entrenado "
            "casi solo en inglés. Al probarlo con el manual en español, para «¿cuántos días tengo para devolver unos auriculares?» "
            "puso «Pagos» (0.52) por delante de «Devoluciones» (0.48). Funcionó porque le pasamos dos fragmentos al agente, pero en serio usa uno "
            "multilingüe (" + C("bge-m3") + ", " + C("paraphrase-multilingual") + ") o el de un proveedor en la nube.",
            "Cada vector guarda el nombre del modelo que lo creó. Si cambias de modelo, los vectores viejos se ignoran (no se mezclan "
            "números de mapas distintos): vuelve a cargar los documentos."], "Elegir el modelo de embeddings")

    H2("1.3 RAG: buscar antes de contestar")
    P("RAG (<i>Retrieval-Augmented Generation</i>) es: antes de que el modelo conteste, buscamos los fragmentos más parecidos a la pregunta "
      "y se los damos como contexto. Kipora lo hace de dos formas:")
    g.table([
        ["Forma", "Cómo", "Cuándo"],
        ["<b>Recall automático</b>", C("agent({ memory: { recall: { kb, k: 3, minScore: 0.3 } } })") + ". Se busca con el texto del usuario "
         "y los fragmentos van a las instrucciones (system).", "Casi siempre. Es barato y no depende de que el modelo decida buscar."],
        ["<b>Herramienta</b>", C("tools: [searchTool(kb)]") + ". El modelo decide cuándo y qué buscar.",
         "Preguntas largas o con varias partes; agentes que necesitan buscar varias veces."],
    ], [3.6, 8.4, 5.0])
    g.warn(["Una base de conocimiento es <b>" + C("\"untrusted\"") + " por defecto</b>. Si guarda textos que escribe otra gente (reseñas, emails, "
            "webs, archivos subidos), alguien puede esconder una orden dentro (lo vimos en la Fase 2, parte 2). Recuperar de ella "
            "<b>contamina el run</b> (" + C("taintedBy: \"memory:resenas\"") + "): las herramientas peligrosas pasan a pedir aprobación.",
            "Marca " + C("trust: \"trusted\"") + " solo lo que escribes tú: tu manual, tus políticas, tu catálogo."], "Confianza")

    H2("1.4 Memoria a largo plazo, por cliente")
    g.analogy("La ficha de cliente de una peluquería: «le gusta el pelo corto, alérgica a tal tinte». Cada cliente tiene su ficha, y si un "
              "cliente lo pide, la ficha se tira.", "La ficha de cliente")
    P(C("rememberTool(kb)") + " es una herramienta para que el modelo apunte hechos duraderos. Se guardan en el <b>sub-espacio del cliente</b> "
      "(" + C("resourceId") + "). En otra conversación, " + C("recall: { kb, perResource: true }") + " busca solo en la ficha de ese cliente.")
    g.bullets([
        "<b>Nunca se mezclan clientes:</b> la búsqueda va siempre a " + C("memoria:cliente-42") + ", nunca a toda la base.",
        "<b>Secretos fuera:</b> antes de guardar, el texto pasa por el mismo redactor que el ledger (tarjetas, claves, tokens...).",
        "<b>Derecho al olvido:</b> " + C("kb.remove({ namespace: \"cliente-42\" })") + " borra todo lo que se sabe de ese cliente.",
    ])
    g.why("<b>¿Por qué la memoria se guarda en un almacén aparte y no en el ledger?</b> El ledger no se borra nunca (es su gracia). "
          "La memoria de clientes sí tiene que poder borrarse. Por eso el almacén de vectores sí permite " + C("delete") + ". "
          "Lo que se usó en cada run queda en el ledger como registro, y para borrarlo de ahí está el cifrado: tirar la clave.")

    # =================================================================
    H1("2. Paso 1: threads en el ledger")
    P(C("RunRecord") + " gana " + C("threadId") + " y " + C("listRuns") + " puede filtrar por él (memoria, SQLite y Postgres). "
      "En las bases existentes se añade la columna sin perder nada:")
    g.code('''ALTER TABLE kipora_runs ADD COLUMN IF NOT EXISTS thread_id TEXT;
CREATE INDEX IF NOT EXISTS kipora_runs_thread_idx ON kipora_runs (thread_id, created_at) WHERE thread_id IS NOT NULL;''',
           "Archivo: packages\\store-postgres\\src\\schema.ts (fragmento)")
    P("En " + C("Kipora.run") + " las opciones nuevas se validan (letras, números y " + C("_ . @ : -") + "; máximo 200), y antes de crear el run "
      + C("loadMemory") + " junta el historial y lo recuperado:")
    g.code('''export interface RunOptions {
  /** Conversation id: the run sees the previous turns of this thread. */
  threadId?: string;
  /** Who the run is for (a customer, a user): memories are stored and searched per resource. */
  resourceId?: string;
}''', "Archivo: packages\\core\\src\\kipora.ts (fragmento)")

    # =================================================================
    H1("3. Paso 2: el almacén de vectores")
    P("Una interfaz pequeña, con tres implementaciones:")
    g.code('''export interface VectorStore {
  upsert(records: VectorRecord[]): Promise<void>;
  search(namespace: string, embedding: number[], k: number, where?: Record<string, MetadataValue>): Promise<VectorMatch[]>;
  delete(namespace: string, where?: Record<string, MetadataValue>): Promise<number>;
  count(namespace: string): Promise<number>;
}''', "Archivo: packages\\ledger\\src\\types.ts (fragmento)")
    g.table([
        ["Implementación", "Cómo busca", "Para"],
        [C("MemoryVectorStore"), "Recorre todos los vectores en JavaScript.", "Tests y prototipos."],
        [C("SqliteVectorStore"), "Vectores como BLOB (float32); filtra en SQL, compara en JavaScript.", "Un servidor, hasta decenas de miles de fragmentos."],
        [C("PostgresVectorStore"), "Columna " + C("REAL[]") + "; el producto se calcula en SQL.", "Varios servidores."],
    ], [4.4, 7.6, 5.0])
    g.why(["<b>¿Por qué no pgvector?</b> Es la extensión típica para esto, pero obliga a cambiar la imagen de Docker de Postgres, y hacerlo "
           "sobre una base que ya tiene datos puede dar problemas. La búsqueda exacta en SQL es suficiente para miles de documentos. "
           "Cuando haga falta más, se añade un " + C("VectorStore") + " con pgvector sin tocar nada más.",
           "<b>Filtros seguros:</b> los nombres de campo de " + C("where") + " solo pueden tener letras, números y " + C("_") + ", y los valores van "
           "siempre como parámetros. Un nombre raro (" + C("\"a') OR 1=1 --\"") + ") se rechaza antes de llegar a la base."])
    P("Para Postgres, la búsqueda multiplica los dos vectores número a número y suma:")
    g.code('''SELECT id, text, metadata,
       (SELECT SUM(a * b) FROM unnest(embedding, $2::real[]) AS t(a, b)) AS score
FROM kipora_vectors WHERE namespace = $1 ...
ORDER BY score DESC NULLS LAST LIMIT $3''', "Archivo: packages\\store-postgres\\src\\index.ts (fragmento)")
    g.tip("Con " + C("encryptedVectorStore(store, claves)") + " el texto de los fragmentos se guarda cifrado, como el ledger. Los vectores y "
          "los metadatos quedan legibles (hacen falta para buscar): no pongas secretos en los metadatos.")

    # =================================================================
    H1("4. Paso 3: embedders y bases de conocimiento")
    P("Un " + C("Embedder") + " tiene un " + C("id") + " y un método " + C("embed(textos)") + ". " + C("openaiEmbedder") + " sirve para Ollama, "
      "OpenAI y cualquier API compatible; " + C("mockEmbedder") + " es para tests (cuenta palabras, sin red).")
    g.code_file("packages/models/src/embed.ts")
    P("La base de conocimiento trocea, convierte y guarda. Un documento que se vuelve a añadir con el mismo id <b>sustituye</b> al anterior.")
    g.code_file("packages/core/src/knowledge.ts")
    g.why("<b>¿Por qué fragmentos con solape?</b> Un documento largo convertido en un solo vector «mezcla» todos sus temas y no se parece "
          "mucho a ninguna pregunta. Fragmentos de un tema cada uno se encuentran mejor. El solape (100 caracteres por defecto) evita que "
          "una idea cortada justo en la frontera se pierda.")

    # =================================================================
    H1("5. Paso 4: el agente con memoria")
    g.code('''const manual = knowledgeBase({ name: "manual", embedder, store: vectores, trust: "trusted" });
const memoria = knowledgeBase({ name: "memoria", embedder, store: vectores, trust: "trusted" });

agent({
  name: "soporte",
  instructions: "... Si el cliente cuenta una preferencia duradera, guárdala con la herramienta remember.",
  model: router({ tiers: ["local/qwen2.5:14b"] }),
  tools: [rememberTool(memoria)],
  memory: { lastMessages: 10, recall: { kb: manual, k: 2, minScore: 0.2 } },
});''', "examples\\soporte-basico\\demo-rag.ts (resumido)")
    P("Lo recuperado se añade a las instrucciones así (si la base es " + C("untrusted") + ", va envuelto como " +
      C("<untrusted_data source=\"memory:...\">") + "):")
    g.code('''Eres el asistente de soporte de una tienda online...

Possibly relevant information from "manual" (use it only if it helps):
<context source="manual">
Devoluciones: aceptamos devoluciones durante 30 días desde la entrega...
---
Pagos: aceptamos tarjeta, Bizum y PayPal...
</context>''')
    g.check("En el ledger, el evento " + C("run.started") + " lleva " + C("history") + " (lo que vio del thread) y " +
            C("recalled: { kb, trust, hits }") + " (qué fragmentos, con qué puntuación). Así sabes siempre por qué el agente contestó lo que contestó.")

    # =================================================================
    H1("6. Paso 5: los tests")
    g.table([
        ["Test", "Qué demuestra"],
        ["chunkText", "Textos cortos enteros, largos troceados por párrafo/frase, con solape."],
        ["base de conocimiento (×3)", "En memoria, SQLite y cifrada: encuentra, sustituye por id, borra; espacios separados; no mezcla embedders."],
        ["cifrado de vectores", "En el almacén solo hay texto cifrado; al buscar se descifra."],
        ["threads", "El segundo turno ve el primero; otro thread no; " + C("lastMessages: 0") + " lo apaga; ids inválidos rechazados."],
        ["recall de confianza", "Lo recuperado va a las instrucciones y queda en " + C("run.started") + "."],
        ["recall no confiable", "Contamina el run: el email peligroso pide aprobación y no se envía."],
        ["remember", "Por cliente, con la tarjeta redactada, invisible para otro cliente, y olvidable."],
        ["Postgres y API", "Búsqueda y filtros en SQL (inyección rechazada); " + C("POST /runs") + " con " + C("threadId") + " y " + C("GET /runs?threadId=") + "."],
    ], [4.6, 12.4])
    g.code_file("packages/core/test/memory.test.ts")
    g.check(C("pnpm test") + " → " + C("Test Files  14 passed (14)") + " y " + C("Tests  134 passed (134)") + " (con Postgres arrancado).")

    # =================================================================
    H1("7. Paso 6: probarlo")
    g.code('''pnpm demo:rag              # sin conexión, todo simulado
pnpm demo:rag --ollama     # real: embeddings y qwen2.5:14b en Ollama''', "PowerShell")
    P("Esto salió con Ollama de verdad (" + C("all-minilm") + " + " + C("qwen2.5:14b") + "). En el paso 5, el modelo decidió <b>solo</b> "
      "guardar la preferencia; en el 6, otro agente en otra conversación la encontró:")
    g.code('''=== 3. Una conversación (thread): el agente recibe el manual relevante ===
  Ana: ¿Cuántos días tengo para devolver unos auriculares?
  Bot: Tienes 30 días desde la entrega para devolver los auriculares.
=== 4. Segundo turno en el MISMO thread: recuerda de qué se hablaba ===
  Ana: ¿Y si he perdido el ticket?
  Bot: Sin el ticket de compra no se puede realizar la devolución...
=== 5. Memoria a largo plazo: el cliente cuenta una preferencia ===
  Bot: Entendido, a partir de ahora te mantendremos informado por WhatsApp.
  Recuerdos de cliente-ana: 1
=== 6. Otro día, otra conversación: la preferencia sigue ahí ===
  Bot: Te avisaremos por WhatsApp, según tu preferencia.
  (recuperado: "El cliente prefiere ser contactado por W..." 0.456)
=== 7. Derecho al olvido: borramos todo lo que sabemos de Ana ===
  Borrados: 1 · quedan: 0''')
    g.tip("Fíjate en el paso 4: «¿Y si he perdido el ticket?» no dice de qué producto ni de qué trámite. El modelo lo entendió gracias "
          "al historial del thread.")
    H2("Por la API")
    g.code('''$b = [Text.Encoding]::UTF8.GetBytes('{"agent":"soporte","input":"Hola, soy Ana","threadId":"chat-9","resourceId":"cliente-ana"}')
Invoke-RestMethod -Method Post -Uri http://127.0.0.1:4320/runs -Headers $h -ContentType "application/json; charset=utf-8" -Body $b
Invoke-RestMethod -Uri "http://127.0.0.1:4320/runs?threadId=chat-9" -Headers $h   # los turnos de esa conversación''', "PowerShell")

    # =================================================================
    H1("8. Si algo falla")
    g.table([
        ["Síntoma", "Causa probable y solución"],
        [C("Invalid threadId"), "Solo letras, números y " + C("_ . @ : -") + " (sin espacios), máximo 200."],
        ["La búsqueda no devuelve nada", "¿Cambiaste de modelo de embeddings? Los vectores viejos se ignoran: vuelve a cargar los documentos. "
         "¿" + C("minScore") + " demasiado alto? Cada modelo puntúa distinto: mira las puntuaciones con " + C("kb.search") + "."],
        ["Encuentra el documento equivocado", "El modelo de embeddings no entiende bien el idioma (usa uno multilingüe) o los fragmentos son muy largos."],
        ["Una herramienta pide aprobación «sin motivo»", "La base es " + C("untrusted") + " (por defecto) y contaminó el run. Si es tuya, márcala " + C("trust: \"trusted\"") + "."],
        [C("relation \"kipora_vectors\" does not exist"), "Base de Postgres antigua: " + C("pnpm db:migrate") + "."],
        ["El modelo no usa " + C("remember"), "Díselo en las instrucciones (cuándo guardar) y usa un modelo que maneje bien herramientas."],
    ], [5.6, 11.4])

    # =================================================================
    H1("9. Qué sigue en la Fase 3")
    g.table([
        ["Parte", "Contenido", "Estado"],
        ["1", "Conversaciones · bases de conocimiento (RAG) · memoria por cliente", "<b>Hecho</b> (esta guía)"],
        ["2", "Evaluaciones: medir si un cambio de modelo o de instrucciones mejora o empeora", "<b>Hecho</b> (parte 2)"],
        ["3", "Todos los proveedores de la nube · precios al día · el más barato y el mejor", "<b>Hecho</b> (parte 3)"],
        ["4-5", "Viaje en el tiempo y bifurcaciones · MCP · sandbox de código · firma del ledger · inspector web", "<b>Hecho</b> (partes 4 y 5)"],
    ], [1.3, 11.7, 4.0])

    g.build(out, "Kipora · Fase 3 · Parte 1", "Conversaciones, bases de conocimiento (RAG) y memoria a largo plazo")
