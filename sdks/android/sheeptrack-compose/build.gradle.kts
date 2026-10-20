plugins {
    id("com.android.library")
    id("org.jetbrains.kotlin.plugin.compose")
}

android {
    namespace = "io.sheeptrack.compose"
    compileSdk = 37
    defaultConfig { minSdk = 24 }
}

dependencies {
    api(project(":sheeptrack"))
    implementation(platform("androidx.compose:compose-bom:2026.09.00"))
    implementation("androidx.compose.ui:ui")
}
