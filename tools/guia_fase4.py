# -*- coding: utf-8 -*-
"""Manual de la Fase 4: varias empresas en un mismo Kipora (multi-tenant) y derecho de supresión (RGPD)."""
from pathlib import Path
from pdfkit import Guide, C, diagram


def build(root: Path, out: Path):
    g = Guide(root, "Kipora · Fase 4 · Varias empresas y RGPD")
    P, H1, H2, H3 = g.P, g.H1, g.H2, g.H3

    g.cover("Kipora",
            "Fase 4<br/>Varias empresas y derecho al olvido",
            "Manual de uso: para qué sirve, cómo se instala y cómo se usa bien<br/>"
            "Empresas clientes (tenants) · límites diarios · claves propias · borrado RGPD sobre un ledger que no se borra",
            "Probado en Windows 11 · Node 24 · pnpm 12 · SQLite y Postgres 17")

    # =================================================================
    H1("0. Para qué sirve esta fase")
    P("Hasta la Fase 3, Kipora servía a <b>una</b> organización: la tuya. Esta fase resuelve los dos problemas que aparecen "
      "en cuanto lo ofreces a otros:")
    g.table([
        ["Problema", "Qué hace Kipora ahora"],
        ["Atiendes a <b>varias empresas</b> con el mismo servidor: ACME no debe ver nada de BETA, y cada una paga lo suyo.",
         "Cada run pertenece a una empresa (" + C("tenantId") + "). Cada empresa tiene su clave de API, sus límites diarios "
         "de gasto y de runs, y, si quiere, <b>sus propias claves</b> de OpenAI, Gemini..."],
        ["Una persona pide que <b>borres sus datos</b> (RGPD, art. 17), pero el ledger de Kipora es de solo añadir: "
         "no se puede borrar nada sin romper la cadena de hashes.",
         "Los datos de cada persona se cifran con <b>una llave solo suya</b>. Borrar a la persona es destruir esa llave: "
         "sus datos quedan ilegibles para siempre, y la cadena sigue verificando."],
    ], [7.0, 10.0])
    H2("¿Lo necesito?")
    g.table([
        ["Tu situación", "Qué activar"],
        ["Un solo negocio, sin datos personales en los mensajes.", "Nada de esta fase. Kipora funciona igual que antes."],
        ["Un solo negocio, pero los clientes escriben su nombre, DNI, dirección...", "<b>Derecho de supresión</b> (capítulo 4). "
         "Es la forma correcta de cumplir el RGPD con un registro inalterable."],
        ["Ofreces el agente a otras empresas (SaaS, agencia, franquicias).", "<b>Tenants</b> (capítulo 3) y, casi seguro, también "
         "el derecho de supresión: tus clientes te lo exigirán como encargado del tratamiento."],
    ], [7.6, 9.4])
    g.table([
        ["Pieza", "Para qué sirve", "Dónde"],
        ["<b>Tenant</b>", "La empresa cliente. Separa runs, conversaciones, memorias, gastos y aprobaciones.", C("{ tenantId }") + " en " + C("run()")],
        ["<b>Clave de API de empresa</b>", "Una clave que solo ve y crea runs de su empresa.", C("pnpm api:key x --tenant acme")],
        ["<b>Límites diarios</b>", "Máximo de USD y de runs al día por empresa. Al pasarse: 429.", C("tenants.quota")],
        ["<b>Claves propias de proveedor</b>", "La empresa paga sus llamadas con su cuenta de OpenAI, Gemini...", C("tenants.providers")],
        ["<b>Llave por persona</b>", "Cifra los datos de cada " + C("resourceId") + " con su propia llave.", C("encryptedStore(..., { subjects })")],
        ["<b>Borrar a una persona</b>", "Destruye su llave y sus memorias, y lo deja apuntado en el ledger.", C("DELETE /subjects/:id")],
        ["<b>Permiso " + C("subjects:erase") + "</b>", "Solo quien lo tiene puede borrar. No viene en las claves normales.", C("pnpm api:key dpo subjects:erase")],
    ], [4.0, 8.4, 4.6])

    # =================================================================
    H1("1. Conceptos: empresa, persona y conversación")
    P("Kipora usa tres identificadores en cada run. Es importante no confundirlos, porque de ellos depende qué se separa y qué se puede borrar:")
    g.drawing(diagram(17, 4.6, {
        "t": (0.0, 3.1, 5.0, 1.3, "tenantId = \"acme\"", "la empresa cliente", "#EEF3FB"),
        "r1": (6.0, 3.1, 5.0, 1.3, "resourceId = \"cliente-42\"", "una persona (Ana)", "#EEF8EE"),
        "r2": (6.0, 0.4, 5.0, 1.3, "resourceId = \"cliente-7\"", "otra persona (Luis)", "#EEF8EE"),
        "th1": (12.0, 3.1, 5.0, 1.3, "threadId = \"chat-1\"", "una conversación de Ana", "#F7EDDF"),
        "th2": (12.0, 1.75, 5.0, 1.0, "threadId = \"chat-2\"", "otra conversación", "#F7EDDF"),
    }, [("t", "r1", ""), ("t", "r2", ""), ("r1", "th1", ""), ("r1", "th2", "")]),
        "Una empresa tiene personas; una persona tiene conversaciones. El mismo «cliente-42» en otra empresa es otra persona.")
    g.table([
        ["Identificador", "Qué es", "Qué consigue"],
        [C("tenantId"), "La empresa a la que das servicio. Letras, números, " + C("_ . -") + " (máx. 64).",
         "Aislamiento: listas, costes, conversaciones, memorias y aprobaciones de una empresa nunca se mezclan con otra."],
        [C("resourceId"), "La persona para la que trabaja el run (tu id de cliente, de usuario...).",
         "Memoria a largo plazo por persona y, con cifrado, <b>su llave</b>: es lo que permite borrarla."],
        [C("threadId"), "Una conversación.", "El run ve los mensajes anteriores de esa conversación (de esa empresa)."],
    ], [2.8, 6.6, 7.6])
    g.warn("Si un run trata datos de una persona, <b>pásale siempre su " + C("resourceId") + "</b>. Lo que se guarde sin "
           + C("resourceId") + " se cifra con la llave general y <b>no se puede borrar por persona</b>.", "La regla de oro del RGPD")

    H2("1.1 Borrar sin borrar: la llave de cada persona")
    g.analogy("Imagina un archivo donde nada se puede sacar ni tachar (el ledger). Si guardas los papeles de Ana en una caja fuerte "
              "con una llave solo suya, para «borrar» a Ana basta con <b>destruir su llave</b>: los papeles siguen en el archivo, "
              "pero nadie podrá leerlos nunca, ni siquiera con una copia de seguridad del archivo.", "La caja fuerte")
    P("Esto se llama <i>crypto-shredding</i> y es la técnica aceptada para cumplir el derecho de supresión en sistemas de registro "
      "inalterable. En Kipora funciona así:")
    g.steps([
        "Cuando llega el primer run de Ana (" + C("resourceId: \"cliente-42\"") + "), Kipora crea una llave aleatoria para ella, la "
        "cifra con tu llave general (" + C("KIPORA_ENCRYPTION_KEYS") + ") y la guarda en la <b>tabla de llaves</b>.",
        "Todo lo personal de sus runs (lo que escribe, lo que responde el agente, los datos de las herramientas) se cifra con su llave. "
        "La base de datos nunca guarda «cliente-42», sino una referencia opaca (" + C("sub_HoXzk6...") + ").",
        "Al borrar a Ana, Kipora destruye su fila en la tabla de llaves y sus memorias, y apunta en el ledger <b>que</b> se borró "
        "(quién, cuándo, qué referencia), sin ningún dato suyo.",
        "Desde ese momento, sus runs se ven como " + C("{ _erased: true }") + ". La cadena de hashes y las firmas siguen verificando.",
    ])
    g.table([
        ["Tras borrar a una persona...", "Queda", "Desaparece"],
        ["Sus runs", "Que existieron, cuándo, qué agente, qué herramientas, cuánto costaron", "Lo que escribió y lo que se le respondió"],
        ["Sus eventos del ledger", "El orden, los hashes, las firmas (la cadena verifica)", "El contenido personal (ilegible)"],
        ["Sus memorias (" + C("rememberTool") + ", recuerdo por persona)", "—", "Todas"],
        ["El propio borrado", "Un run de auditoría " + C("_erasure") + ": quién, cuándo, referencia, firmado", "—"],
    ], [4.8, 6.6, 5.6])
    g.why("¿Por qué no borrar las filas del ledger? Porque entonces cualquiera podría borrar también lo que le incomoda y decir que "
          "fue una petición RGPD. Con la llave por persona, el registro de <b>qué pasó</b> sigue intacto y verificable; solo se "
          "pierde <b>lo que dijo</b> esa persona. Además, cada evento lleva un valor aleatorio cifrado (" + C("_salt") + ") para que "
          "nadie pueda adivinar el contenido borrado probando textos contra el hash.")

    # =================================================================
    H1("2. Instalación desde cero")
    P("Si ya tienes Kipora de fases anteriores, salta a <b>2.3 Actualizar</b>.")
    H2("2.1 Requisitos")
    g.table([
        ["Programa", "Para qué", "Cómo comprobarlo / instalarlo"],
        ["<b>Node 22.5+</b> (recomendado 24)", "Ejecuta Kipora (trae SQLite integrado).", C("node -v") + " · nodejs.org"],
        ["<b>pnpm</b>", "Instala los paquetes del monorepo.", C("corepack enable") + " y luego " + C("pnpm -v")],
        ["<b>Git</b>", "Bajar y actualizar el código.", C("git --version")],
        ["Ollama (opcional)", "Modelo local gratis (" + C("qwen2.5:14b") + ").", "ollama.com · " + C("ollama pull qwen2.5:14b") + " (≈9 GB)"],
        ["Docker (opcional)", "Postgres para producción o varios servidores.", C("docker --version")],
        ["Python + reportlab (opcional)", "Regenerar estas guías.", C("pip install reportlab")],
    ], [4.4, 5.6, 7.0])
    H2("2.2 Pasos")
    g.code('''cd C:\\Source\\Kipora
pnpm install                 # dependencias de todos los paquetes
copy .env.example .env       # tu configuración (nunca se sube a Git)
pnpm test                    # 208 tests, sin red ni gasto: si pasan, la instalación está bien''', "1. Código y comprobación")
    g.code('''pnpm enc:key k1              # llave general de cifrado: pega la línea en KIPORA_ENCRYPTION_KEYS de .env
pnpm sign:key k1             # firma del ledger (opcional): KIPORA_SIGNING_KEY y KIPORA_VERIFY_KEYS''', "2. Llaves (se muestran una sola vez)")
    g.warn(["Guarda una copia de " + C("KIPORA_ENCRYPTION_KEYS") + " en tu gestor de contraseñas. <b>Si la pierdes, pierdes todos los "
            "datos cifrados</b>, también las llaves de cada persona (van cifradas con ella).",
            "Sin " + C("KIPORA_ENCRYPTION_KEYS") + " no hay llaves por persona, y el borrado RGPD responde 501 (no configurado)."], "La llave general")
    g.code('''pnpm db:up                   # Postgres 17 en Docker, puerto 5434
pnpm db:migrate              # tablas, triggers de solo-añadir, permisos y la tabla de llaves por persona
# en .env deja KIPORA_PG_URL=postgres://kipora_app:...@127.0.0.1:5434/kipora''', "3. Postgres (opcional; sin esto se usa SQLite)")
    g.code('''pnpm api:key admin                     # tú: ve todas las empresas
pnpm api:key acme-app --tenant acme    # la aplicación de ACME: solo ve lo de ACME
pnpm api:key dpo subjects:erase        # el delegado de protección de datos: solo puede borrar personas
# cada comando muestra la clave UNA vez y la entrada que pegas en KIPORA_API_KEYS (un array JSON en una línea)''', "4. Claves de API")
    g.code('''pnpm api
# Kipora API en http://127.0.0.1:4320 · modelos local/qwen2.5:14b · ledger SQLite cifrado
# Empresas: acme, beta
# Derecho de supresión: activo (claves por persona)
# Claves cargadas: admin [...] · acme-app (acme) [...] · dpo [subjects:erase]''', "5. Arrancar")
    g.check("Las líneas «Empresas» y «Derecho de supresión: activo» confirman que la configuración se ha leído. "
            "Si pone «inactivo», falta " + C("KIPORA_ENCRYPTION_KEYS") + ".")

    H2("2.3 Actualizar desde la Fase 3")
    g.steps([
        C("git switch main") + " y " + C("git pull") + "; después " + C("pnpm install") + ".",
        "<b>Postgres</b>: vuelve a ejecutar " + C("pnpm db:migrate") + ". Añade las columnas " + C("tenant_id") + " y " + C("resource_id") +
        " y la tabla " + C("kipora_subject_keys") + ", con permiso para que la aplicación borre llaves (nunca eventos). "
        "<b>SQLite</b> se actualiza solo al arrancar.",
        "Los runs antiguos no tienen empresa (en los costes salen como «(sin empresa)») y siguen cifrados con la llave general: se leen igual, "
        "pero no se pueden borrar por persona. Solo los runs nuevos con " + C("resourceId") + " usan llave propia.",
    ])

    # =================================================================
    H1("3. Varias empresas (tenants)")
    H2("3.1 Una clave de API por empresa")
    P("Es la forma recomendada: la aplicación de cada empresa usa su propia clave, y Kipora pone la empresa en cada run por ella. "
      "Así un error en tu código no puede mezclar datos.")
    g.table([
        ["La clave de ACME...", "Resultado"],
        ["crea un run (" + C("POST /runs") + ")", "El run es de " + C("acme") + " aunque no lo diga."],
        ["pide " + C("tenantId: \"beta\""), C("403") + ": no puede actuar en nombre de otra empresa."],
        ["lee un run de BETA por su id", C("404") + ": para ella, ese run no existe (ni siquiera sabe que existe)."],
        ["lista runs, costes o aprobaciones", "Solo ve los de ACME."],
        ["borra a una persona (con " + C("subjects:erase") + ")", "Solo a personas de ACME."],
    ], [6.0, 11.0])
    P("Una clave <b>sin</b> " + C("--tenant") + " es de plataforma: ve todo y puede indicar " + C("tenantId") + " en cada petición. "
      "Úsala solo para ti y tus herramientas internas.")
    g.code('''$h = @{ Authorization = "Bearer $env:KIPORA_API_KEY" }
Invoke-RestMethod -Method Post http://127.0.0.1:4320/runs -Headers $h -ContentType "application/json" `
  -Body '{"agent":"soporte","input":"¿Dónde está mi pedido 1234?","resourceId":"cliente-42","threadId":"chat-1"}'
Invoke-RestMethod "http://127.0.0.1:4320/costs?groupBy=tenant" -Headers $h      # gasto por empresa (clave de plataforma)''', "PowerShell")

    H2("3.2 Desde código")
    g.code('''const kipora = new Kipora({ store, providers, agents, tenants: { required: true } });
await kipora.run("soporte", "Hola", { tenantId: "acme", resourceId: "cliente-42", threadId: "chat-1" });
await kipora.costReport({ groupBy: "tenant" });                 // [{ key: "acme", costUsd, count }, ...]
await kipora.store.listRuns!({ tenantId: "acme" });''', "TypeScript")
    P("Con " + C("required: true") + " (o " + C("KIPORA_TENANTS_REQUIRED=1") + " en el ejemplo) un run sin empresa se rechaza: "
      "útil cuando todo tu tráfico es de clientes y no quieres runs «huérfanos».")

    H2("3.3 Límites diarios")
    P("En el ejemplo, los límites y las claves de cada empresa se leen de un fichero JSON (" + C("KIPORA_TENANTS_FILE=tenants.json") + "):")
    g.code('''{
  "acme": { "maxUsdPerDay": 5, "maxRunsPerDay": 500 },
  "beta": { "maxRunsPerDay": 100, "keys": { "GEMINI_API_KEY": "..." } }
}''', "tenants.json")
    g.bullets([
        C("maxRunsPerDay") + ": se comprueba al empezar cada run. Pasado el límite, la API responde " + C("429 quota_exceeded") + " y no se crea nada.",
        C("maxUsdPerDay") + ": se comprueba <b>antes de cada llamada al modelo</b>. Si se alcanza a mitad de un run, ese run termina como " +
        C("failed") + " (código " + C("quota") + ") en lugar de seguir gastando.",
        "El día es el día UTC. Lo gastado se calcula desde el propio ledger, así que funciona igual con varios servidores.",
        "Una empresa que no está en el fichero no tiene límites. Si quieres un límite para todas, escríbelo en código: " +
        C("quota: (id) => datos[id] ?? { maxUsdPerDay: 1 }") + ".",
    ])

    H2("3.4 Que cada empresa use sus propias claves de IA")
    P("Con " + C("\"keys\"") + " en " + C("tenants.json") + " (mismos nombres que en " + C(".env") + "), las llamadas de esa empresa van con "
      "<b>su</b> cuenta del proveedor: tú no pagas sus tokens y ellos ven el gasto en su factura.")
    g.bullets([
        "Las claves de la empresa <b>sustituyen</b> a las de " + C(".env") + ", nunca se mezclan: si BETA no tiene clave para un modelo de " +
        C("KIPORA_CLOUD_MODELS") + ", su run falla con un mensaje claro (código " + C("config") + ") y no se envía nada a ningún sitio.",
        "Por eso, sus " + C("keys") + " deben cubrir todos los proveedores de la nube que usa el agente. El modelo local (Ollama) siempre está.",
        "Kipora prepara los proveedores de cada empresa la primera vez y los guarda. Si cambias sus claves, reinicia la API "
        "(o, desde código, " + C("kipora.refreshTenant(\"beta\")") + ").",
    ])
    g.warn("Ese fichero contiene claves: está en " + C(".gitignore") + ", pero cuídalo como " + C(".env") + ". En producción, lo normal "
           "es leerlas de tu gestor de secretos dentro de " + C("tenants.providers") + " en lugar de un fichero.", "Secretos")

    H2("3.5 Qué se separa solo")
    g.table([
        ["Qué", "Cómo se separa"],
        ["Conversaciones (" + C("threadId") + ")", "Un run de BETA con " + C("threadId: \"chat-1\"") + " no ve los mensajes del " + C("chat-1") + " de ACME."],
        ["Memorias por persona", "Se guardan en " + C("acme:cliente-42") + ": el «cliente-42» de cada empresa es una persona distinta."],
        ["Documentos de cada empresa", "Añádelos con " + C("{ namespace: subjectSpace({ tenantId: \"acme\" }, \"tenant\") }") +
         " y búscalos con " + C("searchTool(kb, { perTenant: true })") + " o " + C("recall: { perTenant: true }") + "."],
        ["Workflows", "Los agentes hijos heredan la empresa y la persona del workflow."],
        ["Aprobaciones y panel", "Con una clave de empresa, " + C("/approvals") + " y el panel solo muestran lo suyo. El panel tiene «Empresa» en el gráfico de gasto."],
    ], [4.4, 12.6])

    # =================================================================
    H1("4. Derecho de supresión (RGPD)")
    H2("4.1 Activarlo")
    g.steps([
        "Ten " + C("KIPORA_ENCRYPTION_KEYS") + " en " + C(".env") + " (capítulo 2).",
        "Indica dónde se guardan las llaves por persona. En el ejemplo es automático: con Postgres, la tabla " + C("kipora_subject_keys") +
        "; con SQLite, un fichero aparte (" + C("KIPORA_SUBJECT_KEYS_DB") + ", por defecto " + C("kipora-keys.db") + ").",
        "Pasa " + C("resourceId") + " en todos los runs que traten datos de una persona.",
        "Crea la clave del responsable: " + C("pnpm api:key dpo subjects:erase") + ".",
    ])
    g.code('''const store = encryptedStore(postgresStore(url), parseEncryptionKeys(process.env.KIPORA_ENCRYPTION_KEYS), {
  subjects: postgresSubjectKeys(url),          // o sqliteSubjectKeys("kipora-keys.db")
});''', "En tu propio código")

    H2("4.2 Borrar a una persona")
    g.code('''$h = @{ Authorization = "Bearer $env:KIPORA_DPO_KEY" }
Invoke-RestMethod -Method Delete http://127.0.0.1:4320/subjects/cliente-42 -Headers $h
# ref          : sub_HoXzk6xNCK5HXffWtqcwyTMN7uy4fLGV
# keyDeleted   : True
# knowledgeBases : {@{name=memoria; removed=3}}
# auditRunId   : run_7d27518f-...''', "PowerShell")
    g.table([
        ["Campo", "Significado"],
        [C("ref"), "Cómo conocía la base de datos a esa persona. Guárdalo en tu registro de solicitudes RGPD."],
        [C("keyDeleted"), C("false") + " si no había llave: la persona no tenía datos cifrados o ya se había borrado. No es un error."],
        [C("knowledgeBases"), "Memorias borradas en cada base de conocimiento."],
        [C("auditRunId"), "El run que deja constancia del borrado en el ledger (firmado si tienes firma)."],
    ], [3.6, 13.4])
    g.bullets([
        "Con una clave de plataforma, para una persona de una empresa añade " + C("?tenantId=acme") + ". Con la clave de ACME no hace falta.",
        "Desde código: " + C("await kipora.eraseSubject(\"cliente-42\", { by: \"dpo@empresa.com\", tenantId: \"acme\" })") + ". " +
        C("by") + " es obligatorio: queda en el ledger quién lo pidió.",
        "Es <b>irreversible</b>. Antes de llamar, comprueba la identidad de quien lo pide, como harías con cualquier solicitud RGPD.",
    ])

    H2("4.3 Qué memorias se borran")
    P("Kipora borra lo que sabe que es de esa persona: las memorias guardadas con " + C("rememberTool") + ", las de " +
      C("searchTool(kb, { perResource: true })") + " y las del recuerdo automático por persona (" + C("recall: { perResource: true }") +
      "), en los agentes registrados. Si guardas datos de personas en otras bases de conocimiento, pásalas:")
    g.code('''await kipora.eraseSubject("cliente-42", { by: "dpo", knowledgeBases: [historialCompras] });''', "TypeScript")

    H2("4.4 Qué se ve después")
    g.bullets([
        "En el panel y en la línea de tiempo, los pasos de esa persona aparecen como «(personal data erased)».",
        C("GET /runs/:id/verify") + " sigue diciendo " + C("ok: true") + ", con " + C("erased: N") + " (eventos comprobados solo como eslabón). "
        "Igual " + C("pnpm ledger:verify") + " sobre un export: «intact (N events with erased personal data: checked as links)».",
        "Un run borrado no se puede reanudar ni bifurcar: no queda nada que el modelo pueda leer.",
        "Si la persona vuelve como cliente, recibe una llave nueva. Lo nuevo se lee; lo antiguo sigue ilegible, y su conversación "
        "anterior ya no aparece en el historial del agente.",
        "Manipular un dato cifrado de una persona <b>viva</b> sigue dando error: el borrado no sirve para esconder alteraciones.",
    ])

    H2("4.5 Lo que Kipora NO puede borrar por ti")
    g.table([
        ["Dónde", "Qué hacer"],
        ["Tus propios sistemas (CRM, base de pedidos, emails enviados)", "Borrarlos tú: Kipora solo responde de lo que guarda Kipora."],
        ["Lo que los proveedores de IA recibieron en sus llamadas", "Revisa su política de retención; para datos sensibles, " + C("privacy: \"local-only\"") + "."],
        ["Runs de esa persona hechos <b>sin</b> " + C("resourceId"), "Van con la llave general: no se pueden borrar por persona. Por eso la regla de oro."],
        ["Webhooks y avisos (Slack...)", "Lo que se envió a esos canales queda allí."],
        ["Copias de seguridad de la <b>tabla de llaves</b>", "Restaurar una copia antigua devolvería llaves borradas: ver capítulo 5."],
    ], [7.0, 10.0])

    # =================================================================
    H1("5. Operar en el día a día")
    H2("5.1 Copias de seguridad")
    g.table([
        ["Qué", "Política recomendada"],
        ["Ledger (" + C("kipora.db") + " o tablas " + C("kipora_runs") + "/" + C("kipora_events") + ")",
         "Copias normales, tan largas como quieras: sin las llaves, lo personal es ilegible."],
        ["Tabla de llaves (" + C("kipora-keys.db") + " o " + C("kipora_subject_keys") + ")",
         "Copias de <b>corta</b> duración (p. ej. 30 días) y documentado en tu registro RGPD: un borrado se vuelve definitivo cuando caduca la última copia."],
        ["Llave general (" + C("KIPORA_ENCRYPTION_KEYS") + ")", "En tu gestor de secretos, con copia. Sin ella no se lee nada, ni el ledger ni las llaves."],
    ], [6.4, 10.6])
    g.code('''pg_dump ... --exclude-table-data=kipora_subject_keys     # copia larga, sin llaves
pg_dump ... --table=kipora_subject_keys                  # copia corta, solo llaves''', "Postgres: dos copias distintas")
    H2("5.2 Rotar la llave general")
    P("Crea una nueva con " + C("pnpm enc:key k2") + " y ponla <b>delante</b>: " + C("KIPORA_ENCRYPTION_KEYS=k2:...,k1:...") +
      ". Lo nuevo se cifra con " + C("k2") + "; lo antiguo (también las llaves de las personas) se sigue leyendo con " + C("k1") +
      ". No quites " + C("k1") + " mientras queden datos cifrados con ella.")
    H2("5.3 Permisos en Postgres")
    P("El rol de la aplicación (" + C("kipora_app") + ") puede borrar llaves de personas y vectores de memoria, pero <b>nunca</b> eventos: "
      "aunque alguien robe su contraseña, no puede reescribir el ledger. El borrado de una persona es exactamente borrar una fila de llaves.")

    # =================================================================
    H1("6. Si algo falla")
    g.table([
        ["Síntoma", "Causa y solución"],
        [C("429 quota_exceeded"), "La empresa llegó a su límite de hoy (UTC). Sube " + C("maxRunsPerDay") + "/" + C("maxUsdPerDay") + " o espera a mañana."],
        ["Run " + C("failed") + " con «daily spend limit»", "El límite de gasto se alcanzó a mitad del run. Es intencionado."],
        ["Run " + C("failed") + " con código " + C("config") + " y el nombre de un proveedor", "Esa empresa tiene " + C("keys") + " propias pero ninguna para ese proveedor. Añádela o quita el modelo de la lista."],
        [C("403") + " al pedir otra empresa", "Una clave de empresa no puede actuar por otra. Usa la clave de esa empresa o una de plataforma."],
        [C("404") + " con un id de run que existe", "El run es de otra empresa (para tu clave no existe)."],
        [C("403") + " en " + C("DELETE /subjects"), "La clave no tiene " + C("subjects:erase") + ". Crea una con " + C("pnpm api:key dpo subjects:erase") + "."],
        [C("501") + " en " + C("DELETE /subjects"), "No hay llaves por persona: falta " + C("KIPORA_ENCRYPTION_KEYS") + "."],
        [C("needs a tenantId"), "Tienes " + C("required: true") + " y el run no dijo su empresa."],
        [C("Invalid tenantId"), "Solo letras, números, " + C("_ . -") + "; máximo 64. Sin " + C("/") + " ni espacios."],
        [C("The subject key table cannot be opened..."), "La tabla de llaves se creó con otra llave general. Añade esa llave antigua a " + C("KIPORA_ENCRYPTION_KEYS") + "."],
        ["Tras borrar, aún se leen datos de la persona", "Esos runs se hicieron sin " + C("resourceId") + " (o con otro id, u otra empresa)."],
        ["«belongs to a person whose data was erased» al reanudar o bifurcar", "Es un run de una persona borrada: ya no hay nada que continuar."],
    ], [6.0, 11.0])

    # =================================================================
    H1("7. Referencia rápida")
    g.table([
        ["Variable (.env)", "Para qué"],
        [C("KIPORA_TENANTS_FILE"), "Fichero JSON con límites y claves de cada empresa (ejemplo)."],
        [C("KIPORA_TENANTS_REQUIRED=1"), "Todo run debe decir su empresa."],
        [C("KIPORA_ENCRYPTION_KEYS"), "Llave general; activa también las llaves por persona."],
        [C("KIPORA_SUBJECT_KEYS_DB"), "SQLite: fichero de llaves por persona (por defecto " + C("kipora-keys.db") + ")."],
    ], [6.0, 11.0])
    g.table([
        ["API", "Permiso", "Qué hace"],
        [C("POST /runs") + " " + C("{ ..., tenantId?, resourceId? }"), C("runs:write"), "Ejecuta. Con clave de empresa, la empresa es la suya."],
        [C("GET /runs?tenantId=") + " · " + C("/costs?groupBy=tenant"), C("runs:read"), "Listar y gasto por empresa."],
        [C("DELETE /subjects/:resourceId[?tenantId=]"), C("subjects:erase"), "Borra a una persona (llave + memorias + auditoría)."],
    ], [6.8, 3.4, 6.8])
    g.table([
        ["Código", "Para qué"],
        [C("new Kipora({ tenants: { providers?, quota?, required? } })"), "Configurar empresas."],
        [C("kipora.run(a, x, { tenantId, resourceId, threadId })"), "Run de una empresa y una persona."],
        [C("kipora.eraseSubject(id, { by, tenantId?, knowledgeBases? })"), "Borrar a una persona."],
        [C("kipora.refreshTenant(id)"), "Recargar los proveedores de una empresa."],
        [C("QuotaError") + " · " + C("isErased(valor)"), "Límite superado · ¿es un dato borrado?"],
        [C("encryptedStore(store, keys, { subjects })"), "Cifrado con llave por persona."],
        [C("sqliteSubjectKeys(ruta)") + " · " + C("postgresSubjectKeys(url)"), "Dónde viven las llaves por persona."],
        [C("subjectSpace({ tenantId, resourceId }, \"resource\" | \"tenant\")"), "Espacio de memoria de una persona o de una empresa."],
        [C("pnpm api:key nombre [permisos] [--tenant id]"), "Clave de API de plataforma o de empresa."],
    ], [9.4, 7.6])

    # =================================================================
    H1("Anexo A. Cómo está hecho por dentro")
    g.bullets([
        "<b>Referencia opaca</b>: " + C("sub_") + " + HMAC-SHA256 de " + C("empresa/persona") + " con un secreto que solo existe cifrado en la "
        "tabla de llaves (fila " + C("_ref") + "). Sin la llave general no se puede calcular quién es quién.",
        "<b>Formato</b>: " + C("ksub1:<ref>:<kid>:<iv>:<tag>:<datos>") + " (AES-256-GCM, ligado al run y al número de evento). Si falta la llave, "
        "o es de otra «vida» de la persona (" + C("kid") + " distinto), el valor se lee como " + C("{ _erased: true }") + ".",
        "<b>Hash</b>: se calcula sobre el contenido en claro, como desde la Fase 2. Al verificar, un evento borrado se comprueba solo como "
        "eslabón (que su hash y el anterior encajen); los demás, completos. El " + C("_salt") + " aleatorio impide adivinar el contenido por fuerza bruta.",
        "<b>Columnas nuevas</b>: " + C("tenant_id") + " y " + C("resource_id") + " (la referencia, nunca el id real) en " + C("runs") + ", con índices.",
        "<b>Tests</b>: " + C("tenants.test.ts") + " (9), " + C("erasure.test.ts") + " (6), " + C("api.test.ts") + " (empresas y borrado) y Postgres. "
        + C("pnpm test") + " → 208 tests.",
    ])

    H1("Qué viene")
    g.table([
        ["Fase", "Contenido", "Estado"],
        ["1", "Agentes, herramientas, router local/nube, ledger durable", "<b>Hecho</b>"],
        ["2", "Aprobaciones, API, datos no fiables, workflows, cifrado, panel", "<b>Hecho</b>"],
        ["3", "Memoria y RAG, evals, todos los proveedores, viaje en el tiempo, MCP, sandbox, firma", "<b>Hecho</b>"],
        ["4", "Varias empresas (tenants, límites, claves propias) y derecho de supresión RGPD", "<b>Hecho</b> (esta guía)"],
    ], [1.6, 11.4, 4.0])

    g.build(out, "Kipora · Fase 4 · Varias empresas y RGPD", "Multi-tenant y derecho de supresión sobre un ledger de solo añadir")
