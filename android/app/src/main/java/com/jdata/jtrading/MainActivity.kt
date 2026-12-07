package com.jdata.jtrading

import android.annotation.SuppressLint
import android.content.Intent
import android.graphics.Bitmap
import android.net.Uri
import android.os.Bundle
import android.webkit.CookieManager
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.OnBackPressedCallback
import androidx.appcompat.app.AppCompatActivity

/** JTRADING untuk Android: membuka web app JTRADING di dalam aplikasi + cek pembaruan APK. */
class MainActivity : AppCompatActivity() {

    private lateinit var web: WebView
    private val home = BuildConfig.SERVER_URL + "/"
    private val host = Uri.parse(BuildConfig.SERVER_URL).host ?: ""

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        web = WebView(this)
        web.setBackgroundColor(0xFF0F1419.toInt())
        setContentView(web)

        web.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            databaseEnabled = true
            cacheMode = WebSettings.LOAD_DEFAULT
            mediaPlaybackRequiresUserGesture = true
            userAgentString = "$userAgentString JTRADING-Android/${BuildConfig.VERSION_NAME}"
        }
        CookieManager.getInstance().setAcceptCookie(true)

        web.webChromeClient = WebChromeClient()
        web.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, req: WebResourceRequest): Boolean {
                val u = req.url
                if (u.host == host && (u.scheme == "https" || u.scheme == "http")) {
                    // Unduhan APK dari dalam aplikasi -> pakai pemasang pembaruan
                    if (u.path?.endsWith(".apk") == true) { Updater.check(this@MainActivity, force = true); return true }
                    // PDF (panduan) tidak bisa ditampilkan WebView -> buka di browser/penampil PDF HP
                    if (u.path?.endsWith(".pdf") == true) { try { startActivity(Intent(Intent.ACTION_VIEW, u)) } catch (_: Exception) {}; return true }
                    return false
                }
                // Link luar (berita, dll.) dibuka di browser HP
                try { startActivity(Intent(Intent.ACTION_VIEW, u)) } catch (_: Exception) {}
                return true
            }

            override fun onPageStarted(view: WebView, url: String?, favicon: Bitmap?) {}

            override fun onPageFinished(view: WebView, url: String?) {
                CookieManager.getInstance().flush()
            }

            override fun onReceivedError(view: WebView, req: WebResourceRequest, err: WebResourceError) {
                if (req.isForMainFrame) showOffline(view)
            }
        }

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (web.canGoBack()) web.goBack() else finish()
            }
        })

        if (savedInstanceState != null) web.restoreState(savedInstanceState)
        else web.loadUrl(intent?.data?.takeIf { it.host == host }?.toString() ?: home)
    }

    private fun showOffline(view: WebView) {
        val html = """
            <html><head><meta name="viewport" content="width=device-width,initial-scale=1"></head>
            <body style="background:#0f1419;color:#e6edf3;font-family:sans-serif;text-align:center;padding:60px 24px">
            <h2>Tidak ada koneksi</h2>
            <p style="color:#8b98a5">JTRADING butuh internet untuk mengambil harga &amp; analisa terbaru.</p>
            <a href="$home" style="display:inline-block;margin-top:16px;padding:12px 22px;background:#3b82f6;color:#fff;border-radius:10px;text-decoration:none">Coba lagi</a>
            </body></html>
        """.trimIndent()
        view.loadDataWithBaseURL(home, html, "text/html", "utf-8", home)
    }

    override fun onResume() {
        super.onResume()
        web.onResume()
        Updater.check(this)
    }

    override fun onPause() {
        web.onPause()
        CookieManager.getInstance().flush()
        super.onPause()
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        web.saveState(outState)
    }

    override fun onDestroy() {
        web.destroy()
        super.onDestroy()
    }
}
