package io.sheeptrack.sample

import android.app.Application
import io.sheeptrack.Options
import io.sheeptrack.SheepTrack

class App : Application() {
    override fun onCreate() {
        super.onCreate()
        // 10.0.2.2 = the host machine from the emulator
        SheepTrack.init(this, "pk_sample", Options(host = "http://10.0.2.2:3000"))
    }
}
