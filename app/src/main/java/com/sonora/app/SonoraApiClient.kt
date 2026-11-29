package com.sonora.app

import android.content.Context
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL

class SonoraApiClient(context: Context) {
    private val prefs = context.getSharedPreferences("sonora", Context.MODE_PRIVATE)
    private val session = SecureSessionStore(context.applicationContext)

    fun baseUrl(): String = prefs.getString("apiBaseUrl", "http://10.0.2.2:4000") ?: "http://10.0.2.2:4000"

    fun saveBaseUrl(value: String) {
        prefs.edit().putString("apiBaseUrl", value.trim().trimEnd('/')).apply()
    }

    suspend fun signIn(email: String, password: String): String = requestAuth(
        "/api/auth/sign-in/email",
        JSONObject().put("email", email.trim()).put("password", password),
        "Sign in"
    )

    suspend fun signUp(name: String, email: String, password: String): String = requestAuth(
        "/api/auth/sign-up/email",
        JSONObject().put("name", name.trim()).put("email", email.trim()).put("password", password),
        "Create account"
    )

    suspend fun checkSession(): String = withContext(Dispatchers.IO) {
        val response = request("/api/auth/get-session", "GET", null, includeCookie = true)
        val user = response.optJSONObject("user")
            ?: throw IOException("Session is not active. Sign in again.")
        user.optString("email").ifBlank { "Signed in" }
    }

    suspend fun signOut() = withContext(Dispatchers.IO) {
        runCatching { request("/api/auth/sign-out", "POST", JSONObject(), includeCookie = true) }
        session.clear()
    }

    private suspend fun requestAuth(path: String, body: JSONObject, action: String): String =
        withContext(Dispatchers.IO) {
            val response = request(path, "POST", body, includeCookie = false, captureCookie = true)
            val user = response.optJSONObject("user")
            user?.optString("email")?.takeIf { it.isNotBlank() } ?: "$action successful"
        }

    private fun request(
        path: String,
        method: String,
        body: JSONObject?,
        includeCookie: Boolean,
        captureCookie: Boolean = false
    ): JSONObject {
        val root = baseUrl().trimEnd('/')
        require(root.startsWith("https://") || root.startsWith("http://10.0.2.2") || root.startsWith("http://localhost")) {
            "Use HTTPS for remote API servers."
        }
        val connection = (URL(root + path).openConnection() as HttpURLConnection).apply {
            requestMethod = method
            connectTimeout = 15000
            readTimeout = 15000
            setRequestProperty("Accept", "application/json")
            if (body != null) {
                doOutput = true
                setRequestProperty("Content-Type", "application/json")
            }
            if (includeCookie) session.read()?.let { setRequestProperty("Cookie", it) }
        }
        try {
            if (body != null) {
                connection.outputStream.use { it.write(body.toString().toByteArray(Charsets.UTF_8)) }
            }
            if (captureCookie) {
                val cookies = connection.headerFields.entries
                    .filter { it.key.equals("Set-Cookie", ignoreCase = true) }
                    .flatMap { it.value.orEmpty() }
                    .map { it.substringBefore(';').trim() }
                    .filter { it.contains('=') }
                if (cookies.isNotEmpty()) session.write(cookies.joinToString("; "))
            }
            val code = connection.responseCode
            val stream = if (code in 200..299) connection.inputStream else connection.errorStream
            val raw = stream?.bufferedReader()?.use { it.readText() }.orEmpty()
            val json = if (raw.isBlank()) JSONObject() else runCatching { JSONObject(raw) }.getOrElse { JSONObject() }
            if (code !in 200..299) {
                val message = json.optString("message").ifBlank {
                    json.optString("error").ifBlank { "Request failed (HTTP $code)." }
                }
                throw IOException(message)
            }
            return json
        } finally {
            connection.disconnect()
        }
    }
}
