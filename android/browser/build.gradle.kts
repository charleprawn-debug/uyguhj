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
    namespace = "com.proxyplatform.browser"
    compileSdk = 37

    defaultConfig {
        applicationId = "com.proxyplatform.browser"
        minSdk = 26
        targetSdk = 35
        versionCode = 13
        versionName = "0.4.7"
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
        buildConfigField(
            "String",
            "API_BASE_URL",
            "\"${providers.gradleProperty("API_BASE_URL").orElse("https://uyguhj.onrender.com/api/v1").get()}\"",
        )
        val expectedSigningCertSha256 =
            providers.gradleProperty("ANDROID_SIGNING_CERT_SHA256").orNull
                ?: System.getenv("ANDROID_SIGNING_CERT_SHA256")
                ?: ""
        buildConfigField(
            "String",
            "EXPECTED_SIGNING_CERT_SHA256",
            "\"${expectedSigningCertSha256.trim()}\"",
        )
    }

    splits {
        abi {
            isEnable = true
            reset()
            include("arm64-v8a", "armeabi-v7a")
            if (providers.gradleProperty("browserTestAbi").orNull == "x86_64") {
                reset()
                include("x86_64")
            }
            isUniversalApk = false
        }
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
            isJniDebuggable = false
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
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    packaging {
        resources.excludes += setOf(
            "/META-INF/{AL2.0,LGPL2.1}",
            "/META-INF/*.kotlin_module",
            "/META-INF/com.android.tools/**",
            "DebugProbesKt.bin",
        )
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
    implementation("androidx.compose.material:material-icons-core")
    implementation("androidx.core:core-ktx:1.15.0")
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
    implementation("org.mozilla.geckoview:geckoview:157.0.20260924084938")
    debugImplementation("androidx.compose.ui:ui-tooling")
    testImplementation("junit:junit:4.13.2")
    testImplementation("org.json:json:20250517")
    androidTestImplementation(platform("androidx.compose:compose-bom:2024.12.01"))
    androidTestImplementation("androidx.compose.ui:ui-test-junit4")
    androidTestImplementation("androidx.test.ext:junit:1.2.1")
    androidTestImplementation("androidx.test:runner:1.6.2")
    androidTestImplementation("androidx.test.uiautomator:uiautomator:2.3.0")
    debugImplementation("androidx.compose.ui:ui-test-manifest")
}
