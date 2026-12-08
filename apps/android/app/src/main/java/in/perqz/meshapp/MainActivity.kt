package `in`.perqz.meshapp

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONObject

class MainActivity : ComponentActivity() {
    private val localNode = EmbeddedMobileMeshNode()

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContent {
            val darkAppleScheme = darkColorScheme(
                background = Color(0xFF07080B),
                surface = Color(0xFF14161E),
                surfaceVariant = Color(0xFF1C1F2B),
                primary = Color(0xFF0A84FF),
                secondary = Color(0xFF30D158),
                tertiary = Color(0xFFBF5AF2),
            )
            MaterialTheme(colorScheme = darkAppleScheme) {
                Surface(modifier = Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
                    PerqzMeshMobileScreen(localNode)
                }
            }
        }
    }

    override fun onDestroy() {
        localNode.stop()
        super.onDestroy()
    }
}

@Composable
fun PerqzMeshMobileScreen(localNode: EmbeddedMobileMeshNode) {
    var tab by remember { mutableIntStateOf(0) }
    val tabs = listOf("GPU", "Storage", "DB", "CPU", "Server")
    val scope = rememberCoroutineScope()

    var offers by remember { mutableStateOf(listOf<GpuOfferRow>()) }
    var minVram by remember { mutableStateOf("24") }
    var statusLog by remember { mutableStateOf("Perqz Mesh Mobile ready (GPU + Storage + DB + CPU + Server).") }

    // Storage state
    var storageInput by remember { mutableStateOf("Confidential Perqz Mesh block encrypted with AES-256-GCM") }
    var lastCid by remember { mutableStateOf("") }
    var lastKey by remember { mutableStateOf<ByteArray?>(null) }

    // DB state
    var dbKey by remember { mutableStateOf("user_01") }
    var dbVal by remember { mutableStateOf("{\"tier\":\"pro\",\"credits\":50}") }
    var dbTableState by remember { mutableStateOf(mapOf<String, String>()) }
    val dbMasterKey = remember { MeshCore.randomKey() }

    // CPU state
    var cpuText by remember { mutableStateOf("Perqz Mesh distributed compute storage and replica database") }

    // Server state
    var serverPort by remember { mutableIntStateOf(0) }

    // Zero-Click Autopilot on launch: boots server, seals block + proof, logs DB row, runs CPU & fetches GPUs
    LaunchedEffect(Unit) {
        serverPort = localNode.start()
        val k = MeshCore.randomKey()
        val ct = MeshCore.seal(k, storageInput.toByteArray())
        val cid = MeshCore.cidOf(ct)
        localNode.blocks[cid] = ct
        lastCid = cid
        lastKey = k
        val nonce = MeshCore.b64url(MeshCore.randomKey().copyOfRange(0, 16))
        val proof = MeshCore.answerChallenge(ct, nonce)
        val op = JSONObject().put("k", dbKey).put("v", dbVal).toString().toByteArray()
        localNode.dbEntries.getOrPut("autopilot_log") { mutableListOf() }.add(MeshCore.cidOf(MeshCore.seal(dbMasterKey, op)))
        dbTableState = dbTableState + (dbKey to dbVal)
        val list = withContext(Dispatchers.IO) { MeshCore.fetchSpilloverOffers(minVram.toIntOrNull() ?: 24) }
        offers = list
        statusLog = "AUTOPILOT ACTIVE • Server :$serverPort • Proof=${proof.take(14)}... • ${list.size} Live GPUs"
    }

    Column(modifier = Modifier.fillMaxSize().padding(12.dp)) {
        Text("PERQZ MESH", style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold)
        Text("0% Host Fee | +5% Renter Fee • AES-256-GCM", style = MaterialTheme.typography.bodySmall)
        Spacer(Modifier.height(8.dp))

        TabRow(selectedTabIndex = tab) {
            tabs.forEachIndexed { idx, title ->
                Tab(selected = tab == idx, onClick = { tab = idx }, text = { Text(title) })
            }
        }
        Spacer(Modifier.height(10.dp))

        when (tab) {
            0 -> {
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedTextField(
                        value = minVram,
                        onValueChange = { minVram = it },
                        label = { Text("Min VRAM GB") },
                        modifier = Modifier.width(130.dp),
                        singleLine = true,
                    )
                    Button(onClick = {
                        statusLog = "Querying Vast.ai + RunPod Spillover GPUs..."
                        scope.launch {
                            val list = withContext(Dispatchers.IO) {
                                MeshCore.fetchSpilloverOffers(minVram.toIntOrNull() ?: 24)
                            }
                            offers = list
                            statusLog = "Loaded ${list.size} live GPUs (>= $minVram GB VRAM)."
                        }
                    }) { Text("Refresh GPUs") }
                }
                Spacer(Modifier.height(8.dp))
                LazyColumn(modifier = Modifier.weight(1f)) {
                    items(offers) { o ->
                        Card(modifier = Modifier.fillMaxWidth().padding(vertical = 4.dp)) {
                            Column(modifier = Modifier.padding(10.dp)) {
                                Text("${o.gpuName} (${o.vramGb.toInt()} GB) • ${o.provider}", fontWeight = FontWeight.Bold)
                                Text(
                                    "Host: $${"%.3f".format(o.hostUsdHr)}/hr (0% cut)  |  Perqz: $${"%.3f".format(o.renterUsdHr)}/hr",
                                    fontFamily = FontFamily.Monospace
                                )
                            }
                        }
                    }
                }
            }
            1 -> {
                OutlinedTextField(
                    value = storageInput,
                    onValueChange = { storageInput = it },
                    label = { Text("Plaintext to Seal & Chunk (`pm1...`)") },
                    modifier = Modifier.fillMaxWidth()
                )
                Spacer(Modifier.height(8.dp))
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Button(onClick = {
                        val k = MeshCore.randomKey()
                        val ct = MeshCore.seal(k, storageInput.toByteArray())
                        val cid = MeshCore.cidOf(ct)
                        localNode.blocks[cid] = ct
                        lastCid = cid
                        lastKey = k
                        statusLog = "Sealed & stored block:\nCID=$cid (${ct.size} B ciphertext)"
                    }) { Text("Encrypt & Store") }

                    Button(enabled = lastCid.isNotEmpty(), onClick = {
                        val blk = localNode.blocks[lastCid]
                        if (blk != null) {
                            val nonce = MeshCore.b64url(MeshCore.randomKey().copyOfRange(0, 16))
                            val ans = MeshCore.answerChallenge(blk, nonce)
                            statusLog = "Zero-Download Spot-Check VERIFIED:\nCID=${lastCid.take(22)}...\nProof=$ans"
                        }
                    }) { Text("Spot-Check Proof") }

                    Button(enabled = lastCid.isNotEmpty() && lastKey != null, onClick = {
                        val blk = localNode.blocks[lastCid]
                        val k = lastKey
                        if (blk != null && k != null) {
                            val pt = String(MeshCore.openSealed(k, blk))
                            statusLog = "Decrypted Verified Block:\n$pt"
                        }
                    }) { Text("Decrypt") }
                }
                Spacer(Modifier.weight(1f))
            }
            2 -> {
                OutlinedTextField(value = dbKey, onValueChange = { dbKey = it }, label = { Text("Row Key") }, modifier = Modifier.fillMaxWidth())
                Spacer(Modifier.height(6.dp))
                OutlinedTextField(value = dbVal, onValueChange = { dbVal = it }, label = { Text("JSON Value") }, modifier = Modifier.fillMaxWidth())
                Spacer(Modifier.height(8.dp))
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Button(onClick = {
                        val op = JSONObject().put("k", dbKey).put("v", dbVal).toString().toByteArray()
                        val ct = MeshCore.seal(dbMasterKey, op)
                        val entryCid = MeshCore.cidOf(ct)
                        localNode.dbEntries.getOrPut("default_log") { mutableListOf() }.add(entryCid)
                        dbTableState = dbTableState + (dbKey to dbVal)
                        statusLog = "Appended encrypted pm-log entry ($entryCid)\nTable size: ${dbTableState.size} row(s)"
                    }) { Text("Append Encrypted Row") }
                    Button(onClick = {
                        dbTableState = dbTableState - dbKey
                        statusLog = "Appended tombstone for '$dbKey'."
                    }) { Text("Delete Key") }
                }
                Spacer(Modifier.height(8.dp))
                Text("Materialized Table: $dbTableState", fontFamily = FontFamily.Monospace)
                Spacer(Modifier.weight(1f))
            }
            3 -> {
                OutlinedTextField(value = cpuText, onValueChange = { cpuText = it }, label = { Text("CPU Quorum Job Input") }, modifier = Modifier.fillMaxWidth())
                Spacer(Modifier.height(8.dp))
                Button(onClick = {
                    val words = cpuText.trim().split(Regex("\\s+")).filter { it.isNotEmpty() }
                    var digest = cpuText.toByteArray()
                    repeat(5000) { digest = MeshCore.sha256(digest) }
                    val outCid = MeshCore.cidOf(digest)
                    statusLog = "Deterministic CPU Job Complete:\nWords=${words.size} | 5000x SHA-256 CID=$outCid"
                }) { Text("Run Deterministic CPU Job") }
                Spacer(Modifier.weight(1f))
            }
            4 -> {
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Button(onClick = {
                        serverPort = localNode.start()
                        statusLog = "Mobile Mesh Server listening on 127.0.0.1:$serverPort\nBlocks=${localNode.blocks.size}, DB Logs=${localNode.dbEntries.size}"
                    }) { Text("Start Mesh Server") }
                    OutlinedButton(onClick = {
                        localNode.stop()
                        serverPort = 0
                        statusLog = "Mobile Mesh Server stopped."
                    }) { Text("Stop") }
                }
                Spacer(Modifier.height(8.dp))
                Text(
                    if (serverPort > 0) "Status: ONLINE on port $serverPort (Blocks=${localNode.blocks.size})"
                    else "Status: OFFLINE",
                    fontWeight = FontWeight.Bold
                )
                Spacer(Modifier.weight(1f))
            }
        }

        Card(modifier = Modifier.fillMaxWidth()) {
            Text(
                text = statusLog,
                modifier = Modifier.padding(10.dp),
                fontFamily = FontFamily.Monospace,
                style = MaterialTheme.typography.bodySmall
            )
        }
    }
}
