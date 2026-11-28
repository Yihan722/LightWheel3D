/*
 * Small, auditable Gradle download-and-run wrapper used only for this source ZIP.
 * It downloads the public, version-pinned official Gradle distribution on first use.
 * It is not part of the installed Android app.
 */
package org.gradle.wrapper;

import java.io.*;
import java.net.*;
import java.nio.file.*;
import java.util.*;
import java.util.zip.*;

public final class GradleWrapperMain {
    private GradleWrapperMain() {}
    public static void main(String[] args) throws Exception {
        Path jar = Paths.get(GradleWrapperMain.class.getProtectionDomain().getCodeSource().getLocation().toURI());
        Path wrapperFolder = jar.toAbsolutePath().getParent();
        Path root = wrapperFolder.getParent().getParent();
        Properties properties = new Properties();
        try (InputStream in = Files.newInputStream(wrapperFolder.resolve("gradle-wrapper.properties"))) { properties.load(in); }
        String distributionUrl = properties.getProperty("distributionUrl");
        if (distributionUrl == null || !distributionUrl.startsWith("https://services.gradle.org/distributions/gradle-")) {
            throw new IllegalStateException("Unexpected distribution URL: " + distributionUrl);
        }
        String name = distributionUrl.substring(distributionUrl.lastIndexOf('/')+1).replace("-bin.zip", "");
        Path base = Paths.get(System.getProperty("user.home"), ".gradle", "lightwheel-distributions");
        Path directory = base.resolve(name);
        boolean windows = System.getProperty("os.name").toLowerCase(Locale.ROOT).contains("win");
        Path runner = directory.resolve(name).resolve("bin").resolve(windows?"gradle.bat":"gradle");
        if (!Files.isRegularFile(runner)) {
            Files.createDirectories(base);
            Path zipFile = base.resolve(name + "-bin.zip");
            if (!Files.isRegularFile(zipFile)) {
                System.out.println("Downloading official Gradle distribution (one-time): " + distributionUrl);
                Path tmp = base.resolve(name + ".download");
                try {
                    URLConnection conn = new URL(distributionUrl).openConnection();
                    conn.setConnectTimeout(30000);
                    conn.setReadTimeout(120000);
                    try (InputStream in = conn.getInputStream()) { Files.copy(in, tmp, StandardCopyOption.REPLACE_EXISTING); }
                    Files.move(tmp, zipFile, StandardCopyOption.REPLACE_EXISTING);
                } finally { Files.deleteIfExists(tmp); }
            }
            Files.createDirectories(directory);
            try (ZipInputStream zip = new ZipInputStream(Files.newInputStream(zipFile))) {
                ZipEntry entry;
                while ((entry = zip.getNextEntry()) != null) {
                    Path dest = directory.resolve(entry.getName()).normalize();
                    if (!dest.startsWith(directory)) throw new SecurityException("ZIP path traversal");
                    if (entry.isDirectory()) Files.createDirectories(dest);
                    else {
                        Files.createDirectories(dest.getParent());
                        Files.copy(zip, dest, StandardCopyOption.REPLACE_EXISTING);
                        if (dest.toString().endsWith("/bin/gradle") || dest.toString().endsWith("\\bin\\gradle")) dest.toFile().setExecutable(true);
                    }
                    zip.closeEntry();
                }
            }
        }
        if (!Files.exists(runner)) throw new FileNotFoundException("Gradle launcher missing: " + runner);
        List<String> command = new ArrayList<>();
        if (windows) { command.add("cmd.exe"); command.add("/c"); command.add(runner.toString()); }
        else command.add(runner.toString());
        command.addAll(Arrays.asList(args));
        Process process = new ProcessBuilder(command).directory(root.toFile()).inheritIO().start();
        System.exit(process.waitFor());
    }
}
