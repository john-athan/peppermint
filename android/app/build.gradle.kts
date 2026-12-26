import java.util.Properties

plugins {
    id("com.android.application")
}

// The release key stays outside the repo (~/.config/peppermint-android). Its fingerprint is in the server's
// /.well-known/assetlinks.json: lose it and the app can no longer update itself, nor open full screen.
val releaseKeys = File(System.getProperty("user.home"), ".config/peppermint-android/keystore.properties")
    .takeIf { it.exists() }?.let { f -> Properties().apply { f.inputStream().use { load(it) } } }

android {
    namespace  = "dev.kaleve.peppermint"
    compileSdk    = 36

    defaultConfig {
        applicationId = "dev.kaleve.peppermint"
        // One supported release, the current one: no version guards anywhere in the source.
        minSdk        = 36
        targetSdk     = 36
        versionCode   = 1
        versionName   = "0.1"
    }

    signingConfigs {
        if (releaseKeys != null) create("release") {
            storeFile     = File(releaseKeys.getProperty("storeFile"))
            storePassword = releaseKeys.getProperty("storePassword")
            keyAlias      = releaseKeys.getProperty("keyAlias")
            keyPassword   = releaseKeys.getProperty("keyPassword")
        }
    }

    buildTypes {
        release {
            signingConfig = signingConfigs.findByName("release")
            isMinifyEnabled   = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
        }
    }

    dependenciesInfo {
        includeInApk    = false
        includeInBundle = false
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_21
        targetCompatibility = JavaVersion.VERSION_21
    }
    sourceSets["main"].java.srcDir("src/main/kotlin")
    sourceSets["test"].java.srcDir("src/test/kotlin")
}

dependencies {
    // No libraries in the app beyond the Kotlin standard library: the screen, the player, the sync and the Trusted
    // Web Activity are the platform's views, MediaPlayer, MediaSession, JobScheduler and Binder.
    // Everything under core/ is plain Kotlin: SSE lines, script parts, download plan, heard threshold.
    testImplementation("junit:junit:4.13.2")
}

kotlin {
    jvmToolchain(21)
}
