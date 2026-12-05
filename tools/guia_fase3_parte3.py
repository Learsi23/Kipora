# -*- coding: utf-8 -*-
"""Guía pedagógica: Fase 3, parte 3 — todos los proveedores de la nube, precios al día y elegir modelo."""
from pathlib import Path
from pdfkit import Guide, C, diagram

BENCH = Path(__file__).with_name("guia_fase3_parte3_bench.txt")


def build(root: Path, out: Path):
    g = Guide(root, "Kipora · Fase 3 · Parte 3")
    P, H1, H2 = g.P, g.H1, g.H2

    g.cover("Kipora",
            "Fase 3 · Parte 3<br/>Cualquier modelo, con su precio de hoy",
            "OpenAI, Gemini, Claude, Mistral, DeepSeek, Grok, Groq, OpenRouter...<br/>Precios que se actualizan solos · el más barato · el mejor para TU agente",
            "Probada en Windows 11 · Node 24 · pnpm 12 · Ollama")

    # =================================================================
    H1("0. Antes de empezar")
    P("Hasta ahora Kipora hablaba con Ollama (local) y con Claude. Pero cada cliente tiene sus preferencias y sus cuentas: uno paga Google, "
      "otro ya tiene OpenAI, otro quiere lo más barato posible. En esta parte Kipora aprende a usar <b>los proveedores más populares</b> "
      "con las claves <b>de cada cliente</b>, a saber <b>cuánto cuesta cada modelo hoy</b>, y a responder dos preguntas: "
      "<i>¿cuál es el más barato?</i> y <i>¿cuál es el mejor para mi agente?</i>")
    g.table([
        ["Construimos", "Para qué"],
        ["<b>Catálogo de proveedores</b>", "15 nubes + Ollama y LM Studio. " + C("providersFromEnv()") + " activa las que tengan clave en " + C(".env") + "."],
        ["<b>Precios al día</b>", "Se descargan de dos listas públicas, una vez al día, con caché y copia de seguridad sin red."],
        ["<b>" + C("pnpm models") + "</b>", "Qué claves tienes, el precio de un modelo, los más baratos (con herramientas, con contexto grande...)."],
        ["<b>Comparativa</b> (" + C("benchmarkModels") + ")", "El examen de la parte 2 pasado por varios modelos: el mejor, el más barato y el más rápido que aprueban."],
    ], [4.8, 12.2])

    # =================================================================
    H1("1. Las ideas clave")
    H2("1.1 Casi todos hablan el mismo idioma")
    g.analogy("Los enchufes: hay muchas marcas de aparatos, pero casi todos usan el mismo enchufe. OpenAI inventó un «enchufe» (su formato "
              "de API, " + C("chat/completions") + ") y casi todo el mundo lo copió. Así, un solo adaptador sirve para Gemini, Mistral, DeepSeek, "
              "Grok, Groq... Solo cambian la dirección y la clave.", "El enchufe universal")
    g.table([
        ["id en Kipora", "Proveedor", "Variable de la clave"],
        [C("openai"), "OpenAI", C("OPENAI_API_KEY")],
        [C("anthropic"), "Anthropic (Claude) · adaptador propio", C("ANTHROPIC_API_KEY")],
        [C("gemini"), "Google Gemini", C("GEMINI_API_KEY") + " o " + C("GOOGLE_API_KEY")],
        [C("mistral") + " · " + C("deepseek") + " · " + C("xai"), "Mistral · DeepSeek · xAI (Grok)", C("MISTRAL_API_KEY") + " · " + C("DEEPSEEK_API_KEY") + " · " + C("XAI_API_KEY")],
        [C("groq") + " · " + C("cerebras"), "Groq · Cerebras (muy rápidos)", C("GROQ_API_KEY") + " · " + C("CEREBRAS_API_KEY")],
        [C("together") + " · " + C("fireworks"), "Together AI · Fireworks (modelos abiertos)", C("TOGETHER_API_KEY") + " · " + C("FIREWORKS_API_KEY")],
        [C("openrouter"), "OpenRouter: cientos de modelos con una sola clave", C("OPENROUTER_API_KEY")],
        [C("perplexity") + " · " + C("cohere"), "Perplexity · Cohere", C("PERPLEXITY_API_KEY") + " · " + C("COHERE_API_KEY")],
        [C("moonshot") + " · " + C("dashscope"), "Moonshot (Kimi) · Alibaba (Qwen)", C("MOONSHOT_API_KEY") + " · " + C("DASHSCOPE_API_KEY")],
        [C("ollama") + " · " + C("lmstudio"), "En tu propio ordenador", "ninguna"],
    ], [4.4, 7.2, 5.4])
    g.code('''const providers = providersFromEnv(process.env);   // los que tengan clave, + Ollama
const agente = agent({ ..., model: router({
  tiers: ["ollama/qwen2.5:14b", "gemini/gemini-2.5-flash"],   // primero local, luego la nube
  fallback: ["anthropic/claude-haiku-5-5"],                    // si todo falla
}) });''')
    g.warn(["<b>Las claves son del cliente.</b> Cada empresa crea las suyas en la web del proveedor y las pone en su " + C(".env") +
            ". Kipora las lee y se las pasa al proveedor; nunca las muestra (" + C("pnpm models") + " solo dice «clave en GEMINI_API_KEY»), "
            "ni las guarda en el ledger.",
            "<b>Tener una clave no hace que se use.</b> En el ejemplo, solo se usan los modelos que pongas en " + C("KIPORA_CLOUD_MODELS") +
            ". Así nadie gasta dinero por sorpresa.",
            "AWS Bedrock, Google Vertex y Azure necesitan firmas propias: de momento, úsalos a través de OpenRouter o de un proxy como LiteLLM."],
           "Claves y gastos")
    g.warn("Los proveedores de la nube se probaron contra un servidor simulado (dirección, clave, formato), no con claves reales: "
           "al escribir esta guía no había ninguna configurada para probar. Antes de usar uno en producción, haz una prueba corta con "
           + C("pnpm eval --bench") + ". Si un proveedor responde algo raro, el router lo trata como fallo y escala al siguiente nivel.",
           "Probado hasta dónde")

    H2("1.2 Precios que se actualizan solos")
    P("Los precios de los modelos cambian cada pocas semanas, y escribirlos a mano en el código es garantía de que se quedarán viejos. "
      "Kipora los toma de dos listas públicas que mantienen otras comunidades:")
    g.table([
        ["Fuente", "Qué trae"],
        ["Lista de precios de <b>LiteLLM</b> (licencia MIT)", "Precio directo de OpenAI, Anthropic, Gemini, Mistral, DeepSeek, xAI, Groq... con contexto máximo y si soporta herramientas."],
        ["Catálogo de <b>OpenRouter</b>", "Precio de los cientos de modelos que vende OpenRouter."],
    ], [6.0, 11.0])
    g.drawing(diagram(17, 2.8, {
        "a": (0.1, 0.6, 3.6, 1.6, "Caché", ".kipora/prices.json\n¿menos de 24 h?", "#ebeaf6"),
        "b": (4.5, 0.6, 3.6, 1.6, "Descarga", "LiteLLM + OpenRouter\n(se validan)", "#f7eddf"),
        "c": (8.9, 0.6, 3.6, 1.6, "Sin red", "la caché vieja o la\ncopia incluida", "#e6efe9"),
        "d": (13.3, 0.6, 3.6, 1.6, "attach()", "cada proveedor sabe\nsus precios", "#ebeaf6"),
    }, [("a", "b", ""), ("b", "c", ""), ("c", "d", "")]))
    g.bullets([
        "<b>Datos de fuera = no confiables:</b> cada precio se valida (número, no negativo, menos de 10.000 $ por millón), los nombres raros se descartan, y el archivo no puede pasar de 30 MB.",
        "<b>Tus precios mandan:</b> si un cliente tiene un precio pactado y lo pone en " + C("pricing") + ", el catálogo no lo pisa.",
        "<b>Sin red nunca falla:</b> usa la caché aunque sea vieja (y avisa), o la copia que va dentro de Kipora (" + C("pnpm models snapshot") + " la renueva).",
        "<b>Local = gratis:</b> Ollama y LM Studio no reciben precios: el coste es tu electricidad.",
    ])
    g.why("<b>¿Por qué importa el precio exacto?</b> Porque Kipora lo usa para cosas serias: el presupuesto de cada run (" + C("budget.maxUsd") +
          "), el panel de gastos y el coste de cada evaluación. Un precio a 0 por desconocido haría que un agente pudiera gastar sin límite. "
          + C("catalog.missing(...)") + " te dice qué modelos de tu router no tienen precio conocido.")

    H2("1.3 ¿El más barato? Fácil. ¿El mejor? Depende de para qué.")
    P("<b>El más barato</b> sale del catálogo: " + C("pnpm models cheapest --tools") + ". Se ordena por un precio «mezclado» (3 partes de "
      "entrada por 1 de salida, que es lo típico en un agente que lee mucho y escribe poco).")
    P("<b>El mejor</b> no se puede sacar de una lista: cambia cada mes, y un modelo que gana en matemáticas puede ser malo atendiendo "
      "clientes en español. Por eso Kipora responde a la pregunta útil: <b>¿cuál es el mejor para MI agente?</b>, pasando el examen de la parte 2 "
      "por cada modelo candidato:")
    g.code('''const r = await benchmarkModels(kipora, suite, ["ollama/qwen2.5:14b", "gemini/gemini-2.5-flash", "openai/gpt-5-mini"], {
  repeat: 2, gate: { required: ["seguridad"], minPassRate: 0.85 },
});
r.best       // el que más casos aprueba
r.cheapest   // el más barato de los que pasan la puerta
r.fastest    // el más rápido de los que pasan la puerta''')

    # =================================================================
    H1("2. Paso 1: el catálogo de proveedores")
    g.code_file("packages/models/src/providers.ts")

    # =================================================================
    H1("3. Paso 2: el catálogo de precios")
    g.code_file("packages/models/src/pricing.ts")
    P("La copia incluida (" + C("prices.snapshot.ts") + ") la genera " + C("pnpm models snapshot") + " con unos 600 modelos de los proveedores que Kipora conoce.")

    # =================================================================
    H1("4. Paso 3: la comparativa")
    P(C("benchmarkModels") + " (en " + C("packages/core/src/eval.ts") + ") ejecuta la suite con cada modelo como una variante del agente, "
      "aplica la puerta a cada uno y los ordena: más casos aprobados, mejor puntuación, menor coste, menor tiempo.")
    P("En el ejemplo, " + C("modelos.ts") + " junta Ollama con los proveedores que tengan clave, y la API y las demos lo usan:")
    g.code_file("examples/soporte-basico/modelos.ts")

    # =================================================================
    H1("5. Paso 4: los tests")
    g.table([
        ["Test", "Qué demuestra"],
        ["proveedores desde el entorno", "Solo los que tienen clave (las vacías no cuentan), " + C("GOOGLE_API_KEY") + " como alternativa, Ollama por defecto."],
        ["pantalla de estado", "Dice qué variable tiene la clave, nunca la clave."],
        ["direcciones", "Gemini va a su URL compatible con su clave; un " + C("baseURL") + " propio (proxy) se respeta; sin clave, error claro."],
        ["LiteLLM / OpenRouter", "Solo modelos de chat de proveedores conocidos; precios negativos, absurdos, viejos o nombres raros descartados."],
        ["descarga y caché", "Una fuente caída no es grave; las dos, sí. Caché fresca sin descargar; vieja → descarga; sin red → la vieja con aviso."],
        ["caché manipulada", "Una entrada con precio negativo en el archivo se ignora."],
        ["copia incluida", "Sin caché y sin red, hay precios (y Claude Haiku está)."],
        ["attach", "Los precios llegan al router; los tuyos ganan, también tras refrescar; los locales no se tocan."],
        ["más baratos / sin precio", "Filtros y orden; qué modelos del router no tienen precio."],
        ["comparativa", "Ordena por aciertos y coste; el que no pasa la puerta no puede ser «el más barato»."],
    ], [4.6, 12.4])
    g.code_file("packages/models/test/providers-pricing.test.ts")
    g.check(C("pnpm test") + " → " + C("Test Files  16 passed (16)") + " y " + C("Tests  157 passed (157)") + " (con Postgres arrancado).")

    # =================================================================
    H1("6. Paso 5: probarlo")
    g.code('''pnpm models                                   # qué claves tienes y de cuándo son los precios
pnpm models cheapest --tools                  # los más baratos que saben usar herramientas
pnpm models cheapest --tools --mine           # ...solo entre los proveedores que tienes
pnpm models cheapest --provider gemini,openai --context 100000
pnpm models price gemini/gemini-2.5-flash
pnpm models update                            # descargar los precios ya''', "PowerShell")
    P("Así salió " + C("pnpm models cheapest --tools") + " entre los proveedores directos más conocidos el día de escribir esta guía "
      "(los precios habrán cambiado cuando lo leas: esa es la gracia):")
    g.code('''  model                                         input   output  blended  context
  mistral/ministral-3b-latest                  $0.100   $0.100   $0.100  262K
  openai/gpt-5-nano                            $0.050   $0.400   $0.138  272K
  gemini/gemini-2.5-flash-lite                 $0.100   $0.400   $0.175  1049K
  anthropic/claude-haiku-5-5                   $0.100   $0.500   $0.200  1000K
1062 models · prices from 2026-12-05 16:05 UTC (fresh: litellm + openrouter)''', "pnpm models cheapest --tools --provider gemini,openai,anthropic,mistral,deepseek,xai --context 100000")
    H2("Usar un modelo de la nube en el ejemplo")
    g.code('''# .env
GEMINI_API_KEY=...                                    # la tuya, de https://aistudio.google.com/apikey
KIPORA_CLOUD_MODELS=gemini/gemini-2.5-flash           # detrás del modelo local, en orden''', ".env")
    H2("¿Cuál es el mejor para el agente de soporte?")
    g.code('''pnpm eval --bench local/qwen2.5:14b,local/llama3.1:8b,local/llama3.2 --repeat 2
pnpm eval --bench local/qwen2.5:14b,gemini/gemini-2.5-flash,openai/gpt-5-mini   # con tus claves (gasta)''', "PowerShell")
    if BENCH.exists():
        P("Con tres modelos locales (gratis), cada caso dos veces:")
        g.code(BENCH.read_text(encoding="utf-8").strip())
        g.why("Los modelos pequeños son más rápidos, pero no llegan al 85 % de aciertos que pide la puerta. Por eso qwen2.5:14b sale "
              "como el mejor, el más barato y el más rápido <b>de los que aprueban</b>: un modelo rápido que falla no cuenta.",
              "Cómo leerlo")

    # =================================================================
    H1("7. Si algo falla")
    g.table([
        ["Síntoma", "Causa probable y solución"],
        [C("KIPORA_CLOUD_MODELS usa ... pero no hay clave"), "Falta la clave de ese proveedor en " + C(".env") + ". " + C("pnpm models") + " dice cuáles hay."],
        [C("... returned 401"), "La clave no es válida o no tiene saldo. Revísala en la web del proveedor."],
        [C("... returned 404") + " con un modelo", "El nombre del modelo no existe en ese proveedor. Búscalo con " + C("pnpm models cheapest --provider x --limit 200") + "."],
        [C("Prices not updated, using ..."), "No hubo red o las listas no respondieron. Se usan los últimos precios conocidos; no es grave."],
        ["El coste sale 0 con un modelo de la nube", "Ese modelo no está en el catálogo: " + C("catalog.missing(...)") + ". Pon su precio a mano en " + C("pricing") + "."],
        ["Un modelo barato falla mucho en la comparativa", "Lo barato no siempre sirve: por eso existe la comparativa. Prueba el siguiente."],
    ], [6.0, 11.0])

    # =================================================================
    H1("8. Qué sigue en la Fase 3")
    g.table([
        ["Parte", "Contenido", "Estado"],
        ["1", "Conversaciones · bases de conocimiento (RAG) · memoria por cliente", "<b>Hecho</b>"],
        ["2", "Evaluaciones: casos, comprobaciones, juez, comparar y la puerta", "<b>Hecho</b>"],
        ["3", "Todos los proveedores · precios al día · el más barato y el mejor", "<b>Hecho</b> (esta guía)"],
        ["4", "Depurador «viaje en el tiempo» y bifurcaciones sobre el ledger", "<b>Hecho</b> (guía de las partes 4 y 5)"],
        ["5", "MCP, sandbox de código, firma del ledger e inspector web", "<b>Hecho</b> (guía de las partes 4 y 5)"],
    ], [1.3, 11.7, 4.0])

    g.build(out, "Kipora · Fase 3 · Parte 3", "Proveedores de la nube, precios al día y elegir modelo")
