package probe.shell.web

import android.Manifest
import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.ClipData
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.provider.MediaStore
import android.webkit.CookieManager
import android.webkit.MimeTypeMap
import android.webkit.URLUtil
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.widget.Toast
import androidx.core.content.FileProvider
import probe.shell.core.ProbeLog
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import kotlin.concurrent.thread

/** The page's file inputs: the system picker, or the camera app. */
class FileChooser(private val activity: Activity, private val requestCode: Int, private val cameraCode: Int) {
    private var waiting: ValueCallback<Array<Uri>>? = null
    private var photo: File? = null

    /** The picker to open if the camera is refused. */
    private var instead: Intent? = null
    private val folder = File(activity.cacheDir, "capture")

    init {
        // The page may still be reading a recent one.
        val old = System.currentTimeMillis() - 24 * 60 * 60 * 1000L
        folder.listFiles()?.filter { it.lastModified() < old }?.forEach { it.delete() }
    }

    fun open(callback: ValueCallback<Array<Uri>>, params: WebChromeClient.FileChooserParams): Boolean {
        cancel()
        waiting = callback
        val types = params.acceptTypes.flatMap { it.split(',') }.map { it.trim() }.filter { it.isNotEmpty() }
        val image = types.any { it.startsWith("image/") }
        val many = params.mode == WebChromeClient.FileChooserParams.MODE_OPEN_MULTIPLE
        ProbeLog.log("P2", "file chooser asked for: several $many, camera ${params.isCaptureEnabled}, ${types.size} types")
        val other = picker(types, many)
        if (!params.isCaptureEnabled || !image) {
            pick(other)
        } else if (activity.checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
            shoot(other)
        } else {
            instead = other
            activity.requestPermissions(arrayOf(Manifest.permission.CAMERA), cameraCode)
        }
        // The callback is answered here or in finish().
        return true
    }

    fun cameraAnswered(granted: Boolean) {
        val other = instead ?: return
        instead = null
        ProbeLog.log("P2", "camera permission ${if (granted) "granted" else "refused, opening the picker"}")
        if (granted) shoot(other) else pick(other)
    }

    private fun shoot(other: Intent) {
        if (!launch(camera())) pick(other)
    }

    private fun pick(intent: Intent) {
        photo = null
        if (launch(intent)) return
        cancel()
        Toast.makeText(activity, "No app can pick a file", Toast.LENGTH_LONG).show()
    }

    fun finish(resultCode: Int, data: Intent?) {
        val callback = waiting ?: return
        val taken = photo
        waiting = null
        photo = null
        val chosen: List<Uri> = when {
            resultCode != Activity.RESULT_OK -> emptyList()
            taken != null -> if (taken.length() > 0) listOf(address(taken)) else emptyList()
            else -> {
                val clip = data?.clipData
                if (clip != null) (0 until clip.itemCount).mapNotNull { clip.getItemAt(it).uri } else listOfNotNull(data?.data)
            }
        }.filter { it.scheme == "content" }
        if (chosen.isEmpty()) taken?.delete()
        ProbeLog.log("P2", "file chooser gave ${chosen.size} file(s)${if (taken != null) " from the camera" else ""}")
        callback.onReceiveValue(if (chosen.isEmpty()) null else chosen.toTypedArray())
    }

    /** The page's input stays dead until its callback is answered. */
    fun cancel() {
        waiting?.onReceiveValue(null)
        waiting = null
        photo = null
        instead = null
    }

    private fun launch(intent: Intent) = try {
        @Suppress("DEPRECATION")
        activity.startActivityForResult(intent, requestCode)
        true
    } catch (error: ActivityNotFoundException) {
        ProbeLog.log("P2", "no app for ${intent.action}")
        false
    }

    private fun camera(): Intent {
        folder.mkdirs()
        val file = File(folder, "photo-${System.currentTimeMillis()}.jpg")
        photo = file
        val target = address(file)
        return Intent(MediaStore.ACTION_IMAGE_CAPTURE)
            .putExtra(MediaStore.EXTRA_OUTPUT, target)
            .addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION or Intent.FLAG_GRANT_READ_URI_PERMISSION)
            .apply { clipData = ClipData.newRawUri(null, target) }
    }

    private fun picker(types: List<String>, many: Boolean): Intent {
        val known = types.mapNotNull {
            if (it.startsWith(".")) MimeTypeMap.getSingleton().getMimeTypeFromExtension(it.drop(1).lowercase()) else it
        }.filter { it.contains('/') }.distinct()
        return Intent(Intent.ACTION_OPEN_DOCUMENT)
            .addCategory(Intent.CATEGORY_OPENABLE)
            .setType(known.singleOrNull() ?: "*/*")
            .putExtra(Intent.EXTRA_ALLOW_MULTIPLE, many)
            .apply { if (known.size > 1) putExtra(Intent.EXTRA_MIME_TYPES, known.toTypedArray()) }
    }

    private fun address(file: File) = FileProvider.getUriForFile(activity, "${activity.packageName}.files", file)
}

/** Saves a download by its address, with the session cookie of that origin only. */
class PageDownloads(private val activity: Activity, private val origin: String) {
    /** Every download the page offered, and those of them it had made itself. */
    var offered = 0
        private set
    var pageMade = 0
        private set

    fun start(url: String, userAgent: String?, disposition: String?, type: String?) {
        offered += 1
        val uri = Uri.parse(url)
        if (uri.scheme == "blob" || uri.scheme == "data") {
            pageMade += 1
            ProbeLog.log("P2", "download: a file the page made (${uri.scheme}) has no address to fetch, not saved")
            say("The page made this file itself. The app cannot save it by address.")
            return
        }
        if (!uri.isOf(origin)) {
            openOutside(activity, uri, "download from another address")
            return
        }
        val cookie = CookieManager.getInstance().getCookie(url)
        val name = URLUtil.guessFileName(url, disposition, type).replace(Regex("[/\\\\\\x00-\\x1f\\p{Cf}]"), "_")
        val context = activity.applicationContext
        say("Saving…")
        thread(name = "download") {
            val outcome = try {
                fetch(context, url, cookie, userAgent, name, type)
            } catch (error: Exception) {
                // The message may carry the address.
                "failed: ${error.javaClass.simpleName}"
            }
            ProbeLog.log("P2", "download $outcome, cookie sent: ${cookie != null}")
            activity.runOnUiThread { say("Download $outcome") }
        }
    }

    private fun fetch(context: Context, url: String, cookie: String?, userAgent: String?, name: String, type: String?): String {
        val connection = URL(url).openConnection() as HttpURLConnection
        try {
            // A redirect could carry the cookie to another host.
            connection.instanceFollowRedirects = false
            connection.connectTimeout = 15_000
            connection.readTimeout = 30_000
            cookie?.let { connection.setRequestProperty("Cookie", it) }
            userAgent?.let { connection.setRequestProperty("User-Agent", it) }
            if (connection.responseCode != 200) return "refused with ${connection.responseCode}"
            val resolver = context.contentResolver
            val values = ContentValues().apply {
                put(MediaStore.Downloads.DISPLAY_NAME, name)
                put(MediaStore.Downloads.MIME_TYPE, type?.substringBefore(';')?.trim()?.ifEmpty { null } ?: "application/octet-stream")
                put(MediaStore.Downloads.IS_PENDING, 1)
            }
            val row = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values) ?: return "failed: no place in Downloads"
            var done = false
            try {
                val size = connection.inputStream.use { from ->
                    resolver.openOutputStream(row)?.use { to -> from.copyTo(to) }
                } ?: return "failed: Downloads refused the file"
                resolver.update(row, ContentValues().apply { put(MediaStore.Downloads.IS_PENDING, 0) }, null, null)
                done = true
                return "saved to Downloads, $size bytes"
            } finally {
                if (!done) resolver.delete(row, null, null)
            }
        } finally {
            connection.disconnect()
        }
    }

    private fun say(text: String) = Toast.makeText(activity.applicationContext, text, Toast.LENGTH_LONG).show()
}
