plugins {
    id("com.android.library")
    id("org.jetbrains.kotlin.plugin.compose")
    id("maven-publish")
}

android {
    namespace = "io.sheeptrack.compose"
    compileSdk = 37
    defaultConfig { minSdk = 24 }
    publishing { singleVariant("release") { withSourcesJar() } }
}

dependencies {
    api(project(":sheeptrack"))
    implementation(platform("androidx.compose:compose-bom:2026.09.00"))
    implementation("androidx.compose.ui:ui")
}

// Published through JitPack (see ../../jitpack.yml): com.github.SheepHost.sheeptrack:sheeptrack-compose:<tag>
afterEvaluate {
    publishing.publications.create<MavenPublication>("release") {
        from(components["release"])
        groupId = System.getenv("GROUP") ?: "com.github.SheepHost.sheeptrack"
        artifactId = "sheeptrack-compose"
        version = System.getenv("VERSION") ?: property("sheeptrackVersion") as String
        pom {
            name.set("SheepTrack Android SDK, Compose")
            description.set("Compose helpers (Modifier.sheepMask()) for the SheepTrack Android SDK.")
            url.set("https://github.com/SheepHost/sheeptrack")
            licenses { license { name.set("MIT") } }
        }
    }
}
