plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.plugin.compose")
}

// Release signing is supplied entirely from outside the repository (CI secrets
// or local environment / gradle properties). No keystore or password is ever
// committed. When nothing is configured, release builds stay unsigned and
// configuration succeeds; a partial configuration is a hard error so a
// release can never silently fall back to an unsigned/debug identity.
val releaseStorePath: String? =
    providers.gradleProperty("RELEASE_STORE_FILE").orNull ?: System.getenv("ANDROID_KEYSTORE_PATH")
val releaseStorePassword: String? =
    providers.gradleProperty("RELEASE_STORE_PASSWORD").orNull ?: System.getenv("ANDROID_KEYSTORE_PASSWORD")
val releaseKeyAlias: String? =
    providers.gradleProperty("RELEASE_KEY_ALIAS").orNull ?: System.getenv("ANDROID_KEY_ALIAS")
val releaseKeyPassword: String? =
    providers.gradleProperty("RELEASE_KEY_PASSWORD").orNull ?: System.getenv("ANDROID_KEY_PASSWORD")
val releaseSigningValues = mapOf(
    "ANDROID_KEYSTORE_PATH" to releaseStorePath,
    "ANDROID_KEYSTORE_PASSWORD" to releaseStorePassword,
    "ANDROID_KEY_ALIAS" to releaseKeyAlias,
    "ANDROID_KEY_PASSWORD" to releaseKeyPassword,
)
val hasReleaseSigning = releaseSigningValues.values.all { !it.isNullOrBlank() }
if (!hasReleaseSigning && releaseSigningValues.values.any { !it.isNullOrBlank() }) {
    val missing = releaseSigningValues.filterValues { it.isNullOrBlank() }.keys
    throw GradleException(
        "Partial release signing configuration; missing: ${missing.joinToString()}. " +
            "Set all signing values or none (unsigned local release build).",
    )
}
if (hasReleaseSigning && !file(releaseStorePath!!).isFile) {
    throw GradleException("Release keystore not found at ANDROID_KEYSTORE_PATH.")
}

android {
    namespace = "com.proxyplatform.app"
    compileSdk = 35

    defaultConfig {
        applicationId = "com.proxyplatform.app"
        minSdk = 26
        targetSdk = 35
        versionCode = 16
        versionName = "2.2.9"
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
        vectorDrawables { useSupportLibrary = true }
        buildConfigField(
            "String",
            "API_BASE_URL",
            "\"${providers.gradleProperty("API_BASE_URL").orElse("https://uyguhj.onrender.com/api/v1").get()}\"",
        )
    }

    signingConfigs {
        if (hasReleaseSigning) {
            create("release") {
                storeFile = file(releaseStorePath!!)
                storePassword = releaseStorePassword
                keyAlias = releaseKeyAlias
                keyPassword = releaseKeyPassword
                enableV1Signing = true
                enableV2Signing = true
                enableV3Signing = true
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            isDebuggable = false
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
            if (hasReleaseSigning) {
                signingConfig = signingConfigs.getByName("release")
            }
        }
        debug { applicationIdSuffix = ".debug" }
    }

    buildFeatures {
        compose = true
        buildConfig = true
    }
    packaging { resources.excludes += "/META-INF/{AL2.0,LGPL2.1}" }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

kotlin {
    compilerOptions {
        jvmTarget.set(org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17)
    }
}

dependencies {
    implementation(platform("androidx.compose:compose-bom:2024.12.01"))
    implementation("androidx.activity:activity-compose:1.10.0")
    implementation("androidx.compose.ui:ui")
    implementation("androidx.compose.ui:ui-tooling-preview")
    implementation("androidx.compose.material3:material3")
    implementation("androidx.lifecycle:lifecycle-runtime-compose:2.8.7")
    implementation("androidx.lifecycle:lifecycle-viewmodel-compose:2.8.7")
    implementation("androidx.navigation:navigation-compose:2.8.5")
    implementation("androidx.core:core-ktx:1.15.0")
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
    implementation("com.google.android.gms:play-services-location:21.3.0")
    implementation(files("libs/libbox.aar"))

    // Embedded Wireless ADB client: pairing, mDNS discovery, connect, and shell.
    implementation("com.github.MuntashirAkon:libadb-android:3.1.1")
    // libadb uses the app-scoped Conscrypt provider on current Android releases.
    implementation("org.conscrypt:conscrypt-android:2.5.3")
    implementation("org.bouncycastle:bcprov-jdk15to18:1.81")
    implementation("org.bouncycastle:bcpkix-jdk15to18:1.81")
    implementation("org.lsposed.hiddenapibypass:hiddenapibypass:4.3")

    debugImplementation("androidx.compose.ui:ui-tooling")
    testImplementation("junit:junit:4.13.2")
}
