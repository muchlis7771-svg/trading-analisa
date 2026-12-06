plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

// Alamat web app JTRADING yang dibuka di dalam aplikasi (bisa diganti lewat env saat build).
val serverUrl = (System.getenv("JTRADING_SERVER_URL") ?: "https://trading-analisa.muchlis7771.workers.dev")
    .trim().trimEnd('/')
// Nomor build dari GitHub Actions -> versionCode naik tiap rilis, dipakai untuk cek pembaruan.
val runNumber = (System.getenv("GITHUB_RUN_NUMBER") ?: "1").toInt()

android {
    namespace = "com.jdata.jtrading"
    compileSdk = 34

    defaultConfig {
        applicationId = "com.jdata.jtrading"
        minSdk = 26
        targetSdk = 34
        versionCode = runNumber
        versionName = "1.0.$runNumber"
        buildConfigField("String", "SERVER_URL", "\"$serverUrl\"")
        resValue("string", "app_name", "JTRADING")
    }

    buildFeatures { buildConfig = true }

    // Kunci tanda tangan TETAP (dari GitHub Secret JTRADING_KEYSTORE_B64, tidak disimpan di repo).
    // Wajib sama di setiap build supaya APK baru bisa dipasang di atas yang lama (pembaruan).
    val ksPath = System.getenv("JTRADING_KEYSTORE") ?: ""
    val ksPass = System.getenv("JTRADING_KEYSTORE_PASSWORD") ?: ""
    val hasReleaseKey = ksPath.isNotBlank() && file(ksPath).exists() && ksPass.isNotBlank()

    signingConfigs {
        if (hasReleaseKey) {
            create("release") {
                storeFile = file(ksPath)
                storePassword = ksPass
                keyAlias = System.getenv("JTRADING_KEY_ALIAS")?.takeIf { it.isNotBlank() } ?: "jtrading"
                keyPassword = ksPass
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            signingConfig = if (hasReleaseKey) signingConfigs.getByName("release")
                            else signingConfigs.getByName("debug")
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions { jvmTarget = "17" }
    lint {
        abortOnError = false
        checkReleaseBuilds = false
    }
}

dependencies {
    implementation("androidx.core:core-ktx:1.13.1")
    implementation("androidx.appcompat:appcompat:1.7.0")
}
