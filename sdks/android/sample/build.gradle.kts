plugins { id("com.android.application") }

android {
    namespace = "io.sheeptrack.sample"
    compileSdk = 35
    defaultConfig {
        applicationId = "io.sheeptrack.sample"
        minSdk = 24
        targetSdk = 35
        versionCode = 1
        versionName = "1.0"
    }
    buildTypes {
        release {
            isMinifyEnabled = true // exercises R8 so the mapping.txt workflow in the README can be tried
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"))
        }
    }
}

dependencies { implementation(project(":sheeptrack")) }
