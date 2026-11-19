# ADR 002 — Acceso local y sistema visual

Fecha: 2026-11-18. Estado: implementado.

Se conservó la identidad 0.1 y se agregó una capa de tokens/componentes propios, sin introducir otro framework UI. La migración 002 conserva la 001 y agrega usuarios/roles/permisos, throttle persistente y configuración ampliada. La 003 agrega autorización de actualizaciones.

Contraseñas con scrypt asíncrono: N=131072, r=8, p=1, sal aleatoria de 16 bytes, clave de 64 bytes, comparación timingSafeEqual. Parámetros acordes con [OWASP](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html); no se agrega un módulo nativo de Argon2 que complique el runtime ya probado. Hashes y sesiones nunca se entregan al renderer ni van al outbox.

Sesiones vinculadas al WebContents en memoria: máximo 8 h y 30 min sin actividad. Cerrar, reiniciar, bloquear Windows, suspender o cambiar credenciales/permisos revoca acceso. La UI consulta estado, pero la decisión de autorización vive en `LocalApi`/`AuthService`. Los hashes asíncronos revalidan actor y versión después de esperar para evitar que un logout permita terminar una escritura no autorizada.

Alta del propietario única y transaccional; nombres de usuario normalizados; cambio obligatorio de claves temporales; propietario activo protegido por servicio y triggers DB. Gerente solo administra roles operativos. No hay cuenta o contraseña predeterminada, correo de recuperación ni puerta trasera. Perder la única credencial propietaria requiere un procedimiento de soporte autorizado aún pendiente.

Los módulos de cobros, mesas y cocina siguen pendientes. Tener un rol llamado cajero no habilita cobros inexistentes. El formato de fecha sí afecta diagnóstico y auditoría; horarios, impuesto y pie de ticket se guardan, mientras sus usos de venta/impresión se integrarán en la siguiente fase.
