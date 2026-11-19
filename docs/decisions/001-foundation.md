# ADR 001 — Fundamentos locales

Fecha: 2026-11-17. Estado: aceptado para la fase de fundamentos, con revisión antes de producción comercial.

## Decisiones

1. **Electron 45.3.4, React 19, TypeScript, Vite y Tailwind.** Se fija Electron y se conserva lockfile. Frontend sin recursos remotos; usar tipografía del sistema evita depender de Google Fonts.
2. **SQLite integrado en Node/Electron con repositorios y SQL parametrizado.** Se evaluó better-sqlite3 13.2.0. Su instalación intentó compilar para Electron y falló al no encontrar Python. Se eligió `node:sqlite`, disponible en el Node 24.22.3 integrado en este Electron, para eliminar dependencias de ABI externo y de herramientas de compilación. La API `DatabaseSync` sigue marcada experimental en Node 24: se encapsula en `Connection`, se fija runtime y se prueba también el ejecutable empaquetado. Revisar estabilidad/API al actualizar Electron; esta decisión no convierte una API experimental en estable.
3. **SQL versionado propio en vez de ORM en esta fase.** El esquema pequeño permite revisar restricciones y transacciones directamente. Checksums, aplicación atómica y pruebas de actualización sustituyen magia de sincronización de esquema. La opción encaja como alternativa de acceso a datos; revisar Drizzle al ampliar dominios si aporta valor real.
4. **IPC para modo Caja, sin servidor HTTP.** Reduce superficie de ataque. LAN se agregará como transporte separado cuando estén listas autenticación, emparejamiento y TLS.
5. **Componentes UI propios con patrón shadcn.** `class-variance-authority`, `clsx` y `tailwind-merge` para variantes. En esta fase no se requiere Radix para diálogos o menús complejos; no se presenta como instalación completa del catálogo shadcn.
6. **Sin datos iniciales ficticios.** El restaurante empieza vacío. Solo se crea la identidad de instalación.
7. **Pruebas sobre runtime Electron.** El runner unitario usa Electron con `ELECTRON_RUN_AS_NODE` y las E2E lanzan la ventana real. La prueba de paquete usa el ejecutable construido, no Vite.

## Fuentes técnicas

- [Seguridad Electron](https://www.electronjs.org/docs/latest/tutorial/security)
- [Sandbox Electron](https://www.electronjs.org/docs/latest/tutorial/sandbox)
- [SQLite en Node](https://nodejs.org/api/sqlite.html)
- [NSIS electron-builder](https://www.electron.build/docs/nsis/)

## Consecuencias

No requiere herramientas de compilación C++ para el desarrollo actual. A cambio, el adaptador SQLite necesita una revisión explícita de compatibilidad con cada actualización de Electron. El modelo relacional se extiende por fases; no se crean decenas de tablas vacías sin reglas de dominio verificadas.
