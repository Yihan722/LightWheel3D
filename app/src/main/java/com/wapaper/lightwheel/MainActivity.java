package com.wapaper.lightwheel;

import android.app.Activity;
import android.content.ContentValues;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.res.Configuration;
import android.database.Cursor;
import android.graphics.Color;
import android.net.Uri;
import android.os.Bundle;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;
import android.util.Base64;
import android.provider.DocumentsContract;
import android.provider.OpenableColumns;
import android.view.View;
import android.webkit.JavascriptInterface;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.ByteArrayInputStream;
import java.io.FileNotFoundException;
import java.io.IOException;
import java.io.File;
import java.io.FileOutputStream;
import java.io.FileInputStream;
import java.io.OutputStream;
import java.io.InputStream;
import java.net.URLConnection;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.nio.file.Files;
import java.nio.file.StandardCopyOption;

public final class MainActivity extends Activity {
    private static final String HOST = "appassets.androidplatform.net";
    private static final String PREFERENCES = "saved_model_history_v1";
    private static final String HISTORY = "models";
    private static final int REQUEST_OPEN = 5001;
    private static final int REQUEST_FOLDER = 5002;
    private WebView webView;
    private String relinkingId;
    private String folderForId;
    private final Object historyLock = new Object();
    // A SAF query can open a file descriptor over a remote DocumentsProvider.
    // Cache these checks across UI refreshes; explicit refresh/onResume probes
    // the true status again.
    private final java.util.concurrent.ConcurrentHashMap<String, Boolean> readableCache =
        new java.util.concurrent.ConcurrentHashMap<>();
    private boolean webReady = false;

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().setStatusBarColor(Color.rgb(14, 17, 24));
        getWindow().setNavigationBarColor(Color.rgb(14, 17, 24));
        getWindow().getDecorView().setSystemUiVisibility(
              View.SYSTEM_UI_FLAG_LAYOUT_STABLE | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
            | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION | View.SYSTEM_UI_FLAG_FULLSCREEN
            | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY);

        webView = new WebView(this);
        webView.setBackgroundColor(Color.rgb(12, 16, 22));
        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setJavaScriptCanOpenWindowsAutomatically(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setCacheMode(WebSettings.LOAD_DEFAULT);
        webView.addJavascriptInterface(new NativeBridge(), "Native");
        webView.setWebChromeClient(new WebChromeClient() {
            @Override public boolean onConsoleMessage(android.webkit.ConsoleMessage msg) {
                android.util.Log.i("LightWheel3D", msg.message() + " @" + msg.lineNumber());
                return true;
            }
        });
        webView.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri u = request.getUrl();
                return !"https".equals(u.getScheme()) || !HOST.equals(u.getHost());
            }
            @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                return handleLocalRequest(request.getUrl());
            }
        });
        setContentView(webView);
        webView.loadUrl("https://" + HOST + "/assets/index.html");
    }

    @Override protected void onResume() {
        super.onResume();
        if (webReady) sendJs("window.refreshLibrary && window.refreshLibrary(true)");
    }

    @Override public void onConfigurationChanged(Configuration newConfig) {
        super.onConfigurationChanged(newConfig);
    }

    @Override public void onBackPressed() {
        // The viewer is a single-page app. Android back minimizes it.
        moveTaskToBack(true);
    }

    @Override protected void onDestroy() {
        if (webView != null) {
            webView.removeJavascriptInterface("Native");
            webView.destroy();
            webView = null;
        }
        super.onDestroy();
    }

    private void sendJs(String body) {
        runOnUiThread(() -> {
            if (webView != null) webView.evaluateJavascript("try { " + body + "; } catch(e) {console.error(e)}", null);
        });
    }

    // SAF document identity, not display name: distinct files can have the same name.
    // Reopening the same document must reuse its saved history entry.
    private String documentIdentity(String rawUri) {
        if (rawUri == null || rawUri.isEmpty()) return "";
        try {
            Uri uri = Uri.parse(rawUri);
            if (DocumentsContract.isDocumentUri(this, uri)) {
                return "document:" + uri.getAuthority() + ":" + DocumentsContract.getDocumentId(uri);
            }
            return "uri:" + uri.normalizeScheme().toString();
        } catch (Exception ignored) {
            return "uri:" + rawUri;
        }
    }

    // Also migrate duplicate entries created by older versions, retaining the
    // latest record and an earlier texture-folder selection if needed.
    private JSONArray uniqueHistory(JSONArray raw) {
        java.util.LinkedHashMap<String, JSONObject> unique = new java.util.LinkedHashMap<>();
        for (int i = 0; i < raw.length(); i++) {
            JSONObject entry = raw.optJSONObject(i);
            if (entry == null) continue;
            String key = documentIdentity(entry.optString("uri", ""));
            if (key.isEmpty()) key = "id:" + entry.optString("id", String.valueOf(i));
            JSONObject previous = unique.remove(key);
            if (previous != null && entry.optString("folderUri", "").isEmpty()) {
                String folder = previous.optString("folderUri", "");
                if (!folder.isEmpty()) {
                    try {
                        entry.put("folderUri", folder);
                        entry.put("folderPath", previous.optString("folderPath", ""));
                    } catch (JSONException ignored) {}
                }
            }
            unique.put(key, entry);
        }
        JSONArray result = new JSONArray();
        for (JSONObject entry : unique.values()) result.put(entry);
        return result;
    }

    private JSONArray storedHistory() {
        String saved = getSharedPreferences(PREFERENCES, MODE_PRIVATE).getString(HISTORY, "[]");
        try {
            JSONArray raw = new JSONArray(saved);
            JSONArray normalized = uniqueHistory(raw);
            if (normalized.length() != raw.length()) persistHistory(normalized);
            return normalized;
        } catch (Exception ignored) { return new JSONArray(); }
    }

    private void persistHistory(JSONArray history) {
        getSharedPreferences(PREFERENCES, MODE_PRIVATE).edit().putString(HISTORY, history.toString()).apply();
    }

    private String findKnownIdForUri(String rawUri) {
        String identity = documentIdentity(rawUri);
        if (identity.isEmpty()) return null;
        synchronized (historyLock) {
            JSONArray history = storedHistory();
            for (int i = 0; i < history.length(); i++) {
                JSONObject entry = history.optJSONObject(i);
                if (entry != null && identity.equals(documentIdentity(entry.optString("uri", "")))) {
                    return entry.optString("id");
                }
            }
        }
        return null;
    }

    private JSONObject findEntry(String id) {
        synchronized (historyLock) {
            JSONArray arr = storedHistory();
            for (int i = 0; i < arr.length(); i++) {
                JSONObject entry = arr.optJSONObject(i);
                if (entry != null && id.equals(entry.optString("id"))) return entry;
            }
            return null;
        }
    }

    private void putEntry(JSONObject updated) {
        synchronized (historyLock) {
            JSONArray arr = storedHistory();
            JSONArray next = new JSONArray();
            String id = updated.optString("id", "");
            String identity = documentIdentity(updated.optString("uri", ""));
            for (int i = 0; i < arr.length(); i++) {
                JSONObject entry = arr.optJSONObject(i);
                if (entry == null || id.equals(entry.optString("id", ""))) continue;
                // Relinking to a file already present also must not create a second card.
                if (!identity.isEmpty() && identity.equals(documentIdentity(entry.optString("uri", "")))) {
                    if (updated.optString("folderUri", "").isEmpty() && !entry.optString("folderUri", "").isEmpty()) {
                        try {
                            updated.put("folderUri", entry.optString("folderUri"));
                            updated.put("folderPath", entry.optString("folderPath", ""));
                        } catch (JSONException ignored) {}
                    }
                    continue;
                }
                next.put(entry);
            }
            next.put(updated); // Move the reused entry to the top of Recent Models.
            persistHistory(next);
        }
    }

    private void removeEntry(String id) {
        synchronized (historyLock) {
            JSONArray arr = storedHistory();
            JSONArray next = new JSONArray();
            for (int i = 0; i < arr.length(); i++) {
                JSONObject entry = arr.optJSONObject(i);
                if (entry != null && !id.equals(entry.optString("id"))) next.put(entry);
            }
            persistHistory(next);
            readableCache.remove(id);
            File thumbnail = thumbnailFile(id);
            if (thumbnail != null && thumbnail.exists()) thumbnail.delete();
        }
    }

    // Previews are cached as small private JPEG files, not in SharedPreferences.
    private File thumbnailFile(String id) {
        if (id == null || !id.matches("[A-Za-z0-9_-]{1,80}")) return null;
        return new File(new File(getFilesDir(), "model_thumbnails"), id + ".jpg");
    }

    private void writeThumbnail(String id, String jpegDataUrl) {
        if (id == null || jpegDataUrl == null || findEntry(id) == null) return;
        final String prefix = "data:image/jpeg;base64,";
        if (!jpegDataUrl.startsWith(prefix) || jpegDataUrl.length() > 350000) return;
        File destination = thumbnailFile(id);
        if (destination == null) return;
        File temp = new File(destination.getParentFile(), id + ".tmp");
        try {
            byte[] jpeg = Base64.decode(jpegDataUrl.substring(prefix.length()), Base64.DEFAULT);
            if (jpeg.length < 100 || jpeg.length > 250000
                || (jpeg[0] & 0xff) != 0xff || (jpeg[1] & 0xff) != 0xd8) return;
            if (!destination.getParentFile().exists() && !destination.getParentFile().mkdirs()) {
                throw new IOException("Cannot create thumbnail cache");
            }
            try (FileOutputStream out = new FileOutputStream(temp)) {
                out.write(jpeg);
            }
            Files.move(temp.toPath(), destination.toPath(), StandardCopyOption.REPLACE_EXISTING);
            sendJs("window.nativeThumbnailSaved && window.nativeThumbnailSaved(" + JSONObject.quote(id) + ")");
        } catch (Exception e) {
            android.util.Log.w("LightWheel3D", "Could not save thumbnail " + id, e);
        } finally {
            if (temp.exists()) temp.delete();
        }
    }

    private String displayName(Uri uri) {
        try (Cursor c = getContentResolver().query(uri, new String[]{OpenableColumns.DISPLAY_NAME}, null, null, null)) {
            if (c != null && c.moveToFirst()) return c.getString(0);
        } catch (Exception ignored) {}
        String s = uri.getLastPathSegment();
        return s == null ? "unknown" : s;
    }

    private long fileSize(Uri uri) {
        try (Cursor c = getContentResolver().query(uri, new String[]{OpenableColumns.SIZE}, null, null, null)) {
            if (c != null && c.moveToFirst() && !c.isNull(0)) return c.getLong(0);
        } catch (Exception ignored) {}
        return -1;
    }

    private boolean readable(Uri uri) {
        try (android.os.ParcelFileDescriptor fd = getContentResolver().openFileDescriptor(uri, "r")) {
            return fd != null;
        } catch (Exception e) { return false; }
    }

    private String pathLabel(Uri uri) {
        try { return DocumentsContract.getDocumentId(uri); }
        catch (Exception ignored) { return uri.toString(); }
    }

    private void requestFile(String targetId) {
        relinkingId = targetId;
        Intent i = new Intent(Intent.ACTION_OPEN_DOCUMENT);
        i.addCategory(Intent.CATEGORY_OPENABLE);
        i.setType("*/*");
        i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION);
        if (targetId != null) {
            JSONObject old = findEntry(targetId);
            if (old != null) {
                try { i.putExtra(DocumentsContract.EXTRA_INITIAL_URI, Uri.parse(old.optString("uri"))); }
                catch (Exception ignored) {}
            }
        }
        try { startActivityForResult(i, REQUEST_OPEN); }
        catch (ActivityNotFoundException e) { Toast.makeText(this, "파일 선택기를 열 수 없습니다", Toast.LENGTH_LONG).show(); }
    }

    private void requestFolder(String id) {
        if (findEntry(id) == null) return;
        folderForId = id;
        Intent i = new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE);
        i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION);
        try { startActivityForResult(i, REQUEST_FOLDER); }
        catch (ActivityNotFoundException e) { Toast.makeText(this, "폴더 선택기를 열 수 없습니다", Toast.LENGTH_LONG).show(); }
    }

    @Override protected void onActivityResult(int req, int result, Intent data) {
        super.onActivityResult(req, result, data);
        if (result != RESULT_OK || data == null || data.getData() == null) return;
        Uri uri = data.getData();
        try {
            int flags = data.getFlags() & Intent.FLAG_GRANT_READ_URI_PERMISSION;
            if (flags == 0) flags = Intent.FLAG_GRANT_READ_URI_PERMISSION;
            getContentResolver().takePersistableUriPermission(uri, flags);
        } catch (SecurityException error) {
            Toast.makeText(this, "영구 읽기 권한을 보존할 수 없습니다: " + error.getMessage(), Toast.LENGTH_LONG).show();
            return;
        }
        if (req == REQUEST_OPEN) {
            String name = displayName(uri);
            String lower = name.toLowerCase(Locale.ROOT);
            if (!(lower.endsWith(".glb") || lower.endsWith(".fbx") || lower.endsWith(".obj"))) {
                Toast.makeText(this, "GLB / FBX / OBJ 파일만 선택하세요", Toast.LENGTH_LONG).show();
                return;
            }
            String id = relinkingId != null ? relinkingId : findKnownIdForUri(uri.toString());
            if (id == null || id.isEmpty()) id = UUID.randomUUID().toString();
            JSONObject entry = findEntry(id);
            if (entry == null) entry = new JSONObject();
            // If a missing entry is relinked to another document, don't show the old picture.
            if (relinkingId != null && !entry.optString("uri", "").isEmpty()
                && !documentIdentity(uri.toString()).equals(documentIdentity(entry.optString("uri")))) {
                File oldPreview = thumbnailFile(id);
                if (oldPreview != null && oldPreview.exists()) oldPreview.delete();
            }
            try {
                entry.put("id", id);
                entry.put("uri", uri.toString());
                entry.put("name", name);
                entry.put("size", fileSize(uri));
                entry.put("path", pathLabel(uri));
                entry.put("openedAt", System.currentTimeMillis());
            } catch (JSONException ignored) {}
            putEntry(entry);
            readableCache.put(id, true);
            relinkingId = null;
            sendJs("window.nativeModelChosen && window.nativeModelChosen(" + JSONObject.quote(id) + ")");
        } else if (req == REQUEST_FOLDER) {
            JSONObject entry = findEntry(folderForId);
            if (entry != null) {
                try {
                    entry.put("folderUri", uri.toString());
                    entry.put("folderPath", DocumentsContract.getTreeDocumentId(uri));
                } catch (Exception ignored) {}
                putEntry(entry);
            }
            sendJs("window.nativeFolderChosen && window.nativeFolderChosen(" + JSONObject.quote(folderForId) + ")");
        }
    }

    private String findDocId(Uri treeUri, String relativePath) {
        try {
            String root = DocumentsContract.getTreeDocumentId(treeUri);
            // Prevent attempts to escape the SAF folder root.
            String clean = relativePath.replace('\\', '/').replaceAll("^/+", "");
            String[] names = clean.split("/");
            String current = root;
            for (String segment : names) {
                if (segment.isEmpty() || segment.equals(".")) continue;
                if (segment.equals("..")) return null;
                Uri childrenUri = DocumentsContract.buildChildDocumentsUriUsingTree(treeUri, current);
                String match = null;
                try (Cursor cursor = getContentResolver().query(childrenUri,
                     new String[]{DocumentsContract.Document.COLUMN_DOCUMENT_ID, DocumentsContract.Document.COLUMN_DISPLAY_NAME},
                     null, null, null)) {
                    if (cursor != null) {
                        while (cursor.moveToNext()) {
                            String label = cursor.getString(1);
                            if (segment.equals(label)) { match = cursor.getString(0); break; }
                            if (match == null && segment.equalsIgnoreCase(label)) match = cursor.getString(0);
                        }
                    }
                }
                if (match == null) return null;
                current = match;
            }
            return current;
        } catch (Exception ignored) { return null; }
    }

    private InputStream openRelative(JSONObject entry, String path) throws IOException {
        String folder = entry.optString("folderUri", "");
        if (folder.isEmpty()) throw new FileNotFoundException("연결된 자료 폴더가 없습니다");
        Uri treeUri = Uri.parse(folder);
        // Some FBX exports use absolute Windows paths. Resolve only their basename in folder.
        // A nested relative path is preferred when available.
        String normalized = Uri.decode(path).replace('\\', '/');
        if (normalized.matches("^[A-Za-z]:/.*")) normalized = normalized.substring(normalized.lastIndexOf('/') + 1);
        String id = findDocId(treeUri, normalized);
        if (id == null && normalized.contains("/")) {
            id = findDocId(treeUri, normalized.substring(normalized.lastIndexOf('/') + 1));
        }
        if (id == null) throw new FileNotFoundException("보조 파일 누락: " + normalized);
        Uri file = DocumentsContract.buildDocumentUriUsingTree(treeUri, id);
        InputStream stream = getContentResolver().openInputStream(file);
        if (stream == null) throw new FileNotFoundException(normalized);
        return stream;
    }

    private void writeScreenshot(String dataUrl) {
        try {
            if (!dataUrl.startsWith("data:image/png;base64,")) throw new IOException("Invalid image data");
            byte[] image = Base64.decode(dataUrl.substring("data:image/png;base64,".length()), Base64.DEFAULT);
            String filename = "lightwheel_" + System.currentTimeMillis() + ".png";
            if (Build.VERSION.SDK_INT >= 29) {
                ContentValues values = new ContentValues();
                values.put(MediaStore.Images.Media.DISPLAY_NAME, filename);
                values.put(MediaStore.Images.Media.MIME_TYPE, "image/png");
                values.put(MediaStore.Images.Media.RELATIVE_PATH, Environment.DIRECTORY_PICTURES + "/LightWheel3D");
                values.put(MediaStore.Images.Media.IS_PENDING, 1);
                Uri dest = getContentResolver().insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values);
                if (dest == null) throw new IOException("Unable to create image");
                try (OutputStream out = getContentResolver().openOutputStream(dest)) {
                    if (out == null) throw new IOException("Unable to open destination");
                    out.write(image);
                }
                ContentValues complete = new ContentValues();
                complete.put(MediaStore.Images.Media.IS_PENDING, 0);
                getContentResolver().update(dest, complete, null, null);
            } else {
                File dir = new File(getExternalFilesDir(Environment.DIRECTORY_PICTURES), "LightWheel3D");
                if (!dir.exists() && !dir.mkdirs()) throw new IOException("Unable to create picture folder");
                try (FileOutputStream out = new FileOutputStream(new File(dir, filename))) {out.write(image);}
            }
            runOnUiThread(() -> Toast.makeText(this, "스크린샷 저장 완료: " + filename, Toast.LENGTH_LONG).show());
        } catch (Exception e) {
            runOnUiThread(() -> Toast.makeText(this, "화면 저장 실패: " + e.getMessage(), Toast.LENGTH_LONG).show());
        }
    }

    private WebResourceResponse errorResponse(int status, String reason) {
        WebResourceResponse res = new WebResourceResponse("text/plain", "UTF-8",
            new ByteArrayInputStream(reason.getBytes(java.nio.charset.StandardCharsets.UTF_8)));
        res.setStatusCodeAndReasonPhrase(status, reason);
        return res;
    }

    private String mime(String path) {
        String p = path.toLowerCase(Locale.ROOT);
        if (p.endsWith(".html")) return "text/html";
        if (p.endsWith(".js")) return "text/javascript";
        if (p.endsWith(".css")) return "text/css";
        if (p.endsWith(".json")) return "application/json";
        if (p.endsWith(".png")) return "image/png";
        if (p.endsWith(".jpg") || p.endsWith(".jpeg")) return "image/jpeg";
        if (p.endsWith(".webp")) return "image/webp";
        if (p.endsWith(".gif")) return "image/gif";
        if (p.endsWith(".bmp")) return "image/bmp";
        if (p.endsWith(".svg")) return "image/svg+xml";
        if (p.endsWith(".tga")) return "image/x-tga";
        if (p.endsWith(".mtl") || p.endsWith(".obj")) return "text/plain";
        return "application/octet-stream";
    }

    private WebResourceResponse handleLocalRequest(Uri url) {
        if (!"https".equals(url.getScheme()) || !HOST.equals(url.getHost())) return null;
        List<String> segments = url.getPathSegments();
        if (segments.size() < 2) return errorResponse(404, "Missing asset");
        try {
            String kind = segments.get(0);
            if ("assets".equals(kind)) {
                StringBuilder path = new StringBuilder();
                for (int i = 1; i < segments.size(); i++) {
                    String s = segments.get(i);
                    if (s.equals("..") || s.equals(".")) return errorResponse(403, "Blocked");
                    if (i > 1) path.append('/');
                    path.append(s);
                }
                InputStream in = getAssets().open(path.toString());
                return new WebResourceResponse(mime(path.toString()), "UTF-8", in);
            }
            String id = segments.get(1);
            JSONObject entry = findEntry(id);
            if (entry == null) return errorResponse(404, "History entry missing");
            if ("thumb".equals(kind) && segments.size() == 2) {
                File thumb = thumbnailFile(id);
                if (thumb == null || !thumb.isFile()) return errorResponse(404, "Thumbnail not found");
                return new WebResourceResponse("image/jpeg", null, new FileInputStream(thumb));
            }
            if ("file".equals(kind)) {
                Uri uri = Uri.parse(entry.optString("uri"));
                InputStream in = getContentResolver().openInputStream(uri);
                if (in == null) return errorResponse(404, "Model path missing");
                return new WebResourceResponse(mime(entry.optString("name")), null, in);
            }
            if ("sibling".equals(kind) && segments.size() >= 3) {
                StringBuilder relative = new StringBuilder();
                for (int i = 2; i < segments.size(); i++) {
                    if (i > 2) relative.append('/');
                    relative.append(segments.get(i));
                }
                InputStream in = openRelative(entry, relative.toString());
                return new WebResourceResponse(mime(relative.toString()), null, in);
            }
        } catch (FileNotFoundException e) { return errorResponse(404, "Resource not found"); }
          catch (Exception e) { android.util.Log.w("LightWheel3D", "Resource error " + url, e); return errorResponse(403, "Unreadable resource"); }
        return errorResponse(404, "Invalid resource");
    }

    private String libraryData(boolean verifyFiles) {
        // Snapshot the history under lock, then do remote SAF checks without
        // locking other history operations for their entire duration.
        JSONArray saved;
        synchronized (historyLock) { saved = storedHistory(); }
        JSONArray result = new JSONArray();
        for (int i = saved.length() - 1; i >= 0; i--) {
            JSONObject entry = saved.optJSONObject(i);
            if (entry == null) continue;
            try {
                JSONObject copy = new JSONObject(entry.toString());
                String id = entry.optString("id", "");
                boolean exists;
                if (verifyFiles) {
                    exists = readable(Uri.parse(entry.optString("uri", "")));
                    readableCache.put(id, exists);
                } else {
                    exists = readableCache.getOrDefault(id, true);
                }
                copy.put("exists", exists);
                File preview = thumbnailFile(id);
                boolean hasPreview = preview != null && preview.isFile() && preview.length() > 100;
                copy.put("hasThumbnail", hasPreview);
                if (hasPreview) copy.put("thumbnailVersion", preview.lastModified());
                result.put(copy);
            } catch (Exception ignored) {}
        }
        return result.toString();
    }

    public final class NativeBridge {
        @JavascriptInterface public String library() { return libraryData(true); }
        @JavascriptInterface public String libraryCached() { return libraryData(false); }
        @JavascriptInterface public void ready() { webReady = true; }
        @JavascriptInterface public void saveImage(String dataUrl) { writeScreenshot(dataUrl); }
        @JavascriptInterface public void saveThumbnail(String id, String jpegDataUrl) {
            writeThumbnail(id, jpegDataUrl);
        }
        @JavascriptInterface public void pickModel() { runOnUiThread(() -> requestFile(null)); }
        @JavascriptInterface public void relink(String id) { runOnUiThread(() -> requestFile(id)); }
        @JavascriptInterface public void pickFolder(String id) { runOnUiThread(() -> requestFolder(id)); }
        @JavascriptInterface public void forget(String id) {
            removeEntry(id);
            sendJs("window.refreshLibrary && window.refreshLibrary(false)");
        }
        @JavascriptInterface public String version() {
            // Always report the installed APK version; the previous constant
            // kept returning 1.10 throughout v1.11-v1.18.
            try {
                return getPackageManager().getPackageInfo(getPackageName(), 0).versionName;
            } catch (Exception ignored) { return "unknown"; }
        }
    }
}
