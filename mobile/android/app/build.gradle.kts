import java.io.FileInputStream
import java.util.Properties

plugins {
    id("com.android.application")
    // The Flutter Gradle Plugin must be applied after the Android and Kotlin Gradle plugins.
    id("dev.flutter.flutter-gradle-plugin")
}

val keystoreProperties = Properties()
val keystorePropertiesFile = rootProject.file("key.properties")
if (keystorePropertiesFile.exists()) {
    keystoreProperties.load(FileInputStream(keystorePropertiesFile))
}

// Cleartext HTTP is strictly disabled in normal/release APKs. Only an explicit
// local staging test APK passes `-PenableLocalTestHttp=true` to reach the
// developer's local WiFi staging server.
val enableLocalTestHttp =
    project.findProperty("enableLocalTestHttp")?.toString()?.equals("true", ignoreCase = true) == true

// Separate-process full-screen crash reporter is strictly for local TEST APKs only
// (`-PenableTestCrashScreen=true`). Must NEVER be enabled in final staff release APKs.
val enableTestCrashScreen =
    project.findProperty("enableTestCrashScreen")?.toString()?.equals("true", ignoreCase = true) == true

android {
    namespace = "com.businz.hrms"
    compileSdk = flutter.compileSdkVersion
    ndkVersion = flutter.ndkVersion

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    buildFeatures {
        buildConfig = true
    }

    defaultConfig {
        // TODO: Specify your own unique Application ID (https://developer.android.com/studio/build/application-id.html).
        applicationId = "com.businz.hrms"
        // You can update the following values to match your application needs.
        // For more information, see: https://flutter.dev/to/review-gradle-config.
        minSdk = flutter.minSdkVersion
        targetSdk = flutter.targetSdkVersion
        // Uses the version code from pubspec.yaml. When using split APKs, 1000 * ABI_VERSION
        // is added automatically by Flutter. (https://developer.android.com/studio/build/configure-apk-splits#configure-APK-versions)
        // You can force using the value of versionCode by specifying the `-P force-version-code-ignoring-abi=true`
        // flag during build.
        versionCode = flutter.versionCode
        versionName = flutter.versionName
        buildConfigField("boolean", "ENABLE_TEST_CRASH_SCREEN", enableTestCrashScreen.toString())
        manifestPlaceholders["networkSecurityConfigRes"] = if (enableLocalTestHttp) {
            "@xml/network_security_config_local_test"
        } else {
            "@xml/network_security_config"
        }
        manifestPlaceholders["testApplicationName"] = if (enableTestCrashScreen) {
            "com.businz.hrms.BusinzTestApplication"
        } else {
            "android.app.Application"
        }
        manifestPlaceholders["enableTestCrashScreen"] = enableTestCrashScreen.toString()
    }

    signingConfigs {
        create("release") {
            if (keystorePropertiesFile.exists()) {
                keyAlias = keystoreProperties["keyAlias"] as String
                keyPassword = keystoreProperties["keyPassword"] as String
                storeFile = file(keystoreProperties["storeFile"] as String)
                storePassword = keystoreProperties["storePassword"] as String
            }
        }
    }

    buildTypes {
        release {
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro"
            )
            signingConfig = if (keystorePropertiesFile.exists()) {
                signingConfigs.getByName("release")
            } else {
                // Local test artifact only. Distribution builds must provide key.properties.
                signingConfigs.getByName("debug")
            }
        }
    }
}

kotlin {
    compilerOptions {
        jvmTarget = org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17
    }
}

flutter {
    source = "../.."
}

dependencies {
    implementation("androidx.work:work-runtime-ktx:2.9.1")
}

// Flutter 3.47.x can retain dev_dependency IntegrationTestPlugin in GeneratedPluginRegistrant.java
// while excluding integration_test from releaseCompileClasspath. Strip only that dev-only block
// before release Java compilation so all production plugins register cleanly in release APKs.
tasks.matching { it.name == "compileReleaseJavaWithJavac" }.configureEach {
    doFirst {
        val registrant = file("src/main/java/io/flutter/plugins/GeneratedPluginRegistrant.java")
        if (registrant.exists()) {
            val original = registrant.readText()
            val cleaned = original.replace(
                Regex("""\s*try\s*\{\s*flutterEngine\.getPlugins\(\)\.add\(new dev\.flutter\.plugins\.integration_test\.IntegrationTestPlugin\(\)\);\s*\}\s*catch\s*\(Exception e\)\s*\{[^}]*\}"""),
                ""
            )
            if (cleaned != original) {
                registrant.writeText(cleaned)
            }
        }
    }
}
