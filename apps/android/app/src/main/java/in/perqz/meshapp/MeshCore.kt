package `in`.perqz.meshapp

import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedReader
import java.io.InputStreamReader
import java.net.ServerSocket
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.Base64
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit
import javax.crypto.Cipher
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

data class GpuOfferRow(
    val provider: String,
    val gpuName: String,
    val vramGb: Double,
    val hostUsdHr: Double,
    val renterUsdHr: Double,
    val region: String,
)

object MeshCore {
    private val rng = SecureRandom()
    private const val B32 = "abcdefghijklmnopqrstuvwxyz234567"
    val http: OkHttpClient = OkHttpClient.Builder()
        .connectTimeout(12, TimeUnit.SECONDS)
        .readTimeout(60, TimeUnit.SECONDS)
        .build()

    fun randomKey(): ByteArray = ByteArray(32).also { rng.nextBytes(it) }

    fun b64url(b: ByteArray): String = Base64.getUrlEncoder().withoutPadding().encodeToString(b)
    fun fromB64url(s: String): ByteArray = Base64.getUrlDecoder().decode(s.replace("=", ""))

    fun sha256(b: ByteArray): ByteArray = MessageDigest.getInstance("SHA-256").digest(b)

    fun base32(b: ByteArray): String {
        val sb = StringBuilder()
        var buf = 0
        var bits = 0
        for (x in b) {
            buf = (buf shl 8) or (x.toInt() and 0xff)
            bits += 8
            while (bits >= 5) {
                sb.append(B32[(buf shr (bits - 5)) and 31])
                bits -= 5
            }
        }
        if (bits > 0) sb.append(B32[(buf shl (5 - bits)) and 31])
        return sb.toString()
    }

    fun cidOf(b: ByteArray): String = "pm1" + base32(sha256(b))

    fun seal(key: ByteArray, plain: ByteArray, aad: ByteArray? = null): ByteArray {
        val iv = ByteArray(12).also { rng.nextBytes(it) }
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, SecretKeySpec(key, "AES"), GCMParameterSpec(128, iv))
        if (aad != null) cipher.updateAAD(aad)
        val ct = cipher.doFinal(plain)
        return iv + ct
    }

    fun openSealed(key: ByteArray, sealed: ByteArray, aad: ByteArray? = null): ByteArray {
        val iv = sealed.copyOfRange(0, 12)
        val ct = sealed.copyOfRange(12, sealed.size)
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, SecretKeySpec(key, "AES"), GCMParameterSpec(128, iv))
        if (aad != null) cipher.updateAAD(aad)
        return cipher.doFinal(ct)
    }

    fun answerChallenge(block: ByteArray, nonceB64: String): String {
        val nonce = fromB64url(nonceB64)
        return b64url(sha256(nonce + block))
    }

    fun fetchSpilloverOffers(minVramGb: Int): List<GpuOfferRow> {
        val out = mutableListOf<GpuOfferRow>()
        val jsonMedia = "application/json".toMediaType()
        // 1. Vast.ai public bundle query
        try {
            val q = JSONObject()
                .put("verified", JSONObject().put("eq", true))
                .put("rentable", JSONObject().put("eq", true))
                .put("rented", JSONObject().put("eq", false))
                .put("gpu_ram", JSONObject().put("gte", minVramGb * 1024))
                .put("num_gpus", JSONObject().put("eq", 1))
                .put("type", "on-demand")
                .put("limit", 8)
            val req = Request.Builder()
                .url("https://console.vast.ai/api/v0/bundles/")
                .post(q.toString().toRequestBody(jsonMedia))
                .header("User-Agent", "PerqzMeshAndroid/0.1")
                .build()
            http.newCall(req).execute().use { resp ->
                if (resp.isSuccessful) {
                    val arr = JSONObject(resp.body?.string() ?: "{}").optJSONArray("offers") ?: JSONArray()
                    for (i in 0 until arr.length()) {
                        val r = arr.getJSONObject(i)
                        val base = r.optDouble("dph_total", 0.0)
                        if (base > 0) {
                            out.add(
                                GpuOfferRow(
                                    provider = "vast.ai",
                                    gpuName = r.optString("gpu_name", "GPU"),
                                    vramGb = (r.optDouble("gpu_ram", 0.0) / 1024.0),
                                    hostUsdHr = base,
                                    renterUsdHr = base * 1.05,
                                    region = r.optString("geolocation", "global"),
                                )
                            )
                        }
                    }
                }
            }
        } catch (_: Exception) {}

        // 2. RunPod public GraphQL GPU pricing
        try {
            val gql = JSONObject().put(
                "query",
                "query { gpuTypes { id displayName memoryInGb communityPrice securePrice } }"
            )
            val req = Request.Builder()
                .url("https://api.runpod.io/graphql")
                .post(gql.toString().toRequestBody(jsonMedia))
                .header("User-Agent", "PerqzMeshAndroid/0.1")
                .build()
            http.newCall(req).execute().use { resp ->
                if (resp.isSuccessful) {
                    val types = JSONObject(resp.body?.string() ?: "{}")
                        .optJSONObject("data")?.optJSONArray("gpuTypes") ?: JSONArray()
                    for (i in 0 until types.length()) {
                        val r = types.getJSONObject(i)
                        val vram = r.optDouble("memoryInGb", 0.0)
                        val p = listOf(r.optDouble("communityPrice", 0.0), r.optDouble("securePrice", 0.0))
                            .filter { it > 0.0 }.minOrNull() ?: 0.0
                        if (vram >= minVramGb && p > 0) {
                            out.add(
                                GpuOfferRow(
                                    provider = "runpod",
                                    gpuName = r.optString("displayName", "GPU"),
                                    vramGb = vram,
                                    hostUsdHr = p,
                                    renterUsdHr = p * 1.05,
                                    region = "runpod-cloud",
                                )
                            )
                        }
                    }
                }
            }
        } catch (_: Exception) {}
        return out.sortedBy { it.renterUsdHr }.take(15)
    }
}

class EmbeddedMobileMeshNode {
    val blocks = ConcurrentHashMap<String, ByteArray>()
    val dbEntries = ConcurrentHashMap<String, MutableList<String>>()
    @Volatile var running = false
    var port = 0
        private set
    var cpuJobs = 0
        private set
    private var serverSocket: ServerSocket? = null

    fun start(): Int {
        if (running) return port
        val ss = ServerSocket(0)
        serverSocket = ss
        port = ss.localPort
        running = true
        Thread {
            while (running) {
                try {
                    val client = ss.accept()
                    Thread {
                        client.use { sock ->
                            val reader = BufferedReader(InputStreamReader(sock.getInputStream()))
                            val reqLine = reader.readLine() ?: return@use
                            val path = reqLine.split(" ").getOrNull(1) ?: "/"
                            val statusJson = JSONObject()
                                .put("capabilities", JSONArray(listOf("storage", "db", "cpu", "server")))
                                .put("blocks_stored", blocks.size)
                                .put("db_logs", dbEntries.size)
                                .put("cpu_jobs", cpuJobs)
                                .put("path", path)
                                .toString()
                            val bytes = statusJson.toByteArray()
                            val hdr = "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: ${bytes.size}\r\n\r\n"
                            sock.getOutputStream().write(hdr.toByteArray() + bytes)
                        }
                    }.start()
                } catch (_: Exception) {
                    break
                }
            }
        }.start()
        return port
    }

    fun stop() {
        running = false
        try { serverSocket?.close() } catch (_: Exception) {}
    }
}
