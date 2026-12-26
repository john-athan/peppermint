package org.junit.rules;

import java.io.File;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.file.Files;

public class TemporaryFolder {
    private File root;

    public void create() throws IOException {
        root = Files.createTempDirectory("test").toFile();
    }

    public File getRoot() {
        return root;
    }

    public File newFolder(String... names) throws IOException {
        File dir = names.length == 0 ? Files.createTempDirectory(root.toPath(), "d").toFile()
                                     : new File(root, String.join("/", names));
        Files.createDirectories(dir.toPath());
        return dir;
    }

    public File newFile() throws IOException {
        return File.createTempFile("f", null, root);
    }

    public File newFile(String name) throws IOException {
        return Files.createFile(new File(root, name).toPath()).toFile();
    }

    public void delete() {
        if (root != null) delete(root);
    }

    private static void delete(File f) {
        File[] children = Files.isSymbolicLink(f.toPath()) ? null : f.listFiles();
        if (children != null) for (File child : children) delete(child);
        try {
            Files.deleteIfExists(f.toPath());
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        }
    }
}
