package dev.myagent.console;

import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import androidx.activity.result.ActivityResult;
import androidx.core.content.FileProvider;
import androidx.core.content.pm.PackageInfoCompat;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.URL;
import java.security.MessageDigest;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.regex.Pattern;
import javax.net.ssl.HttpsURLConnection;

@CapacitorPlugin(name = "ApkInstaller")
public class ApkInstallerPlugin extends Plugin {
    private static final long MAX_APK_BYTES = 100L * 1024L * 1024L;
    private static final Pattern SHA256_HEX_PATTERN = Pattern.compile("^[0-9a-fA-F]{64}$");

    private final AtomicBoolean downloading = new AtomicBoolean();
    private volatile File verifiedApk;

    @PluginMethod
    public void downloadApk(PluginCall call) {
        if (!downloading.compareAndSet(false, true)) {
            call.reject("Download in progress", "BUSY");
            return;
        }
        verifiedApk = null;
        // Do not block Capacitor's shared plugin thread or buffer the APK in the WebView.
        new Thread(() -> {
            File apk = new File(getContext().getCacheDir(), "update.apk");
            try {
                String expectedSha256 = call.getString("sha256");
                if (expectedSha256 == null || !SHA256_HEX_PATTERN.matcher(expectedSha256).matches()) {
                    throw new SecurityException("Missing or invalid APK sha256");
                }
                String allowedAuthority = BuildConfig.APK_DOWNLOAD_AUTHORITY;
                URL url = new URL(call.getString("apkUrl", ""));
                if (allowedAuthority == null || allowedAuthority.isEmpty()
                        || !"https".equals(url.getProtocol()) || !allowedAuthority.equals(url.getAuthority())
                        || !url.getPath().startsWith("/downloads/") || !url.getPath().endsWith(".apk")) {
                    throw new SecurityException("Invalid APK URL");
                }
                byte[] digest = download(url, apk);
                if (apk.length() == 0 || !expectedSha256.equalsIgnoreCase(hex(digest))) {
                    throw new SecurityException("Invalid APK content");
                }
                PackageManager pm = getContext().getPackageManager();
                PackageInfo info = pm.getPackageArchiveInfo(apk.getPath(), 0);
                if (info == null || !getContext().getPackageName().equals(info.packageName)
                        || PackageInfoCompat.getLongVersionCode(info) != call.getInt("versionCode", -1)) {
                    throw new SecurityException("Unexpected APK package or version");
                }
                verifiedApk = apk;
                call.resolve();
            } catch (Exception e) {
                apk.delete();
                call.reject("APK download failed", e instanceof SecurityException ? "INVALID_APK" : "DOWNLOAD", e);
            } finally {
                downloading.set(false);
            }
        }, "apk-download").start();
    }

    private byte[] download(URL url, File apk) throws Exception {
        HttpsURLConnection connection = (HttpsURLConnection) url.openConnection();
        connection.setInstanceFollowRedirects(false);
        connection.setUseCaches(false);
        connection.setConnectTimeout(15000);
        connection.setReadTimeout(30000);
        try {
            if (connection.getResponseCode() != 200) throw new java.io.IOException("APK unavailable");
            long contentLength = connection.getContentLengthLong();
            if (contentLength > MAX_APK_BYTES) {
                throw new SecurityException("APK exceeds maximum allowed size");
            }
            MessageDigest digest = MessageDigest.getInstance("SHA-256");
            try (InputStream input = connection.getInputStream(); FileOutputStream output = new FileOutputStream(apk)) {
                byte[] buffer = new byte[65536];
                long totalBytes = 0;
                int count;
                while ((count = input.read(buffer)) != -1) {
                    totalBytes += count;
                    if (totalBytes > MAX_APK_BYTES) {
                        throw new SecurityException("APK exceeds maximum allowed size");
                    }
                    output.write(buffer, 0, count);
                    digest.update(buffer, 0, count);
                }
            }
            return digest.digest();
        } finally {
            connection.disconnect();
        }
    }

    private static String hex(byte[] digest) {
        StringBuilder text = new StringBuilder();
        for (byte b : digest) text.append(String.format("%02x", b));
        return text.toString();
    }

    @PluginMethod
    public void installApk(PluginCall call) {
        getActivity().runOnUiThread(() -> openInstaller(call, true));
    }

    @ActivityCallback
    private void afterPermission(PluginCall call, ActivityResult result) {
        // Some settings activities return RESULT_CANCELED even after granting access.
        if (call != null) openInstaller(call, false);
    }

    private void openInstaller(PluginCall call, boolean requestPermission) {
        File apk = verifiedApk;
        if (apk == null || apk.length() == 0) {
            call.reject("Missing APK", "INVALID_APK");
            return;
        }
        try {
            String packageName = getContext().getPackageName();
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                    && !getContext().getPackageManager().canRequestPackageInstalls()) {
                if (!requestPermission) {
                    call.reject("Installation permission denied", "PERMISSION");
                    return;
                }
                Intent settings = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + packageName));
                startActivityForResult(call, settings, "afterPermission");
                return;
            }
            Uri uri = FileProvider.getUriForFile(getContext(), packageName + ".fileprovider", apk);
            Intent installer = new Intent(Intent.ACTION_VIEW)
                    .setDataAndType(uri, "application/vnd.android.package-archive")
                    .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            getActivity().startActivity(installer);
            call.resolve();
        } catch (RuntimeException e) {
            call.reject("Cannot start package installer", "INSTALL", e);
        }
    }
}
