import { test } from "node:test";
import assert from "node:assert/strict";

test("la configuración de ejemplo trae el nombre esperado", () => {
  const configuracionEjemplo = Object.freeze({
    nombre: "ejemplo",
    activo: true,
    reintentos: 0,
  });
  assert.equal(configuracionEjemplo.nombre, "ejemplo");
});
