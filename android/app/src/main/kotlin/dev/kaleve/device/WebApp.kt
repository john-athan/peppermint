// Owned by oss-kit (templates/shared/android-device). Change it there and run `oss sync-tooling`, never in a copy.
package dev.kaleve.device

import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.ServiceConnection
import android.net.Uri
import android.os.Binder
import android.os.Bundle
import android.os.IBinder
import android.os.Parcel
import android.os.Parcelable
import android.os.RemoteException
import java.util.Locale

/** What the browser reports about an open tab. Called on a binder thread. */
open class TabCallback {
    open fun onNavigationEvent(event: Int, extras: Bundle?) {}
    open fun onMessageChannelReady(extras: Bundle?) {}
    /** The page said something: only the page of the origin the channel was asked for can. */
    open fun onPostMessage(message: String) {}

    companion object {
        const val NAVIGATION_FINISHED = 2
        const val TAB_SHOWN = 5
    }
}

/** A session the browser accepted: the calls an app makes on its open page. */
class TabSession internal constructor(private val service: IBinder, private val callback: IBinder) {
    fun requestPostMessageChannel(sourceOrigin: Uri, targetOrigin: Uri): Boolean =
        CustomTabs.call(service, CustomTabs.REQUEST_POST_MESSAGE_CHANNEL_WITH_EXTRAS, { p ->
            p.writeStrongBinder(callback)
            p.writeTypedObject(sourceOrigin, 0)
            p.writeTypedObject(Bundle().apply { putParcelable("target_origin", targetOrigin) }, 0)
        }) { it.readInt() != 0 } ?: false

    /** [MESSAGE_SENT] when the browser took the message. */
    fun postMessage(message: String): Int =
        CustomTabs.call(service, CustomTabs.POST_MESSAGE, { p ->
            p.writeStrongBinder(callback)
            p.writeString(message)
            p.writeTypedObject(Bundle(), 0)
        }) { it.readInt() } ?: -2

    companion object {
        const val MESSAGE_SENT = 0
    }
}

/**
 * The Custom Tabs protocol as far as these apps speak it: the AIDL interfaces of androidx.browser, written by hand.
 * Descriptors and transaction codes are part of the browser's wire format (checked against androidx.browser 1.10.0);
 * android.support.customtabs is their historical name.
 */
private object CustomTabs {
    const val ACTION_SERVICE = "android.support.customtabs.action.CustomTabsService"
    const val EXTRA_SESSION = "android.support.customtabs.extra.SESSION"
    const val EXTRA_TRUSTED = "android.support.customtabs.extra.LAUNCH_AS_TRUSTED_WEB_ACTIVITY"
    const val SERVICE = "android.support.customtabs.ICustomTabsService"
    const val CALLBACK = "android.support.customtabs.ICustomTabsCallback"

    const val WARMUP = 2
    const val NEW_SESSION = 3
    const val POST_MESSAGE = 8
    const val REQUEST_POST_MESSAGE_CHANNEL_WITH_EXTRAS = 11

    const val ON_NAVIGATION_EVENT = 2
    const val EXTRA_CALLBACK = 3
    const val ON_MESSAGE_CHANNEL_READY = 4
    const val ON_POST_MESSAGE = 5
    const val ON_RELATIONSHIP_VALIDATION_RESULT = 6
    const val EXTRA_CALLBACK_WITH_RESULT = 7

    /** One transaction with a reply; null when the browser is gone or does not know it. */
    fun <T> call(service: IBinder, code: Int, write: (Parcel) -> Unit, read: (Parcel) -> T): T? {
        val data = Parcel.obtain()
        val reply = Parcel.obtain()
        return try {
            data.writeInterfaceToken(SERVICE)
            write(data)
            if (!service.transact(code, data, reply, 0)) return null
            reply.readException()
            read(reply)
        } catch (_: RemoteException) {
            null
        } catch (_: RuntimeException) {
            null
        } finally {
            data.recycle()
            reply.recycle()
        }
    }

    /** The app's end of a session. The browser calls these; what the app does not need is answered and dropped. */
    class Callback(private val to: TabCallback?) : Binder() {
        override fun onTransact(code: Int, data: Parcel, reply: Parcel?, flags: Int): Boolean {
            if (code == INTERFACE_TRANSACTION) {
                reply?.writeString(CALLBACK)
                return true
            }
            if (code !in FIRST_CALL_TRANSACTION..LAST_CALL_TRANSACTION) return super.onTransact(code, data, reply, flags)
            data.enforceInterface(CALLBACK)
            when (code) {
                ON_NAVIGATION_EVENT -> {
                    val event = data.readInt()
                    to?.onNavigationEvent(event, data.readTypedObject(Bundle.CREATOR))
                }
                ON_MESSAGE_CHANNEL_READY -> {
                    to?.onMessageChannelReady(data.readTypedObject(Bundle.CREATOR))
                    reply?.writeNoException()
                }
                ON_POST_MESSAGE -> {
                    data.readString()?.let { to?.onPostMessage(it) }
                    reply?.writeNoException()
                }
                ON_RELATIONSHIP_VALIDATION_RESULT -> reply?.writeNoException()
                EXTRA_CALLBACK_WITH_RESULT -> {
                    reply?.writeNoException()
                    reply?.writeTypedObject(null as Parcelable?, 0)
                }
                EXTRA_CALLBACK -> {} // one way
                else -> {} // newer one-way reports (resize, minimise, warm-up)
            }
            return true
        }
    }
}

/**
 * The app is the web app: [open] shows the server as a Trusted Web Activity (Chrome's engine, full screen, the same
 * passkeys and session as Chrome). Chrome drops the address bar once the server's /.well-known/assetlinks.json names
 * the app's signing key. The manifest must list the CustomTabsService in <queries>, or Android 11+ hides the browsers.
 * Call [close] from onDestroy.
 *
 * An app that talks to its page passes a [callback] and keeps the session [opened] hands it: both outlive the activity.
 * It also declares a service named androidx.browser.customtabs.PostMessageService (exported), which is the name the
 * browser binds, and assetlinks.json names the app with use_as_origin.
 */
class WebApp(
    private val ctx: Context,
    private val callback: TabCallback? = null,
    private val opened: (TabSession) -> Unit = {},
) {
    private var connection: ServiceConnection? = null

    /** TWA when a browser supports it, a Custom Tab when it refuses the session, the plain browser otherwise. */
    fun open(uri: Uri, done: () -> Unit) {
        val pkg = browser()
        if (pkg == null) {
            runCatching { ctx.startActivity(Intent(Intent.ACTION_VIEW, uri)) }; done(); return
        }
        val c = object : ServiceConnection {
            override fun onServiceConnected(name: ComponentName, service: IBinder) {
                CustomTabs.call(service, CustomTabs.WARMUP, { it.writeLong(0) }) { it.readInt() }
                val own = CustomTabs.Callback(callback)
                val accepted = CustomTabs.call(service, CustomTabs.NEW_SESSION, { it.writeStrongBinder(own) }) { it.readInt() != 0 } == true
                if (accepted) opened(TabSession(service, own))
                show(uri, pkg, if (accepted) own else null)
                done()
            }
            override fun onServiceDisconnected(name: ComponentName) {}
        }
        connection = c
        val bound = runCatching {
            ctx.bindService(Intent(CustomTabs.ACTION_SERVICE).setPackage(pkg), c,
                Context.BIND_AUTO_CREATE or Context.BIND_WAIVE_PRIORITY)
        }.getOrDefault(false)
        if (!bound) {
            connection = null
            show(uri, pkg, null); done()
        }
    }

    fun close() { connection?.let { runCatching { ctx.unbindService(it) } }; connection = null }

    /** The default browser, if it offers the Custom Tabs service. */
    private fun browser(): String? {
        val pm = ctx.packageManager
        val pkg = pm.resolveActivity(Intent(Intent.ACTION_VIEW, Uri.parse("http://")), 0)?.activityInfo?.packageName ?: return null
        return pkg.takeIf { pm.resolveService(Intent(CustomTabs.ACTION_SERVICE).setPackage(it), 0) != null }
    }

    /** A Trusted Web Activity with [session], an ordinary Custom Tab without. */
    private fun show(uri: Uri, pkg: String, session: IBinder?) {
        val extras = Bundle().apply { putBinder(CustomTabs.EXTRA_SESSION, session) }
        val intent = Intent(Intent.ACTION_VIEW, uri).setPackage(pkg).putExtras(extras)
            .putExtra("com.android.browser.headers", Bundle().apply { putString("Accept-Language", Locale.getDefault().toLanguageTag()) })
        if (session != null) intent.putExtra(CustomTabs.EXTRA_TRUSTED, true)
        if (ctx !is android.app.Activity) intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        runCatching { ctx.startActivity(intent) }
    }
}
