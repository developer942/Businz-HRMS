# Keep Flutter embedding & generated plugin registration intact under R8 / AGP 9+
-keep class io.flutter.plugins.** { *; }
-keep class io.flutter.embedding.engine.FlutterEngine { *; }
-keep class io.flutter.embedding.engine.plugins.** { *; }
-keep class * implements io.flutter.embedding.engine.plugins.FlutterPlugin { *; }

# Keep flutter_secure_storage + AndroidX EncryptedSharedPreferences / Tink crypto intact
-keep class com.it_nomads.fluttersecurestorage.** { *; }
-keep class androidx.security.crypto.** { *; }
-keep class com.google.crypto.tink.** { *; }
-dontwarn com.google.crypto.tink.**

# Keep geolocator Android foreground location service & options intact
-keep class com.baseflow.geolocator.** { *; }

# Keep image_picker, camera, printing, and jni plugin classes & Pigeon channels intact
-keep class io.flutter.plugins.imagepicker.** { *; }
-keep class io.flutter.plugins.camerax.** { *; }
-keep class net.nfet.flutter.printing.** { *; }
-keep class com.github.dart_lang.jni.** { *; }
-keep class com.github.dart_lang.jni_flutter.** { *; }
