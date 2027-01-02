plugins {
    id("com.android.application")
}

// Phase 0 of docs/android_app_plan.md: a throwaway probe app. The id below is
// NOT the product's permanent applicationId.
android {
    namespace = "probe.shell"
    compileSdk = 36

    defaultConfig {
        applicationId = "probe.shell.phase0"
        minSdk = 31
        targetSdk = 36
        versionCode = 2
        versionName = "phase0-2"
    }
    buildFeatures { buildConfig = true }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

dependencies {
    implementation("androidx.core:core:1.17.0")
    implementation("androidx.webkit:webkit:1.18.0")
    // The scan runs inside the app: no Play services, nothing sent.
    implementation("com.journeyapps:zxing-android-embedded:4.3.0")
    testImplementation("junit:junit:4.13.2")
}
