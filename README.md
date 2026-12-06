# Cobranza de Recinto Parque Funeral

Aplicación en español para administrar contratos y abonos de un parque funeral. El cobrador consulta las cuentas que tiene asignadas, registra un abono y obtiene un recibo con folio. El personal de oficina puede recibir pagos en sucursal, consultar saldos y revisar vencimientos. Una referencia por operación permite reintentar un cobro sin registrarlo dos veces.

## Contenido

- **frontend/** contiene la interfaz en React y Vite.
- **backend/** contiene la API de Express, el esquema para MySQL 8 y la generación de recibos y expedientes en PDF.
- **backend/test/** y **frontend/test/** contienen pruebas con datos ficticios. Cubren permisos, abonos, folios, firmas y recuperación del expediente.
- **backend/assets/templates/** contiene formularios de demostración sin validez. No se distribuyen los contratos, avisos, firmas ni expedientes de la operación.

## Desarrollo local

Usa Node.js 22 o posterior y una instancia de MySQL 8 exclusiva para pruebas. La aplicación espera una base llamada `recinto_cobranza`. Utiliza una instancia nueva para no modificar otra base con ese nombre.

1. Ejecuta `npm ci` en cada carpeta, `backend` y `frontend`.
2. Inicializa la instancia de prueba con `mysql -u root -p < backend/schema_recinto.sql` desde la raíz. El esquema inicial ya incluye los cambios de las migraciones. El catálogo contiene precios ilustrativos y la base se crea sin clientes, usuarios ni pagos.
3. Crea un usuario local de MySQL con permisos sobre la base de prueba. Copia `backend/.env.example` a `backend/.env` y completa su usuario y contraseña. Genera un valor aleatorio para `JWT_SECRET`, por ejemplo con `openssl rand -hex 32`.
4. Para habilitar el inicio de sesión en una base vacía, corre desde `backend/` el inicializador `NODE_ENV=production node --env-file=.env scripts/bootstrap-cloud-users.mjs --confirm-empty-database --credentials-file /ruta/privada/accesos-demo.txt`. Sustituye la ruta por un directorio privado existente fuera del repositorio. Las contraseñas se generan al ejecutar el comando. El sistema no incluye accesos predefinidos.
5. Ejecuta `npm run dev` en cada carpeta, en terminales separadas. Abre [la interfaz local](http://localhost:5174). La API escucha en el puerto 8081.

## Pruebas

Desde la carpeta correspondiente, ejecuta `node --test test/*.test.*`. Para compilar la interfaz, ejecuta `npm run build` desde `frontend/`. Para regenerar las plantillas ficticias, ejecuta `node backend/scripts/demo-templates.mjs` desde la raíz.

La versión pública está preparada para datos ficticios. Los mapas pueden consultar proveedores externos. El envío de recibos por WhatsApp está deshabilitado. No se incluyen bases de producción, credenciales, bitácoras ni guías de acceso a servidores.
