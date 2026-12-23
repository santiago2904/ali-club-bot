# Ali-Club · Lo que necesitamos del sistema para integrar el bot de WhatsApp

Ya revisamos la guía técnica de integración y tenemos lista nuestra parte de lo que describe: abrir sesión, leer el menú de la sede, enviar el pedido a `pedidosWeb` y consultar su estado. Para conectarlo y cubrir lo que pide el negocio nos falta lo siguiente.

## A. Para poder empezar a probar

1. **Un ambiente o una sede de pruebas.** Hoy cualquier pedido de prueba le aparecería al cajero real. Necesitamos una sede de pruebas (por ejemplo `pruebas`) o un proyecto aparte, con el mismo menú, donde podamos enviar, aceptar y rechazar pedidos sin tocar la operación.
2. **Confirmar la sede.** ¿Todos los pedidos de este número de WhatsApp van a `20_de_Julio`, o hay que elegir sede según la dirección?

## B. Para que el pedido quede completo (la guía no lo dice)

3. **Valor del domicilio.** La guía dice que el precio final lo calcula el sistema, pero no hay campo para el domicilio. ¿En qué campo lo enviamos, o es un producto del menú? El bot ya calcula ese valor por sector o por distancia.
4. **Salsas y adiciones.** ¿Están cargadas como grupos de opciones en `opcionesProducto`? Necesitamos los nombres exactos, porque el pedido debe llevarlos tal cual.
5. **Ubicación del cliente.** ¿Hay un campo para el enlace del mapa o las coordenadas, o va dentro de `indicaciones`?
6. **Comprobante de pago.** Hoy el bot recibe la foto del comprobante. ¿Se puede adjuntar o enlazar en el pedido, o solo va el resumen en `nota`?

## C. Turnos y estados

7. **Numeración de turnos.** ¿El `turno` que devuelve el pedido al ser aceptado es el mismo número que se ve en las pantallas de cocina y que se le canta al cliente? El negocio necesita una sola numeración para cliente, cocina y domiciliario.
8. **Fecha de entrega del sistema de turnos**, y si cambia algo de lo que describe la guía.
9. **Estados después de `aceptado`.** ¿Existen "en preparación", "listo", "en camino" y "entregado"? Si existen, ¿en qué campo y con qué valores? El bot le avisa al cliente en cada uno.
10. **Tiempos de preparación.** El sistema marca en rojo lo que lleva más de 20 minutos. ¿Podemos leer ese tiempo o esa marca por pedido o por producto, para que el bot avise de la demora?
11. **Productos agotados.** ¿El agotado se refleja siempre como `activo: false` en `sedes/<SEDE>/products`? ¿Qué tan rápido después de que el cajero lo marca?
12. **Avisos sin consultar cada 30 segundos.** ¿Hay forma de que el sistema nos avise cuando cambia un pedido (un webhook o una función), en lugar de consultar cada 30 segundos por cada pedido?

## D. Lo que el negocio quiere y la guía hoy no permite

13. **Aceptación directa.** El negocio quiere que el pedido quede montado de una vez cuando el admin lo aprueba por WhatsApp, sin aceptarlo otra vez en el sistema. La guía dice que solo el cajero confirma. ¿Se puede habilitar una forma autorizada de aceptar desde el bot, o que ciertos pedidos entren ya aceptados?
14. **Inventario y compras.** El negocio quiere registrar las compras para subir el inventario y que las ventas lo descuenten. La guía solo permite escribir en `pedidosWeb`. Necesitamos saber:
    - ¿El sistema ya tiene inventario? ¿Las ventas lo descuentan solas?
    - ¿Cómo se registra una compra (rutas y campos)?
    - ¿Con qué credencial y qué permisos podría hacerlo el bot? Entendemos que no deben ser cuentas de empleados ni llaves de administrador.
    - ¿Podemos leer las existencias, para que el bot deje de ofrecer lo que se acabó?

## E. Límites y operación

15. **Límites de uso.** ¿Hay tope de lecturas o escrituras por día? En una noche normal son unos 40 a 60 pedidos y cerca de 60 conversaciones, cada una con su sesión.
16. **Sesiones anónimas.** La guía pide una sesión por conversación. ¿Hay límite de sesiones creadas por día o se limpian solas?
17. **Contacto para fallas.** ¿A quién le escribimos si el sistema rechaza pedidos (403) o deja de responder en pleno servicio?

## Lo que ya tenemos

- Leímos el menú real en modo solo lectura, sin escribir nada.
- No usamos cuentas de empleados ni llaves de administrador, y no escribimos fuera de `pedidosWeb`.
- Las pruebas de envío las haremos solo en el ambiente de pruebas, o con el cajero avisado para que las rechace, como pide la guía.
