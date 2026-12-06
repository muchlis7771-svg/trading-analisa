package com.jdata.jtrading

import android.content.DialogInterface
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.appcompat.app.AlertDialog
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.FileProvider
import org.json.JSONObject
import java.io.File
import java.net.HttpURLConnection
import java.net.URL

/**
 * Cek pembaruan APK setiap aplikasi dibuka. Server: GET {SERVER_URL}/api/public/apps
 * -> {"version":"1.0.N","versionCode":N,"downloads":{"android":"..."}}.
 * Bila ada versi lebih baru, muncul dialog "Perbarui sekarang"; APK diunduh lalu pemasang
 * Android dibuka (pengguna tinggal menekan "Perbarui"). Tanpa internet -> diam saja.
 */
object Updater {
    @Volatile private var checking = false
    @Volatile private var downloading = false
    private var lastCheck = 0L
    private var dialog: AlertDialog? = null

    fun check(act: AppCompatActivity, force: Boolean = false) {
        val now = System.currentTimeMillis()
        if (checking || dialog?.isShowing == true) return
        if (!force && now - lastCheck < 10 * 60_000L) return
        checking = true
        Thread {
            var server: JSONObject? = null
            try {
                val c = (URL(BuildConfig.SERVER_URL + "/api/public/apps").openConnection() as HttpURLConnection).apply {
                    connectTimeout = 10_000; readTimeout = 15_000
                    setRequestProperty("Cache-Control", "no-cache")
                }
                if (c.responseCode in 200..299) server = JSONObject(c.inputStream.bufferedReader().readText())
                c.disconnect()
            } catch (_: Exception) {}
            act.runOnUiThread {
                checking = false
                if (server != null) lastCheck = now
                val code = server?.optInt("versionCode", 0) ?: 0
                val name = server?.optString("version", "") ?: ""
                val url = server?.optJSONObject("downloads")?.optString("android", "").orEmpty()
                    .ifBlank { BuildConfig.SERVER_URL + "/download/jtrading.apk" }
                if (code > BuildConfig.VERSION_CODE && !act.isFinishing) show(act, name, url)
            }
        }.start()
    }

    private fun canInstall(act: AppCompatActivity) =
        Build.VERSION.SDK_INT < 26 || act.packageManager.canRequestPackageInstalls()

    private fun show(act: AppCompatActivity, version: String, url: String) {
        val d = AlertDialog.Builder(act)
            .setTitle("Pembaruan JTRADING tersedia")
            .setMessage("Versi baru v$version sudah tersedia (Anda memakai v${BuildConfig.VERSION_NAME}). Perbarui sekarang supaya fitur & perbaikan terbaru aktif.")
            .setCancelable(false)
            .setPositiveButton("Perbarui sekarang", null)
            .setNegativeButton("Nanti", null)
            .create()
        d.setOnShowListener {
            d.getButton(DialogInterface.BUTTON_POSITIVE).setOnClickListener {
                if (!canInstall(act)) {
                    d.setMessage("Izinkan \"Pasang aplikasi tak dikenal\" untuk JTRADING, lalu kembali dan tekan Perbarui sekarang.")
                    try {
                        act.startActivity(Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + act.packageName)))
                    } catch (_: Exception) {}
                    return@setOnClickListener
                }
                download(act, url) { msg -> d.setMessage(msg) }
            }
        }
        dialog = d
        d.show()
    }

    private fun download(act: AppCompatActivity, url: String, status: (String) -> Unit) {
        if (downloading) { status("Sedang mengunduh…"); return }
        downloading = true
        status("Mengunduh pembaruan…")
        Thread {
            try {
                val dir = File(act.getExternalFilesDir(null), "update").apply { mkdirs() }
                val apk = File(dir, "jtrading-update.apk")
                if (apk.exists()) apk.delete()
                var target = URL(url)
                var conn: HttpURLConnection
                var hops = 0
                while (true) { // ikuti pengalihan (server -> GitHub Releases)
                    conn = (target.openConnection() as HttpURLConnection).apply {
                        connectTimeout = 20_000; readTimeout = 180_000; instanceFollowRedirects = false
                    }
                    val code = conn.responseCode
                    if (code in 300..399 && hops < 6) {
                        val loc = conn.getHeaderField("Location") ?: break
                        target = URL(target, loc); conn.disconnect(); hops++; continue
                    }
                    break
                }
                if (conn.responseCode !in 200..299) { conn.disconnect(); post(act, status, "Pembaruan belum tersedia, coba lagi nanti"); return@Thread }
                val total = conn.contentLengthLong
                var done = 0L
                var lastPct = -1
                conn.inputStream.use { inp ->
                    apk.outputStream().use { out ->
                        val buf = ByteArray(64 * 1024)
                        while (true) {
                            val n = inp.read(buf); if (n < 0) break
                            out.write(buf, 0, n); done += n
                            if (total > 0) {
                                val pct = (done * 100 / total).toInt()
                                if (pct != lastPct && pct % 5 == 0) { lastPct = pct; post(act, status, "Mengunduh pembaruan… $pct%") }
                            }
                        }
                    }
                }
                conn.disconnect()
                if (apk.length() < 10_000) { post(act, status, "File pembaruan tidak valid"); return@Thread }
                val uri = FileProvider.getUriForFile(act, act.packageName + ".fileprovider", apk)
                val install = Intent(Intent.ACTION_VIEW).apply {
                    setDataAndType(uri, "application/vnd.android.package-archive")
                    addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
                }
                act.runOnUiThread {
                    try { act.startActivity(install); status("Tekan \"Perbarui\" di layar pemasang.") }
                    catch (_: Exception) { status("Gagal membuka pemasang") }
                }
            } catch (_: Exception) {
                post(act, status, "Gagal mengunduh pembaruan. Periksa internet lalu coba lagi.")
            } finally {
                downloading = false
            }
        }.start()
    }

    private fun post(act: AppCompatActivity, status: (String) -> Unit, msg: String) = act.runOnUiThread { status(msg) }
}
