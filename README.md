# Kipora

Framework de agentes de IA con **registro durable y auditable** (Fase 1).

- **Ledger**: cada paso de cada ejecución queda registrado, en orden, encadenado con hashes y sin poder borrarse.
- **Durabilidad**: tras una caída, `resume()` continúa sin repetir llamadas al modelo ni acciones peligrosas.
- **Router de modelos**: local (Ollama) primero, nube (Claude) si falla; timeouts, costos y `privacy: "local-only"`.
- **Seguridad**: validación Zod, políticas por herramienta, presupuestos, detección de bucles y redacción de secretos.

## Empezar

```powershell
pnpm install
pnpm test            # 33 tests
pnpm demo            # demo sin conexión
pnpm demo:ollama     # demo real (necesita: ollama pull qwen2.5:14b)
```

## Documentación

- [docs/Kipora_Fase1_Guia_Construccion.pdf](docs/Kipora_Fase1_Guia_Construccion.pdf): cómo se construyó, paso a paso.
- [docs/Kipora_Guia_de_Uso.pdf](docs/Kipora_Guia_de_Uso.pdf): para qué, cómo y dónde usarlo.
- Regenerar los PDF: `pnpm guides` (necesita Python con `reportlab`).

## Paquetes

| Paquete | Contenido |
|---|---|
| `@kipora/ledger` | Eventos, cadena de hashes, redacción, interfaz `Store`, `MemoryStore` |
| `@kipora/store-sqlite` | `Store` en SQLite (`node:sqlite`), con triggers solo-añadir |
| `@kipora/models` | Adaptadores Anthropic y compatible con OpenAI/Ollama, router, costos, mock |
| `@kipora/core` | `Kipora`, `agent()`, `tool()` |
