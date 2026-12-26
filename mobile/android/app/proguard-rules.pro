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

# Keep AndroidX WorkManager, Room WorkDatabase_Impl (reflection <init>() + DAOs),
# SQLite, Startup Initializers, and Call Tracking native worker/receiver intact
# under AGP 9 R8 Full Mode (prevents startup crash in WorkManagerInitializer).
-keep class androidx.work.** { *; }
-keep class * extends androidx.work.Worker { *; }
-keep class * extends androidx.work.ListenableWorker { *; }
-keep class * extends androidx.room.RoomDatabase { *; }
-keep class androidx.room.** { *; }
-keep class androidx.sqlite.** { *; }
-keep class androidx.startup.** { *; }
-keep class com.businz.hrms.CallTrackingSyncWorker { *; }
-keep class com.businz.hrms.CallTrackingBootReceiver { *; }
-keep class com.businz.hrms.CallTrackingPhoneStateReceiver { *; }
-keep class com.businz.hrms.CallTrackingPostCallPolicy { *; }
-keep class com.businz.hrms.CallRecordingSyncWorker { *; }
-keep class com.businz.hrms.CallRecordingEngine { *; }
-keep class com.businz.hrms.CallRecordingNativeStore { *; }
-keep class com.businz.hrms.CallRecordingMatcher { *; }
-keep class com.businz.hrms.CallRecordingParserRegistry { *; }
-keep class com.businz.hrms.BrandRecordingFilenameParser { *; }
-keep class com.businz.hrms.SamsungRecordingFilenameParser { *; }
-keep class com.businz.hrms.GenericRecordingFilenameParser { *; }
-keep class com.businz.hrms.BusinzTestApplication { *; }
-keep class com.businz.hrms.CrashReportActivity { *; }
-keep class com.businz.hrms.TestCrashReporter { *; }
