# Notas por ecosistema

Lo que un junior suele no saber, por ecosistema. Úsalas como checklist de qué explicar, pero solo cuando este repo lo hace de verdad. Comprueba cada afirmación en el código, y en la herramienta de documentación si hay una. Estas notas no son hechos sobre este repo.

## Cualquier stack
- **Entrada y wiring:** qué arranca el programa (un script del manifiesto, `main`) y dónde se crean y conectan los objetos (la raíz de composición).
- **Configuración:** de dónde salen los ajustes (ficheros env, de config) y qué pasa cuando falta uno. Nunca copies los valores.
- **Errores:** dónde se lanzan, dónde se capturan y qué ve al final la persona (mensaje, código de estado, código de salida).
- **Datos:** dónde vive el esquema, cómo cambia (migraciones), cómo entra el dato inicial (seed) y qué código habla con la base de datos.
- **Código generado:** ficheros que produce una herramienta (clientes de ORM, tipos de API). Apunta a la fuente de la que se generan y di qué comando los regenera.

## Node / TypeScript (Express, Fastify, Nest, Next.js, …)
- **Resolución de módulos:** los alias de ruta como `@/x` salen de `paths` en `tsconfig`/`jsconfig`. Una extensión `.js` en un import de TS es normal con NodeNext. Los barrel files (`index.ts` que solo re-exporta) esconden dónde viven de verdad las cosas.
- **Ejecutar TS:** `tsx`/`ts-node` corren TS directamente en desarrollo; `tsc` compila a `dist/` para producción. Cuál se usa lo dicen los `scripts` de `package.json`.
- **Pipeline HTTP:** el middleware corre en el orden en que se registra. El middleware de errores tiene 4 parámetros y va último. Los routers se montan bajo prefijo (`app.use("/api/x", router)`). `router.param` corre antes que los handlers que casan.
- **Errores async:** que una promesa rechazada llegue al middleware de errores depende del framework y su versión. Compruébalo, no lo des por hecho.
- **Tipos contra runtime:** los tipos de TypeScript desaparecen en runtime, así que los bodies de las peticiones no se validan salvo que código (o una librería como zod) lo haga. El declaration merging (`declare global` / `*.d.ts`) añade campos a tipos de librerías.
- **Next.js:** la ruta de carpeta bajo `app/` es la URL, y `page`, `layout` y `route` son nombres de fichero especiales. Los componentes son server components salvo que el fichero empiece por `"use client"`. `"use server"` marca server actions: cada función exportada de tal fichero es un endpoint público al que puede llamar el navegador, así que cada una debe comprobar por sí misma a la persona (una página que esconde el botón no es una comprobación). `middleware.ts` corre antes de las peticiones que casan; Next.js 16 lo renombró a `proxy.ts`.
- **Monorepos:** un fichero de workspace (`pnpm-workspace.yaml`, `workspaces` en `package.json`) lista los paquetes. Cada paquete tiene sus dependencias y sus scripts.

## Python
- **Empaquetado:** `pyproject.toml` declara dependencias y scripts de consola (`name = "pkg.module:function"`). Un layout `src/` significa que el paquete vive bajo `src/`.
- **Interfaces:** `typing.Protocol` define una interfaz por forma, no por herencia. Los modelos Pydantic validan datos en runtime.
- **Async:** `async def` necesita un event loop. Mezclar código síncrono y asíncrono (threads, `run_in_executor`) merece explicación.

## Bases de datos y ORMs (Prisma, Drizzle, SQLAlchemy, Django ORM, Supabase, …)
- **Esquema contra migraciones contra seed:** para qué sirve cada uno y qué comando lo aplica.
- **Búsquedas:** qué devuelve un «find one» cuando nada casa (null o error), y dónde el código lo convierte en un 404.
- **Unicidad:** restricciones en el esquema contra comprobaciones en código. Las comprobaciones solo en código pueden tener carreras.
- **Supabase:** las políticas de row-level security (RLS) deciden quién lee o escribe cada fila. El código cliente con la clave anon depende de ellas. `survey --query schema` lista, por tabla, si el RLS está activo y qué políticas existen; una tabla con RLS activo y sin política para una operación la rechaza. Con `@supabase/ssr`, un middleware refresca la sesión (los docs lo llaman obligatorio).

## Go, Rust, Java y otros
- **Entrada:** paquetes y funciones `main`, `cmd/<nombre>/main.go`, `src/main.rs`, la clase con `main`.
- **Interfaces y errores:** las interfaces de Go se satisfacen implícitamente y los errores son valores que se devuelven. Rust usa `Result` y `?`. Java usa excepciones comprobadas.
