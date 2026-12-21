package dev.folio.apk

import android.Manifest
import android.app.Activity
import android.content.ContentValues
import android.content.Intent
import android.content.pm.PackageManager
import android.media.MediaScannerConnection
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import android.provider.Settings
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import android.webkit.WebView
import androidx.activity.result.ActivityResult
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import app.tauri.PermissionState
import app.tauri.annotation.ActivityCallback
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.Permission
import app.tauri.annotation.PermissionCallback
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import java.io.File
import java.io.FileInputStream
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/** Its own class: the app already declares androidx's FileProvider, and
 *  the manifest can hold each provider class only once. */
class ApkFileProvider : FileProvider()

@InvokeArg
class InstallArgs {
    lateinit var path: String
}

@InvokeArg
class TextArgs {
    lateinit var text: String
}

@InvokeArg
class SealedArgs {
    lateinit var sealed: String
}

@InvokeArg
class WidgetArgs {
    lateinit var json: String
}

@InvokeArg
class SaveImageArgs {
    lateinit var path: String
    lateinit var name: String
    lateinit var mime: String
    var target: String = "photos"
}

/** The Keystore key that seals the sync key. */
private const val SEAL_ALIAS = "folio-sync-key"

/** Downloaded update packages and the system installer, text other apps
 *  share to Folio, and the sealed sync key (lib.rs says why). */
@TauriPlugin(
    permissions = [
        Permission(strings = [Manifest.permission.WRITE_EXTERNAL_STORAGE], alias = "storage"),
    ]
)
class ApkPlugin(first: Activity) : Plugin(first) {
    /** The activity in front. Android may destroy Folio's activity while it
     *  is in the background and keep the app running; the plugin, made
     *  once, then outlives the activity it was made with, and a share
     *  starts a new one (onCreate, not onNewIntent). */
    private var activity: Activity = first

    private fun dir(): File = File(activity.cacheDir, "updates")

    /** Shared text the page has not taken yet, queued in arrival order. */
    private val sharedQueue = ArrayDeque<String>()

    /** Deep link (`folio://...`) the page has not taken yet. */
    private var deepLink: String? = null

    /** Image save waiting for Android <= 9 storage permission. */
    private var pendingSaveImage: SaveImageArgs? = null

    /** Image export waiting for SAF ACTION_CREATE_DOCUMENT picker result. */
    private var pendingExportImage: SaveImageArgs? = null

    /** A package from an earlier run is either installed by now or abandoned. */
    override fun load(webView: WebView) {
        dir().listFiles()?.forEach { it.delete() }
        // Opened from another app's share sheet.
        receive(activity.intent)
    }

    /** Shared to while already running. */
    override fun onNewIntent(intent: Intent) {
        receive(intent)
    }

    /** Also a new activity, and the share that started it. */
    override fun onResume(activity: AppCompatActivity) {
        this.activity = activity
        receive(activity.intent)
    }

    /** Keeps the text of a share (its subject first when the text lacks it,
     *  as some apps put the page title there), once: the intent is changed
     *  so that recreating the activity does not share it again. */
    private fun receive(intent: Intent?) {
        if (intent?.action == Intent.ACTION_VIEW) {
            val data = intent.data
            if (data != null && data.scheme == "folio") {
                deepLink = data.toString()
                intent.action = Intent.ACTION_MAIN
                intent.data = null
                trigger("deepLink", JSObject())
            }
            return
        }
        val isTextShare = intent?.type == null || intent.type?.startsWith("text/") == true || intent.hasExtra(Intent.EXTRA_TEXT)
        if (intent?.action != Intent.ACTION_SEND || !isTextShare) return
        var text = intent.getCharSequenceExtra(Intent.EXTRA_TEXT)?.toString()?.trim().orEmpty()
        if (text.isEmpty() && intent.clipData != null && intent.clipData!!.itemCount > 0) {
            text = intent.clipData!!.getItemAt(0).coerceToText(activity)?.toString()?.trim().orEmpty()
        }
        val subject = intent.getCharSequenceExtra(Intent.EXTRA_SUBJECT)?.toString()?.trim().orEmpty()
        val both = if (subject.isNotEmpty() && !text.contains(subject)) "$subject\n$text" else text
        if (both.isNotBlank()) {
            synchronized(sharedQueue) {
                sharedQueue.addLast(both)
            }
            trigger("share", JSObject())
        }
        intent.action = Intent.ACTION_MAIN
        intent.removeExtra(Intent.EXTRA_TEXT)
        intent.removeExtra(Intent.EXTRA_SUBJECT)
    }

    @Command
    fun takeShared(invoke: Invoke) {
        val next = synchronized(sharedQueue) {
            if (sharedQueue.isEmpty()) null else sharedQueue.removeFirst()
        }
        val ret = JSObject()
        ret.put("text", next)
        invoke.resolve(ret)
    }

    @Command
    fun takeDeepLink(invoke: Invoke) {
        val ret = JSObject()
        ret.put("url", deepLink)
        deepLink = null
        invoke.resolve(ret)
    }

    @Command
    fun updateWidgets(invoke: Invoke) {
        try {
            val args = invoke.parseArgs(WidgetArgs::class.java)
            FolioWidgetStore.write(activity.applicationContext, args.json)
            FolioWidgetHelper.refreshAll(activity.applicationContext)
            invoke.resolve()
        } catch (ex: Exception) {
            invoke.reject(ex.message ?: ex.toString())
        }
    }

    /** Back on a page with nowhere to go back to: out of sight, as the
     *  Home button would, rather than closed. */
    @Command
    fun toBackground(invoke: Invoke) {
        activity.moveTaskToBack(true)
        invoke.resolve()
    }

    /** This app's AES key in the Android Keystore, made the first time. The
     *  key itself never leaves the Keystore. */
    private fun sealKey(): SecretKey {
        val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (store.getEntry(SEAL_ALIAS, null) as? KeyStore.SecretKeyEntry)?.let { return it.secretKey }
        val gen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        gen.init(
            KeyGenParameterSpec.Builder(SEAL_ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build()
        )
        return gen.generateKey()
    }

    /** AES-GCM under the Keystore key: the 12-byte nonce, then the
     *  ciphertext and tag, base64. */
    @Command
    fun seal(invoke: Invoke) {
        try {
            val args = invoke.parseArgs(TextArgs::class.java)
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.ENCRYPT_MODE, sealKey())
            val out = cipher.iv + cipher.doFinal(args.text.toByteArray(Charsets.UTF_8))
            val ret = JSObject()
            ret.put("sealed", Base64.encodeToString(out, Base64.NO_WRAP))
            invoke.resolve(ret)
        } catch (ex: Exception) {
            invoke.reject(ex.message ?: ex.toString())
        }
    }

    @Command
    fun open(invoke: Invoke) {
        try {
            val args = invoke.parseArgs(SealedArgs::class.java)
            val bytes = Base64.decode(args.sealed, Base64.NO_WRAP)
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.DECRYPT_MODE, sealKey(), GCMParameterSpec(128, bytes, 0, 12))
            val ret = JSObject()
            ret.put("text", String(cipher.doFinal(bytes, 12, bytes.size - 12), Charsets.UTF_8))
            invoke.resolve(ret)
        } catch (ex: Exception) {
            invoke.reject(ex.message ?: ex.toString())
        }
    }

    @Command
    fun updatesDir(invoke: Invoke) {
        val updates = dir()
        updates.mkdirs()
        val ret = JSObject()
        ret.put("path", updates.absolutePath)
        invoke.resolve(ret)
    }

    @Command
    fun install(invoke: Invoke) {
        try {
            val args = invoke.parseArgs(InstallArgs::class.java)
            val file = File(args.path)
            if (file.parentFile?.canonicalPath != dir().canonicalPath) {
                invoke.reject("not a downloaded update")
                return
            }
            val ret = JSObject()
            // Android 8+ asks the user once to let this app install packages.
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !activity.packageManager.canRequestPackageInstalls()) {
                val allow = Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + activity.packageName))
                activity.startActivity(allow)
                ret.put("started", false)
                invoke.resolve(ret)
                return
            }
            val uri = FileProvider.getUriForFile(activity, activity.packageName + ".folio.apk", file)
            val intent = Intent(Intent.ACTION_VIEW).apply {
                setDataAndType(uri, "application/vnd.android.package-archive")
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            activity.startActivity(intent)
            ret.put("started", true)
            invoke.resolve(ret)
        } catch (ex: Exception) {
            invoke.reject(ex.message)
        }
    }

    @Command
    fun saveImage(invoke: Invoke) {
        try {
            val args = invoke.parseArgs(SaveImageArgs::class.java)
            val src = File(args.path)
            if (!src.isFile) {
                invoke.reject("image file not found")
                return
            }
            if (args.target == "files") {
                pendingExportImage = args
                val intent = Intent(Intent.ACTION_CREATE_DOCUMENT).apply {
                    addCategory(Intent.CATEGORY_OPENABLE)
                    type = args.mime.ifBlank { "image/*" }
                    putExtra(Intent.EXTRA_TITLE, args.name)
                }
                startActivityForResult(invoke, intent, "onCreateImageDocument")
                return
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                val location = writeImageQ(src, args.name, args.mime)
                invoke.resolve(JSObject().apply { put("location", location) })
                return
            }
            if (ContextCompat.checkSelfPermission(activity, Manifest.permission.WRITE_EXTERNAL_STORAGE) == PackageManager.PERMISSION_GRANTED) {
                val location = writeImageLegacy(src, args.name, args.mime)
                invoke.resolve(JSObject().apply { put("location", location) })
                return
            }
            pendingSaveImage = args
            requestPermissionForAlias("storage", invoke, "onSaveImagePermission")
        } catch (ex: Exception) {
            invoke.reject(ex.message ?: ex.toString())
        }
    }

    @ActivityCallback
    fun onCreateImageDocument(invoke: Invoke, result: ActivityResult) {
        val args = pendingExportImage
        pendingExportImage = null
        if (args == null) {
            invoke.reject("no pending image save")
            return
        }
        val uri = result.data?.data
        if (result.resultCode != Activity.RESULT_OK || uri == null) {
            invoke.resolve(JSObject().apply { put("location", null as String?) })
            return
        }
        try {
            val out = activity.contentResolver.openOutputStream(uri) ?: throw IllegalStateException("could not open selected file")
            out.use { stream ->
                FileInputStream(File(args.path)).use { input -> input.copyTo(stream) }
            }
            invoke.resolve(JSObject().apply { put("location", "files") })
        } catch (ex: Exception) {
            invoke.reject(ex.message ?: ex.toString())
        }
    }

    @PermissionCallback
    fun onSaveImagePermission(invoke: Invoke) {
        val args = pendingSaveImage
        pendingSaveImage = null
        if (args == null) {
            invoke.reject("no pending image save")
            return
        }
        val granted = getPermissionState("storage") == PermissionState.GRANTED ||
            ContextCompat.checkSelfPermission(activity, Manifest.permission.WRITE_EXTERNAL_STORAGE) == PackageManager.PERMISSION_GRANTED
        if (!granted) {
            invoke.reject("[permission-denied] storage permission is required to save images")
            return
        }
        try {
            val location = writeImageLegacy(File(args.path), args.name, args.mime)
            invoke.resolve(JSObject().apply { put("location", location) })
        } catch (ex: Exception) {
            invoke.reject(ex.message ?: ex.toString())
        }
    }

    private fun writeImageQ(src: File, name: String, mime: String): String {
        val isSvg = mime.equals("image/svg+xml", ignoreCase = true)
        val collection = if (isSvg) MediaStore.Downloads.EXTERNAL_CONTENT_URI else MediaStore.Images.Media.EXTERNAL_CONTENT_URI
        val folder = (if (isSvg) Environment.DIRECTORY_DOWNLOADS else Environment.DIRECTORY_PICTURES) + "/Folio"
        val values = ContentValues().apply {
            put(MediaStore.MediaColumns.DISPLAY_NAME, name)
            put(MediaStore.MediaColumns.MIME_TYPE, mime)
            put(MediaStore.MediaColumns.RELATIVE_PATH, folder)
            put(MediaStore.MediaColumns.IS_PENDING, 1)
        }
        val resolver = activity.contentResolver
        val uri = resolver.insert(collection, values) ?: throw IllegalStateException("could not add image to gallery")
        try {
            val out = resolver.openOutputStream(uri) ?: throw IllegalStateException("could not open gallery file")
            out.use { stream ->
                FileInputStream(src).use { input -> input.copyTo(stream) }
            }
            values.clear()
            values.put(MediaStore.MediaColumns.IS_PENDING, 0)
            resolver.update(uri, values, null, null)
        } catch (t: Throwable) {
            resolver.delete(uri, null, null)
            throw t
        }
        return if (isSvg) "files" else "photos"
    }

    @Suppress("DEPRECATION")
    private fun writeImageLegacy(src: File, name: String, mime: String): String {
        val isSvg = mime.equals("image/svg+xml", ignoreCase = true)
        val root = Environment.getExternalStoragePublicDirectory(if (isSvg) Environment.DIRECTORY_DOWNLOADS else Environment.DIRECTORY_PICTURES)
        val dir = File(root, "Folio").apply { mkdirs() }
        val dest = uniqueTargetFile(dir, name)
        FileInputStream(src).use { input ->
            dest.outputStream().use { output -> input.copyTo(output) }
        }
        MediaScannerConnection.scanFile(activity, arrayOf(dest.absolutePath), arrayOf(mime), null)
        return if (isSvg) "files" else "photos"
    }

    private fun uniqueTargetFile(dir: File, name: String): File {
        var candidate = File(dir, name)
        if (!candidate.exists()) return candidate
        val dot = name.lastIndexOf('.')
        val stem = if (dot > 0) name.substring(0, dot) else name
        val ext = if (dot > 0) name.substring(dot) else ""
        var n = 2
        while (candidate.exists()) {
            candidate = File(dir, "$stem ($n)$ext")
            n++
        }
        return candidate
    }
}
