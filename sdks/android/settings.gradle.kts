pluginManagement {
    repositories { google(); mavenCentral(); gradlePluginPortal() }
}
dependencyResolutionManagement {
    repositories { google(); mavenCentral() }
}
rootProject.name = "sheeptrack-android"
include(":sheeptrack", ":sheeptrack-compose", ":sample")
