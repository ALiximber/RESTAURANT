# Instalación y mantenimiento

## Requisitos iniciales

Objetivo: Windows 10/11 x64, 4 GB RAM mínimo propuesto, 8 GB recomendado y 1 GB libre para instalación más datos. La compatibilidad debe validarse en máquinas limpias antes de vender el producto. La prueba local no acredita todas las ediciones de Windows ni equipos ARM.

El usuario final no necesita Node.js, Python, Docker, una cuenta cloud ni una base de datos externa. Se necesita internet para descargar el instalador; su ejecución y funcionamiento local no dependen de internet.

## Instalador

Ejecutar `MesaCloud-Local-0.2.1-Setup.exe`, elegir ubicación y seguir el asistente. Instalación por usuario, acceso directo y desinstalador NSIS. La base vive en AppData, fuera del directorio de instalación. `deleteAppDataOnUninstall: false` conserva los datos al desinstalar; este comportamiento debe comprobarse con datos de prueba antes de cada liberación comercial.

El primer inicio solicita crear el propietario, sin credenciales predefinidas. Al pasar de 0.1.0, las migraciones conservan configuración e identidad; también se solicita este alta. 0.1.0 carece de actualizador, por lo que la primera actualización requiere instalación manual autorizada. Antes de hacerla, cerrar completamente la aplicación y respaldar su directorio de datos. No se ejecutó esta actualización sobre el perfil real del usuario.

Esta compilación no dispone de certificado de firma de código comercial. SmartScreen puede mostrar advertencias. Para distribución comercial, adquirir certificado adecuado y configurar firma en CI usando almacén de secretos; nunca versionar el PFX ni la contraseña. No prometer que la firma elimina todas las advertencias.

## Ubicaciones

- Datos: `%APPDATA%\MesaCloud Local\data\mesacloud.sqlite`.
- Registro: `%APPDATA%\MesaCloud Local\logs\main.log`.
- Desarrollo: perfil `MesaCloud Local Development` separado.
- Recursos/migraciones: empaquetados en `resources/app.asar`.

No copiar solo el archivo SQLite mientras la aplicación está abierta: WAL puede contener datos confirmados. El actualizador crea un snapshot online validado antes de instalar; los respaldos programados y la restauración general siguen pendientes. Una copia manual requiere cerrar completamente la aplicación y preservar el directorio de datos completo. Ver [actualizaciones y recuperación](UPDATES.md).

## Fallas y recuperación

Si falla la integridad o la migración, se registra el error y se impide abrir; no se crea silenciosamente una base nueva. Conservar archivos y registro para diagnóstico. No borrar la base para resolver un error. WAL y transacciones protegen consistencia ante cierre del proceso, pero no garantizan recuperación de disco dañado ni sustituyen respaldos.

La aplicación solo admite una instancia por perfil. Si ya está abierta, un segundo inicio enfoca su ventana. Una actualización de esquema puede impedir volver a una versión anterior; no instalar binarios antiguos sobre una base migrada. No hay rollback automático.

## Red

El servidor LAN permanece **deshabilitado por defecto** y no abre puertos al instalar el programa. Cuando el propietario decide conectar tablets o pantallas secundarias desde **Administración → Red local**, el servidor escucha exclusivamente sobre HTTPS/WSS en las interfaces privadas autorizadas y permite aplicar bajo confirmación la regla entrante `MesaCloudLocal-LAN-In` restringida a `Profile=Private` y `RemoteAddress=LocalSubnet`. No publiques puertos en el router hacia internet. Consulta la [guía operativa de red local, certificados y diagnóstico](LAN_SETUP.md).
