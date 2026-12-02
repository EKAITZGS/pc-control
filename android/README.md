# App Android

Abre la web publicada a pantalla completa (Trusted Web Activity) con Chrome, así que tiene lo mismo que la web, incluidos los avisos push. Si cambias la web, la app se actualiza sola; solo hay que recompilar si cambia la dirección o el icono.

- Abrir en Android Studio: carpeta `android`.
- Compilar: `gradlew assembleRelease` → `app/build/outputs/apk/release/app-release.apk`.
- **Clave de firma:** `~/.android/pc-control-release.jks` y su contraseña en `~/.android/pc-control-release.properties`. Haz copia de los dos: sin ellos no se pueden publicar actualizaciones con la misma firma.
- La huella SHA-256 de esa clave está en `apps/web/public/.well-known/assetlinks.json`. Si cambias de clave (por ejemplo, firma de Google Play), añade la nueva huella ahí y vuelve a desplegar; si no coincide, la app muestra una barra de dirección arriba.
- Sin Chrome (u otro navegador compatible) se abre en un WebView, sin avisos push.
