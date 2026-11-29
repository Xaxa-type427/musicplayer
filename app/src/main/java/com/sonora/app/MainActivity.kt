package com.sonora.app

import android.content.Intent
import android.media.MediaMetadataRetriever
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.Uri
import android.os.Bundle
import android.provider.OpenableColumns
import androidx.activity.ComponentActivity
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.platform.LocalContext
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.media3.common.MediaItem
import androidx.media3.common.Player
import androidx.media3.common.MediaMetadata
import androidx.media3.common.C
import androidx.media3.session.MediaController
import androidx.media3.session.SessionToken
import com.google.common.util.concurrent.ListenableFuture
import com.google.common.util.concurrent.MoreExecutors
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject

private val Ink = Color(0xFF080B12)
private val Surface1 = Color(0xFF111827)
private val Surface2 = Color(0xFF182235)
private val Blue = Color(0xFF398DFF)
private val Muted = Color(0xFF91A0B7)
private val White = Color(0xFFF5F7FC)

data class Track(val id: String, val title: String, val artist: String, val uri: String)
data class LocalPlaylist(val id: String, val name: String, val trackIds: List<String>)

class MainActivity : ComponentActivity() {
    private lateinit var player: MediaController
    private var controllerFuture: ListenableFuture<MediaController>? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val token = SessionToken(this, android.content.ComponentName(this, SonoraPlaybackService::class.java))
        controllerFuture = MediaController.Builder(this, token).buildAsync()
        controllerFuture?.addListener({
            val future = controllerFuture ?: return@addListener
            if (isFinishing || isDestroyed) return@addListener
            try {
                player = future.get()
                restorePlaybackPosition()
            } catch (_: Exception) {
                setContent {
                    MaterialTheme(colorScheme = darkColorScheme(background = Ink, onBackground = White)) {
                        Box(Modifier.fillMaxSize().background(Ink), contentAlignment = Alignment.Center) {
                            Text("SONORA playback service could not start. Restart the app and try again.", color = White)
                        }
                    }
                }
                return@addListener
            }
            val apiClient = SonoraApiClient(this)
            setContent {
                SonoraApp(
                    player = player,
                    apiClient = apiClient,
                    loadTracks = { readTracks() },
                    saveTracks = { saveTracks(it) },
                    loadFavorites = { readFavorites() },
                    saveFavorites = { saveFavorites(it) },
                    loadPlaylists = { readPlaylists() },
                    savePlaylists = { savePlaylists(it) },
                    trackMetadata = { uri -> getTrackMetadata(Uri.parse(uri)) },
                    persistUri = { uri ->
                        contentResolver.takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION)
                    }
                )
            }
        }, MoreExecutors.directExecutor())
    }

    private fun getTrackMetadata(uri: Uri): Pair<String, String> {
        val fallbackTitle = getDisplayName(uri)
        val retriever = MediaMetadataRetriever()
        return try {
            retriever.setDataSource(this, uri)
            val title = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_TITLE)?.takeIf { it.isNotBlank() } ?: fallbackTitle
            val artist = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_ARTIST)?.takeIf { it.isNotBlank() } ?: "Unknown artist"
            title to artist
        } catch (_: Exception) {
            fallbackTitle to "Unknown artist"
        } finally {
            runCatching { retriever.release() }
        }
    }

    private fun getDisplayName(uri: Uri): String {
        var name = "Audio"
        contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use {
            if (it.moveToFirst()) name = it.getString(0) ?: name
        }
        return name.substringBeforeLast('.', name)
    }

    private fun readTracks(): List<Track> {
        val raw = getSharedPreferences("sonora", MODE_PRIVATE).getString("tracks", "[]") ?: "[]"
        val arr = runCatching { JSONArray(raw) }.getOrElse { JSONArray() }
        return (0 until arr.length()).mapNotNull { i ->
            runCatching {
                val o = arr.getJSONObject(i)
                Track(o.getString("id"), o.getString("title"), o.getString("artist"), o.getString("uri"))
            }.getOrNull()
        }
    }

    private fun saveTracks(tracks: List<Track>) {
        val arr = JSONArray()
        tracks.forEach { arr.put(JSONObject().put("id", it.id).put("title", it.title).put("artist", it.artist).put("uri", it.uri)) }
        getSharedPreferences("sonora", MODE_PRIVATE).edit().putString("tracks", arr.toString()).apply()
    }

    private fun readFavorites(): Set<String> =
        getSharedPreferences("sonora", MODE_PRIVATE).getStringSet("favorites", emptySet())?.toSet() ?: emptySet()


    private fun readPlaylists(): List<LocalPlaylist> {
        val raw = getSharedPreferences("sonora", MODE_PRIVATE).getString("playlists", "[]") ?: "[]"
        val arr = runCatching { JSONArray(raw) }.getOrElse { JSONArray() }
        return (0 until arr.length()).mapNotNull { index ->
            runCatching {
                val item = arr.getJSONObject(index)
                val ids = item.optJSONArray("trackIds") ?: JSONArray()
                LocalPlaylist(item.getString("id"), item.getString("name"), (0 until ids.length()).map { ids.getString(it) })
            }.getOrNull()
        }
    }

    private fun savePlaylists(playlists: List<LocalPlaylist>) {
        val arr = JSONArray()
        playlists.forEach { playlist ->
            val ids = JSONArray()
            playlist.trackIds.forEach { ids.put(it) }
            arr.put(JSONObject().put("id", playlist.id).put("name", playlist.name).put("trackIds", ids))
        }
        getSharedPreferences("sonora", MODE_PRIVATE).edit().putString("playlists", arr.toString()).apply()
    }

    private fun saveFavorites(favorites: Set<String>) {
        getSharedPreferences("sonora", MODE_PRIVATE).edit().putStringSet("favorites", favorites.toSet()).apply()
    }

    override fun onPause() {
        if (::player.isInitialized) {
            getSharedPreferences("sonora", MODE_PRIVATE).edit()
                .putString("lastTrackId", player.currentMediaItem?.mediaId)
                .putLong("lastPosition", player.currentPosition.coerceAtLeast(0L))
                .apply()
        }
        super.onPause()
    }

    private fun restorePlaybackPosition() {
        if (player.mediaItemCount > 0) return
        val tracks = readTracks()
        val prefs = getSharedPreferences("sonora", MODE_PRIVATE)
        val trackId = prefs.getString("lastTrackId", null) ?: return
        val index = tracks.indexOfFirst { it.id == trackId }
        if (index < 0) return
        val items = tracks.map { track ->
            MediaItem.Builder().setMediaId(track.id).setUri(track.uri)
                .setMediaMetadata(MediaMetadata.Builder().setTitle(track.title).setArtist(track.artist).build()).build()
        }
        player.setMediaItems(items, index, prefs.getLong("lastPosition", 0L))
        player.prepare()
    }

    override fun onDestroy() {
        controllerFuture?.let { MediaController.releaseFuture(it) }
        super.onDestroy()
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun SonoraApp(
    player: Player,
    apiClient: SonoraApiClient,
    loadTracks: () -> List<Track>,
    saveTracks: (List<Track>) -> Unit,
    loadFavorites: () -> Set<String>,
    saveFavorites: (Set<String>) -> Unit,
    loadPlaylists: () -> List<LocalPlaylist>,
    savePlaylists: (List<LocalPlaylist>) -> Unit,
    trackMetadata: (String) -> Pair<String, String>,
    persistUri: (Uri) -> Unit
) {
    var tracks by remember { mutableStateOf(loadTracks()) }
    var selectedTab by remember { mutableStateOf("Home") }
    var currentTrack by remember { mutableStateOf<Track?>(null) }
    var isPlaying by remember { mutableStateOf(false) }
    var query by remember { mutableStateOf("") }
    var showNowPlaying by remember { mutableStateOf(false) }
    var showAccount by remember { mutableStateOf(false) }
    var favorites by remember { mutableStateOf(loadFavorites()) }
    var playlists by remember { mutableStateOf(loadPlaylists()) }
    val latestTracks by rememberUpdatedState(tracks)

    DisposableEffect(player) {
        currentTrack = latestTracks.firstOrNull { it.id == player.currentMediaItem?.mediaId }
        isPlaying = player.isPlaying
        val listener = object : Player.Listener {
            override fun onIsPlayingChanged(playing: Boolean) { isPlaying = playing }
            override fun onMediaItemTransition(mediaItem: MediaItem?, reason: Int) {
                currentTrack = latestTracks.firstOrNull { it.id == mediaItem?.mediaId }
            }
        }
        player.addListener(listener)
        onDispose { player.removeListener(listener) }
    }

    val picker = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        if (uri != null) {
            runCatching { persistUri(uri) }
            val metadata = trackMetadata(uri.toString())
            val track = Track(uri.toString(), metadata.first, metadata.second, uri.toString())
            val updatedTracks = if (tracks.none { it.uri == track.uri }) tracks + track else tracks
            if (updatedTracks != tracks) {
                tracks = updatedTracks
                saveTracks(updatedTracks)
            }
            playTrack(track, updatedTracks, player) { currentTrack = it }
        }
    }

    MaterialTheme(colorScheme = darkColorScheme(
        background = Ink, surface = Surface1, primary = Blue,
        onBackground = White, onSurface = White, secondary = Muted
    )) {
        Scaffold(
            containerColor = Ink,
            bottomBar = {
                NavigationBar(containerColor = Surface1, contentColor = White) {
                    listOf("Home", "Search", "Library").forEach { tab ->
                        NavigationBarItem(
                            selected = selectedTab == tab,
                            onClick = { selectedTab = tab },
                            icon = {
                                Icon(when (tab) {
                                    "Home" -> Icons.Default.Home
                                    "Search" -> Icons.Default.Search
                                    else -> Icons.Default.LibraryMusic
                                }, contentDescription = tab)
                            },
                            label = { Text(tab) },
                            colors = NavigationBarItemDefaults.colors(
                                selectedIconColor = Blue, selectedTextColor = Blue,
                                indicatorColor = Surface2, unselectedTextColor = Muted
                            )
                        )
                    }
                }
            }
        ) { padding ->
            Column(Modifier.fillMaxSize().padding(padding)) {
                when (selectedTab) {
                    "Home" -> HomeScreen(tracks, isPlaying, { picker.launch(arrayOf("audio/*")) },
                        { playTrack(it, tracks, player) { currentTrack = it } }, { selectedTab = "Library" }, { showAccount = true })
                    "Search" -> SearchScreen(query, { query = it },
                        tracks.filter { it.title.contains(query, true) || it.artist.contains(query, true) },
                        { playTrack(it, tracks, player) { currentTrack = it } })
                    else -> LibraryScreen(
                        tracks, favorites, { picker.launch(arrayOf("audio/*")) },
                        { track, queue -> playTrack(track, queue, player) { currentTrack = it } },
                        { id -> favorites = if (id in favorites) favorites - id else favorites + id; saveFavorites(favorites) },
                        playlists,
                        { name ->
                            val clean = name.trim()
                            if (clean.isNotEmpty() && playlists.none { it.name.equals(clean, true) }) {
                                playlists = playlists + LocalPlaylist(java.util.UUID.randomUUID().toString(), clean, emptyList())
                                savePlaylists(playlists)
                            }
                        },
                        { pid, tid -> playlists = playlists.map { if (it.id == pid && tid !in it.trackIds) it.copy(trackIds = it.trackIds + tid) else it }; savePlaylists(playlists) },
                        { pid, tid -> playlists = playlists.map { if (it.id == pid) it.copy(trackIds = it.trackIds - tid) else it }; savePlaylists(playlists) },
                        { pid -> playlists = playlists.filterNot { it.id == pid }; savePlaylists(playlists) },
                        { pid, newName ->
                            val clean = newName.trim()
                            if (clean.isNotEmpty() && playlists.none { it.id != pid && it.name.equals(clean, true) }) {
                                playlists = playlists.map { if (it.id == pid) it.copy(name = clean) else it }
                                savePlaylists(playlists)
                            }
                        }
                    )
                }
                currentTrack?.let { track ->
                    MiniPlayer(track, isPlaying, player,
                        { if (player.isPlaying) player.pause() else player.play() },
                        { if (player.hasNextMediaItem()) player.seekToNextMediaItem() },
                        { showNowPlaying = true })
                }
            }
            if (showAccount) {
                AccountDialog(apiClient, onDismiss = { showAccount = false })
            }
            if (showNowPlaying) {
                currentTrack?.let { track ->
                    ModalBottomSheet(onDismissRequest = { showNowPlaying = false }, containerColor = Surface1) {
                        NowPlayingSheet(track, player, isPlaying,
                            { if (player.isPlaying) player.pause() else player.play() },
                            { if (player.hasPreviousMediaItem()) player.seekToPreviousMediaItem() },
                            { if (player.hasNextMediaItem()) player.seekToNextMediaItem() })
                    }
                }
            }
        }
    }
}

private fun playTrack(track: Track, queue: List<Track>, player: Player, onCurrent: (Track) -> Unit) {
    onCurrent(track)
    val startIndex = queue.indexOfFirst { it.id == track.id }.coerceAtLeast(0)
    val items = queue.map { item -> MediaItem.Builder().setMediaId(item.id).setUri(item.uri).setMediaMetadata(MediaMetadata.Builder().setTitle(item.title).setArtist(item.artist).build()).build() }
    player.setMediaItems(items, startIndex, C.TIME_UNSET)
    player.prepare()
    player.play()
}

@Composable
private fun HomeScreen(
    tracks: List<Track>, playing: Boolean, onImport: () -> Unit,
    onPlay: (Track) -> Unit, onLibrary: () -> Unit, onAccount: () -> Unit
) {
    LazyColumn(
        Modifier.fillMaxSize(),
        contentPadding = PaddingValues(20.dp),
        verticalArrangement = Arrangement.spacedBy(20.dp)
    ) {
        item {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Column(Modifier.weight(1f)) {
                    Text("SONORA", color = Blue, fontSize = 13.sp, fontWeight = FontWeight.Bold, letterSpacing = 3.sp)
                    Text("Your sound, your space.", color = White, fontSize = 25.sp, fontWeight = FontWeight.Bold)
                }
                IconButton(onClick = onAccount, modifier = Modifier.size(44.dp).background(Surface2, CircleShape)) {
                    Icon(Icons.Default.AccountCircle, contentDescription = "Account", tint = Blue, modifier = Modifier.size(26.dp))
                }
            }
        }
        item {
            Box(
                Modifier.fillMaxWidth().background(
                    Brush.linearGradient(listOf(Color(0xFF173D72), Surface1, Surface2)),
                    RoundedCornerShape(24.dp)
                ).padding(20.dp)
            ) {
                Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Text("MAKE IT YOURS", color = Color(0xFF9CC8FF), fontSize = 11.sp, fontWeight = FontWeight.Bold, letterSpacing = 2.sp)
                    Text("Your library.\nNo noise.", color = White, fontSize = 27.sp, lineHeight = 31.sp, fontWeight = FontWeight.Bold)
                    Text("Import audio from your device and build your own listening space.", color = Color(0xFFD0D9E8), fontSize = 13.sp)
                    Button(onClick = onImport, colors = ButtonDefaults.buttonColors(containerColor = Blue)) {
                        Icon(Icons.Default.Add, null)
                        Spacer(Modifier.width(6.dp))
                        Text("Add music")
                    }
                }
            }
        }
        item { Row(verticalAlignment = Alignment.CenterVertically) {
            Text("Recently added", color = White, fontSize = 19.sp, fontWeight = FontWeight.Bold, modifier = Modifier.weight(1f))
            Text("VIEW LIBRARY", color = Blue, fontSize = 10.sp, fontWeight = FontWeight.Bold, modifier = Modifier.clickable { onLibrary() })
        } }
        if (tracks.isEmpty()) item { EmptyState("Your library is quiet.", "Add audio files from your device to start listening.") }
        else items(tracks.takeLast(8).reversed(), key = { it.id }) { TrackRow(it) { onPlay(it) } }
        item { Text("Local audio player. Licensed streaming requires an approved music-provider integration.", color = Muted, fontSize = 11.sp) }
    }
}

@Composable
private fun SearchScreen(query: String, onQuery: (String) -> Unit, tracks: List<Track>, onPlay: (Track) -> Unit) {
    Column(Modifier.fillMaxSize().padding(20.dp)) {
        Text("Search", color = White, fontSize = 28.sp, fontWeight = FontWeight.Bold)
        Spacer(Modifier.height(16.dp))
        OutlinedTextField(
            value = query, onValueChange = onQuery, modifier = Modifier.fillMaxWidth(),
            placeholder = { Text("Songs in your library", color = Muted) },
            leadingIcon = { Icon(Icons.Default.Search, null, tint = Muted) },
            singleLine = true, shape = RoundedCornerShape(16.dp),
            colors = OutlinedTextFieldDefaults.colors(
                focusedBorderColor = Blue, unfocusedBorderColor = Surface2,
                focusedTextColor = White, unfocusedTextColor = White,
                cursorColor = Blue, focusedContainerColor = Surface1, unfocusedContainerColor = Surface1
            )
        )
        Spacer(Modifier.height(18.dp))
        if (tracks.isEmpty()) EmptyState("No matches", "Try another title or add audio to your library.")
        else LazyColumn(verticalArrangement = Arrangement.spacedBy(6.dp)) {
            items(tracks, key = { it.id }) { TrackRow(it) { onPlay(it) } }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun LibraryScreen(
    tracks: List<Track>,
    favorites: Set<String>,
    onImport: () -> Unit,
    onPlay: (Track, List<Track>) -> Unit,
    onFavorite: (String) -> Unit,
    playlists: List<LocalPlaylist>,
    onCreatePlaylist: (String) -> Unit,
    onAddToPlaylist: (String, String) -> Unit,
    onRemoveFromPlaylist: (String, String) -> Unit,
    onDeletePlaylist: (String) -> Unit,
    onRenamePlaylist: (String, String) -> Unit
) {
    var showCreate by remember { mutableStateOf(false) }
    var name by remember { mutableStateOf("") }
    var selectedId by remember { mutableStateOf<String?>(null) }
    var addingTrack by remember { mutableStateOf<Track?>(null) }
    var showRename by remember { mutableStateOf(false) }
    var renameName by remember { mutableStateOf("") }
    val selected = playlists.firstOrNull { it.id == selectedId }

    Column(Modifier.fillMaxSize().padding(20.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text("Your Library", color = White, fontSize = 27.sp, fontWeight = FontWeight.Bold, modifier = Modifier.weight(1f))
            IconButton(onClick = onImport) { Icon(Icons.Default.Add, "Import music", tint = Blue) }
        }
        Text("${tracks.size} tracks  •  ${playlists.size} playlists", color = Muted, fontSize = 13.sp)
        Spacer(Modifier.height(12.dp))
        if (selected != null) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                IconButton(onClick = { selectedId = null }) { Icon(Icons.Default.ArrowBack, "Back", tint = White) }
                Column(Modifier.weight(1f)) {
                    Text(selected.name, color = White, fontSize = 20.sp, fontWeight = FontWeight.Bold)
                    Text("${selected.trackIds.size} tracks", color = Muted, fontSize = 12.sp)
                }
                IconButton(onClick = { renameName = selected.name; showRename = true }) {
                    Icon(Icons.Default.Edit, "Rename playlist", tint = Muted)
                }
                IconButton(onClick = { onDeletePlaylist(selected.id); selectedId = null }) {
                    Icon(Icons.Default.DeleteOutline, "Delete playlist", tint = Muted)
                }
            }
            val members = selected.trackIds.mapNotNull { id -> tracks.firstOrNull { it.id == id } }
            if (members.isEmpty()) EmptyState("Playlist is empty", "Add songs from All songs.")
            else LazyColumn(verticalArrangement = Arrangement.spacedBy(5.dp)) {
                items(members, key = { it.id }) { track ->
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Box(Modifier.weight(1f)) { TrackRow(track) { onPlay(track, members) } }
                        IconButton(onClick = { onRemoveFromPlaylist(selected.id, track.id) }) {
                            Icon(Icons.Default.RemoveCircleOutline, "Remove", tint = Muted)
                        }
                    }
                }
            }
        } else {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text("Playlists", color = White, fontSize = 18.sp, fontWeight = FontWeight.Bold, modifier = Modifier.weight(1f))
                TextButton(onClick = { showCreate = true }) { Icon(Icons.Default.Add, null); Text("Create") }
            }
            if (playlists.isEmpty()) Text("Your playlists will appear here.", color = Muted, fontSize = 12.sp)
            else LazyColumn(Modifier.heightIn(max = 180.dp), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                items(playlists, key = { it.id }) { playlist ->
                    Row(Modifier.fillMaxWidth().clickable { selectedId = playlist.id }.padding(vertical = 7.dp), verticalAlignment = Alignment.CenterVertically) {
                        Box(Modifier.size(42.dp).background(Surface2, RoundedCornerShape(10.dp)), Alignment.Center) {
                            Icon(Icons.Default.QueueMusic, null, tint = Blue)
                        }
                        Spacer(Modifier.width(10.dp))
                        Column(Modifier.weight(1f)) {
                            Text(playlist.name, color = White, fontWeight = FontWeight.SemiBold)
                            Text("${playlist.trackIds.size} tracks", color = Muted, fontSize = 12.sp)
                        }
                        Icon(Icons.Default.ChevronRight, null, tint = Muted)
                    }
                }
            }
            Spacer(Modifier.height(8.dp))
            Text("All songs", color = White, fontSize = 18.sp, fontWeight = FontWeight.Bold)
            if (tracks.isEmpty()) EmptyState("Nothing here yet", "Tap + to import audio from your device.")
            else LazyColumn(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                items(tracks, key = { it.id }) { track ->
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Box(Modifier.weight(1f)) { TrackRow(track) { onPlay(track, tracks) } }
                        IconButton(onClick = { addingTrack = track }) {
                            Icon(Icons.Default.PlaylistAdd, "Add to playlist", tint = Blue)
                        }
                        IconButton(onClick = { onFavorite(track.id) }) {
                            Icon(if (track.id in favorites) Icons.Default.Favorite else Icons.Default.FavoriteBorder,
                                "Favorite", tint = if (track.id in favorites) Blue else Muted)
                        }
                    }
                }
            }
        }
    }

    if (showCreate) {
        AlertDialog(
            onDismissRequest = { showCreate = false; name = "" },
            title = { Text("New playlist") },
            text = { OutlinedTextField(value = name, onValueChange = { name = it }, label = { Text("Playlist name") }, singleLine = true) },
            confirmButton = {
                TextButton(onClick = { onCreatePlaylist(name); name = ""; showCreate = false }) { Text("Create") }
            },
            dismissButton = { TextButton(onClick = { showCreate = false; name = "" }) { Text("Cancel") } }
        )
    }
    if (showRename && selected != null) {
        AlertDialog(
            onDismissRequest = { showRename = false },
            title = { Text("Rename playlist") },
            text = { OutlinedTextField(value = renameName, onValueChange = { renameName = it }, label = { Text("Playlist name") }, singleLine = true) },
            confirmButton = { TextButton(onClick = { onRenamePlaylist(selected.id, renameName); showRename = false }) { Text("Save") } },
            dismissButton = { TextButton(onClick = { showRename = false }) { Text("Cancel") } }
        )
    }
    if (addingTrack != null) {
        AlertDialog(
            onDismissRequest = { addingTrack = null },
            title = { Text("Add to playlist") },
            text = {
                if (playlists.isEmpty()) Text("Create a playlist first.")
                else Column {
                    playlists.forEach { playlist ->
                        TextButton(onClick = { onAddToPlaylist(playlist.id, addingTrack!!.id); addingTrack = null }) {
                            Text(playlist.name)
                        }
                    }
                }
            },
            confirmButton = { TextButton(onClick = { addingTrack = null }) { Text("Close") } }
        )
    }
}

@Composable
private fun TrackArtwork(track: Track, size: androidx.compose.ui.unit.Dp, radius: androidx.compose.ui.unit.Dp) {
    val context = LocalContext.current
    val artwork by produceState<Bitmap?>(initialValue = null, key1 = track.uri) {
        value = withContext(Dispatchers.IO) {
            val retriever = MediaMetadataRetriever()
            try {
                retriever.setDataSource(context, Uri.parse(track.uri))
                retriever.embeddedPicture?.let { bytes ->
                    BitmapFactory.decodeByteArray(bytes, 0, bytes.size)
                }
            } catch (_: Exception) {
                null
            } finally {
                runCatching { retriever.release() }
            }
        }
    }
    Box(
        Modifier.size(size).clip(RoundedCornerShape(radius))
            .background(Brush.linearGradient(listOf(Color(0xFF244C80), Surface2))),
        contentAlignment = Alignment.Center
    ) {
        if (artwork != null) {
            Image(bitmap = artwork!!.asImageBitmap(), contentDescription = "Album artwork",
                modifier = Modifier.fillMaxSize().clip(RoundedCornerShape(radius)))
        } else {
            Icon(Icons.Default.MusicNote, null, tint = Color(0xFFB7D7FF), modifier = Modifier.size(size * 0.48f))
        }
    }
}

@Composable
private fun TrackRow(track: Track, onClick: () -> Unit) {
    Row(Modifier.fillMaxWidth().clickable { onClick() }.padding(vertical = 7.dp), verticalAlignment = Alignment.CenterVertically) {
        TrackArtwork(track, 48.dp, 12.dp)
        Spacer(Modifier.width(12.dp))
        Column(Modifier.weight(1f)) {
            Text(track.title, color = White, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Text(track.artist, color = Muted, fontSize = 12.sp)
        }
        Icon(Icons.Default.PlayCircleOutline, null, tint = Muted, modifier = Modifier.size(24.dp))
    }
}

@Composable
private fun MiniPlayer(track: Track, playing: Boolean, player: Player, onToggle: () -> Unit, onNext: () -> Unit, onExpand: () -> Unit) {
    Row(
        Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 8.dp)
            .background(Surface2, RoundedCornerShape(16.dp)).clickable { onExpand() }.padding(horizontal = 12.dp, vertical = 9.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Box(Modifier.size(38.dp).background(Color(0xFF244C80), RoundedCornerShape(9.dp)), Alignment.Center) {
            Icon(Icons.Default.MusicNote, null, tint = Color(0xFFB7D7FF))
        }
        Spacer(Modifier.width(10.dp))
        Column(Modifier.weight(1f)) {
            Text(track.title, color = White, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis, fontSize = 13.sp)
            Text(track.artist, color = Muted, fontSize = 11.sp)
        }
        IconButton(onClick = { player.shuffleModeEnabled = !player.shuffleModeEnabled }) { Icon(Icons.Default.Shuffle, "Shuffle", tint = if (player.shuffleModeEnabled) Blue else Muted) }
        IconButton(onClick = { player.repeatMode = when (player.repeatMode) { Player.REPEAT_MODE_OFF -> Player.REPEAT_MODE_ALL; Player.REPEAT_MODE_ALL -> Player.REPEAT_MODE_ONE; else -> Player.REPEAT_MODE_OFF } }) { Icon(if (player.repeatMode == Player.REPEAT_MODE_ONE) Icons.Default.RepeatOne else Icons.Default.Repeat, "Repeat mode", tint = if (player.repeatMode == Player.REPEAT_MODE_OFF) Muted else Blue) }
        IconButton(onClick = onToggle) { Icon(if (playing) Icons.Default.Pause else Icons.Default.PlayArrow, "Play or pause", tint = White) }
        IconButton(onClick = onNext) { Icon(Icons.Default.SkipNext, "Next", tint = White) }
    }
}

@Composable
private fun NowPlayingSheet(
    track: Track,
    player: Player,
    playing: Boolean,
    onToggle: () -> Unit,
    onPrevious: () -> Unit,
    onNext: () -> Unit
) {
    var position by remember(track.id) { mutableLongStateOf(player.currentPosition.coerceAtLeast(0L)) }
    var duration by remember(track.id) { mutableLongStateOf(player.duration.coerceAtLeast(0L)) }
    var isSeeking by remember(track.id) { mutableStateOf(false) }
    LaunchedEffect(player, track.id) {
        while (true) {
            if (!isSeeking) position = player.currentPosition.coerceAtLeast(0L)
            duration = player.duration.coerceAtLeast(0L)
            delay(400)
        }
    }
    Column(Modifier.fillMaxWidth().padding(horizontal = 24.dp, vertical = 28.dp), horizontalAlignment = Alignment.CenterHorizontally) {
        TrackArtwork(track, 220.dp, 28.dp)
        Spacer(Modifier.height(28.dp))
        Text(track.title, color = White, fontSize = 22.sp, fontWeight = FontWeight.Bold, maxLines = 1, overflow = TextOverflow.Ellipsis)
        Text(track.artist, color = Muted, fontSize = 14.sp)
        Spacer(Modifier.height(24.dp))
        Slider(
            value = if (duration > 0L) (position.toFloat() / duration).coerceIn(0f, 1f) else 0f,
            onValueChange = { value -> if (duration > 0L) { isSeeking = true; position = (value * duration).toLong(); player.seekTo(position) } },
            onValueChangeFinished = { isSeeking = false },
            enabled = duration > 0L,
            colors = SliderDefaults.colors(thumbColor = Blue, activeTrackColor = Blue)
        )
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
            Text(formatTime(position), color = Muted, fontSize = 11.sp)
            Text(formatTime(duration), color = Muted, fontSize = 11.sp)
        }
        Spacer(Modifier.height(12.dp))
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(24.dp)) {
            IconButton(onClick = onPrevious) { Icon(Icons.Default.SkipPrevious, "Previous", tint = White, modifier = Modifier.size(32.dp)) }
            FilledIconButton(onClick = onToggle, modifier = Modifier.size(64.dp), colors = IconButtonDefaults.filledIconButtonColors(containerColor = Blue)) {
                Icon(if (playing) Icons.Default.Pause else Icons.Default.PlayArrow, "Play or pause", modifier = Modifier.size(34.dp))
            }
            IconButton(onClick = onNext) { Icon(Icons.Default.SkipNext, "Next", tint = White, modifier = Modifier.size(32.dp)) }
        }
        Spacer(Modifier.height(28.dp))
    }
}

private fun formatTime(milliseconds: Long): String {
    val totalSeconds = milliseconds / 1000
    return "${totalSeconds / 60}:${(totalSeconds % 60).toString().padStart(2, '0')}"
}

@Composable
private fun EmptyState(title: String, subtitle: String) {
    Column(Modifier.fillMaxWidth().padding(vertical = 38.dp), horizontalAlignment = Alignment.CenterHorizontally) {
        Icon(Icons.Default.LibraryMusic, null, tint = Blue, modifier = Modifier.size(38.dp))
        Spacer(Modifier.height(12.dp))
        Text(title, color = White, fontWeight = FontWeight.Bold)
        Spacer(Modifier.height(4.dp))
        Text(subtitle, color = Muted, fontSize = 12.sp)
    }
}


@Composable
private fun AccountDialog(api: SonoraApiClient, onDismiss: () -> Unit) {
    var endpoint by remember { mutableStateOf(api.baseUrl()) }
    var name by remember { mutableStateOf("") }
    var email by remember { mutableStateOf("") }
    var password by remember { mutableStateOf("") }
    var isRegister by remember { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    var signedInAs by remember { mutableStateOf<String?>(null) }
    var message by remember { mutableStateOf("Connect to the SONORA account service. Cloud library sync is not connected yet.") }
    val scope = rememberCoroutineScope()

    LaunchedEffect(api) {
        runCatching { api.checkSession() }.onSuccess {
            signedInAs = it
            message = "Your account is connected."
        }
    }

    AlertDialog(
        onDismissRequest = onDismiss,
        containerColor = Surface1,
        title = {
            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Text("SONORA ACCOUNT", color = Blue, fontSize = 11.sp, fontWeight = FontWeight.Bold, letterSpacing = 2.sp)
                Text(if (signedInAs == null) "Connect your account" else "Account connected", color = White, fontSize = 21.sp)
            }
        },
        text = {
            Column(modifier = Modifier.fillMaxWidth().heightIn(max = 480.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                OutlinedTextField(value = endpoint, onValueChange = { endpoint = it }, label = { Text("API server URL") }, singleLine = true, modifier = Modifier.fillMaxWidth())
                if (signedInAs == null) {
                    if (isRegister) OutlinedTextField(value = name, onValueChange = { name = it }, label = { Text("Name") }, singleLine = true, modifier = Modifier.fillMaxWidth())
                    OutlinedTextField(value = email, onValueChange = { email = it }, label = { Text("Email") }, singleLine = true, modifier = Modifier.fillMaxWidth())
                    OutlinedTextField(value = password, onValueChange = { password = it }, label = { Text("Password (minimum 12 characters)") }, visualTransformation = PasswordVisualTransformation(), singleLine = true, modifier = Modifier.fillMaxWidth())
                    TextButton(onClick = { isRegister = !isRegister; message = if (isRegister) "Create a new account." else "Sign in to your existing account." }) {
                        Text(if (isRegister) "Already have an account? Sign in" else "New to SONORA? Create account", color = Blue)
                    }
                } else {
                    Text("Signed in as $signedInAs", color = White)
                }
                Text(message, color = Muted, fontSize = 12.sp)
            }
        },
        confirmButton = {
            if (signedInAs == null) {
                Button(enabled = !busy && endpoint.isNotBlank() && email.isNotBlank() && password.length >= 12 && (!isRegister || name.isNotBlank()),
                    onClick = {
                        busy = true
                        api.saveBaseUrl(endpoint)
                        scope.launch {
                            runCatching { if (isRegister) api.signUp(name, email, password) else api.signIn(email, password) }
                                .onSuccess { signedInAs = it; password = ""; message = "Account connected. Local music remains on this device; cloud sync is a separate upcoming step." }
                                .onFailure { message = it.message ?: "Could not connect to SONORA API." }
                            busy = false
                        }
                    }, colors = ButtonDefaults.buttonColors(containerColor = Blue)) {
                    Text(if (busy) "Connecting..." else if (isRegister) "Create account" else "Sign in")
                }
            } else {
                TextButton(enabled = !busy, onClick = {
                    busy = true
                    scope.launch { api.signOut(); signedInAs = null; message = "You have signed out."; busy = false }
                }) { Text("Sign out", color = Blue) }
            }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text("Close", color = Muted) } }
    )
}
