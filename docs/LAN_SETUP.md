# Guía operativa de Red Local (LAN) — Fase 5.1

MesaCloud Local permite conectar tablets de sala, pantallas de cocina y terminales auxiliares a la computadora principal del restaurante mediante la red local interna, **sin depender de internet** y manteniendo una única base de datos SQLite en el equipo principal.

> [!IMPORTANT]
> La conexión de dispositivos secundarios requiere que la computadora principal permanezca encendida y con MesaCloud Local abierto. Si el equipo principal se apaga, las tablets mostrarán el aviso de desconexión y no podrán confirmar operaciones hasta que el servidor local vuelva a estar activo.

---

## 1. Requisitos de red y preparación en Windows

1. Conecta el equipo principal y las tablets al mismo router o punto de acceso local del restaurante (preferentemente el equipo principal por cable Ethernet y las tablets en una red Wi-Fi interna dedicada al personal, separada del Wi-Fi de clientes).
2. En el equipo principal con Windows 10/11, abre **Configuración → Red e internet → Propiedades** de tu adaptador Ethernet o Wi-Fi y verifica que el **Tipo de perfil de red** esté configurado como **Red privada**.
3. Asigna en el router una **reserva DHCP (IP fija local)** para la computadora principal (por ejemplo, `192.168.1.50`), de modo que la dirección `https://192.168.1.50:8443` y el certificado del servidor no cambien cuando se reinicie el router.
4. **Nunca configures redirección de puertos (Port Forwarding / DMZ / UPnP)** en el router hacia internet. MesaCloud Local rechaza direcciones públicas y tráfico fuera de la subred local.

---

## 2. Activar LAN y configurar el Firewall de Windows

1. Inicia sesión en MesaCloud Local con una cuenta **Propietario**.
2. Abre **Administración → Red local**. Por defecto, el servidor LAN se encuentra **Deshabilitado**.
3. Activa **Habilitar servidor LAN en este equipo principal**, elige el puerto TCP (predeterminado `8443`) y marca únicamente la interfaz privada del restaurante (RFC 1918: `192.168.x.x`, `10.x.x.x` o `172.16-31.x.x`). Pulsa **Guardar configuración LAN**.
4. En la sección **Firewall de Windows**, pulsa **Autorizar regla en Firewall (red privada)** y confirma el diálogo.
   - Si Windows solicita elevación de permisos de administrador o prefieres ejecutar la regla manualmente desde una consola de PowerShell como Administrador, el alcance exacto utilizado por MesaCloud es:
     ```powershell
     New-NetFirewallRule `
       -Name "MesaCloudLocal-LAN-In" `
       -DisplayName "MesaCloud Local LAN (Red privada)" `
       -Direction Inbound `
       -Action Allow `
       -Protocol TCP `
       -LocalPort 8443 `
       -LocalAddress 192.168.1.50 `
       -RemoteAddress LocalSubnet `
       -Profile Private `
       -Program "$env:LOCALAPPDATA\Programs\mesacloud-local\MesaCloud Local.exe"
     ```
   - Nunca desactives el Firewall de Windows ni habilites el perfil `Public`.

---

## 3. Instalación del certificado raíz TLS en tablets y equipos secundarios

MesaCloud Local utiliza HTTPS y WebSockets cifrados (`WSS`) con una Autoridad Certificadora Raíz propia de la instalación (`mesacloud-local-ca.crt`). **Una conexión solo es autenticada y segura cuando el dispositivo secundario instala este certificado raíz y el responsable comprueba su huella SHA-256.** Nunca desactives la validación TLS.

1. En el equipo principal (**Red local → Certificados TLS**), pulsa **Exportar certificado raíz (.crt)** y anota la **Huella SHA-256 CA raíz** mostrada en pantalla.
2. Transfiere el archivo `mesacloud-local-ca.crt` al dispositivo secundario (por ejemplo, mediante cable USB o almacenamiento local).
3. Instala el certificado según el sistema operativo del dispositivo secundario:
   - **iPadOS / iOS:** Abre el archivo `.crt` → *Perfil descargado*. Entra en **Configuración → General → Administración de dispositivos y VPN**, instala el perfil `MesaCloud Local Root CA`, verifica su huella SHA-256 y luego actívalo en **Configuración → General → Información → Configuración de certificados de confianza**.
   - **Android:** Abre **Configuración → Seguridad y privacidad → Más ajustes de seguridad → Cifrado y credenciales → Instalar un certificado → Certificado de CA**, selecciona `mesacloud-local-ca.crt` y comprueba su huella.
   - **Windows secundario:** Abre `mesacloud-local-ca.crt` → **Instalar certificado → Equipo local → Entidades de certificación raíz de confianza**, verificando que la huella coincida con el equipo principal.

---

## 4. Emparejamiento y operación diaria

1. En el equipo principal (**Red local**), pulsa **Generar código de emparejamiento**. El código tiene vigencia de 10 minutos y un resumen irreversible en SQLite.
2. En el navegador del dispositivo secundario, abre la dirección local mostrada en el equipo principal (ej. `https://192.168.1.50:8443`).
3. En la pantalla **Emparejar este equipo**, escribe un nombre identificable (ej. `Tablet Terraza 1`) y el código temporal, y pulsa **Solicitar emparejamiento**. Aparecerá un **código de verificación de 6 caracteres**.
4. En el equipo principal, revisa **Solicitudes pendientes de autorización**, confirma que el código de 6 caracteres coincida y pulsa **Autorizar equipo**.
5. La tablet pasará automáticamente a **Inicia sesión**. Cada mesero, cocinero o cajero inicia sesión con su propio usuario y contraseña; sus permisos se comprueban en el backend del equipo principal.
6. Para retirar un equipo perdido o dado de baja, pulsa **Revocar acceso** en **Dispositivos conocidos**. Sus sesiones y WebSockets se cerrarán al instante.

---

## 5. Diagnóstico y resolución de problemas

| Síntoma | Causa probable | Solución |
| --- | --- | --- |
| La tablet no carga `https://<IP>:8443` (tiempo agotado) | Red clasificada como `Pública` en Windows, regla de firewall ausente o aislamiento de clientes (AP Isolation) activo en el Wi-Fi | Cambia la red del equipo principal a **Red privada**, autoriza la regla `MesaCloudLocal-LAN-In` y desactiva *Client Isolation* en la red Wi-Fi interna del personal. |
| El navegador muestra advertencia de certificado no confiable | Falta instalar `mesacloud-local-ca.crt` en el dispositivo o cambió la IP del equipo principal | Instala la CA raíz verificando su huella SHA-256. Si el router asignó otra IP al equipo principal, actualiza la interfaz en **Red local** (esto regenera el certificado del servidor con la nueva IP) y configura reserva DHCP en el router. |
| Aviso rojo *Conexión interrumpida con el equipo principal* | Caída temporal de Wi-Fi, suspensión o reinicio del equipo principal | Comprueba que el equipo principal siga encendido y no entre en suspensión automática de Windows. Al restablecerse la red local, el cliente reconecta automáticamente; cualquier reintento conserva su identificador para evitar duplicados. |
| No hay internet en el local | Caída del proveedor ISP externo | **No requiere acción para operar localmente.** Mientras el router interno y el equipo principal permanezcan encendidos, pedidos, mesas, comandas, cocina y cobros en efectivo continúan funcionando con normalidad. |
