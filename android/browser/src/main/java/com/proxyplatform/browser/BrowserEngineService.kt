package com.proxyplatform.browser

import android.app.Activity
import android.app.Service
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.ServiceConnection
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.Message
import android.os.Messenger
import android.os.Process

/**
 * Gecko cannot be shut down and started again in the same process. Keep it out
 * of the portal process and wait for binder death before starting a new profile.
 */
internal object BrowserEngineLauncher {
    private var opening = false

    fun stopEngine(activity: Activity, onStopped: () -> Unit) {
        launch(activity, Intent(), onFailure = { onStopped() }, onLaunch = onStopped)
    }

    fun launch(activity: Activity, intent: Intent, onFailure: (String) -> Unit,
               onLaunch: (() -> Unit)? = null) {
        if (opening) {
            onFailure(tr("انتظر حتى ينتهي فتح الملف الحالي."))
            return
        }
        opening = true
        val main = Handler(Looper.getMainLooper())
        var completed = false
        var bound = false
        var binder: IBinder? = null
        var death: IBinder.DeathRecipient? = null
        lateinit var connection: ServiceConnection
        lateinit var timeout: Runnable
        fun unbind() {
            main.removeCallbacks(timeout)
            death?.let { recipient -> binder?.let { runCatching { it.unlinkToDeath(recipient, 0) } } }
            if (bound) runCatching { activity.unbindService(connection) }
            bound = false
        }
        fun failed() {
            if (completed) return
            completed = true
            opening = false
            unbind()
            onFailure(tr("تعذّر إغلاق جلسة المتصفح السابقة بأمان. حاول فتح الملف مجددًا."))
        }
        fun exited() {
            main.post {
                if (!completed) {
                    completed = true
                    opening = false
                    unbind()
                    if (!activity.isFinishing && !activity.isDestroyed) {
                        if (onLaunch != null) onLaunch() else activity.startActivity(intent)
                    }
                }
            }
        }
        timeout = Runnable { failed() }
        connection = object : ServiceConnection {
            override fun onServiceConnected(name: ComponentName, service: IBinder) {
                binder = service
                death = IBinder.DeathRecipient { exited() }
                try {
                    service.linkToDeath(death!!, 0)
                    Messenger(service).send(Message.obtain(null, BrowserEngineService.STOP_ENGINE))
                } catch (_: android.os.DeadObjectException) {
                    exited()
                } catch (_: android.os.RemoteException) {
                    failed()
                }
            }
            override fun onServiceDisconnected(name: ComponentName) = exited()
            override fun onBindingDied(name: ComponentName) = exited()
            override fun onNullBinding(name: ComponentName) = failed()
        }
        bound = activity.bindService(
            Intent(activity, BrowserEngineService::class.java), connection, Context.BIND_AUTO_CREATE,
        )
        if (bound) main.postDelayed(timeout, 10_000L) else failed()
    }
}

class BrowserEngineService : Service() {
    private val messenger = Messenger(Handler(Looper.getMainLooper()) { message ->
        if (message.what == STOP_ENGINE) {
            beforeExit?.invoke()
            // Kill only the private engine process. The portal and credentials remain untouched.
            Process.killProcess(Process.myPid())
            true
        } else false
    })

    override fun onBind(intent: Intent): IBinder = messenger.binder

    companion object {
        internal const val STOP_ENGINE = 1
        internal var beforeExit: (() -> Unit)? = null
    }
}
