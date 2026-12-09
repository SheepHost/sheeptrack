plugins {
    id("com.android.library")
    id("maven-publish")
}

android {
    namespace = "io.sheeptrack"
    compileSdk = 35
    defaultConfig {
        minSdk = 24
        consumerProguardFiles("consumer-rules.pro")
    }
    testOptions.unitTests.isReturnDefaultValues = true
    // JaCoCo report of the JVM unit tests (createDebugUnitTestCoverageReport), read by SonarQube in CI.
    buildTypes { debug { enableUnitTestCoverage = true } }
    publishing { singleVariant("release") { withSourcesJar() } }
}

dependencies {
    testImplementation("junit:junit:4.13.2")
    testImplementation("org.json:json:20250517") // android.jar's org.json is a stub on the JVM
}

// Published through JitPack (see ../../jitpack.yml): com.github.SheepHost.sheeptrack:sheeptrack:<tag>
afterEvaluate {
    publishing.publications.create<MavenPublication>("release") {
        from(components["release"])
        groupId = System.getenv("GROUP") ?: "com.github.SheepHost.sheeptrack"
        artifactId = "sheeptrack"
        version = System.getenv("VERSION") ?: property("sheeptrackVersion") as String
        pom {
            name.set("SheepTrack Android SDK")
            description.set("Product analytics, session replay and feature flags for Android apps.")
            url.set("https://github.com/SheepHost/sheeptrack")
            licenses { license { name.set("MIT") } }
        }
    }
}
