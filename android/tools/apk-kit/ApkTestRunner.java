import java.io.File;
import java.lang.annotation.Annotation;
import java.lang.reflect.InvocationTargetException;
import java.lang.reflect.Method;
import java.lang.reflect.Modifier;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Comparator;
import java.util.List;
import java.util.stream.Stream;

import org.junit.After;
import org.junit.Before;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

/** Runs every @Test under the directory given as the only argument. */
public final class ApkTestRunner {
    public static void main(String[] args) throws Exception {
        Path root = new File(args[0]).toPath();
        List<String> names = new ArrayList<>();
        try (Stream<Path> files = Files.walk(root)) {
            files.map(p -> root.relativize(p).toString()).filter(n -> n.endsWith(".class"))
                 .forEach(n -> names.add(n.substring(0, n.length() - 6).replace(File.separatorChar, '.')));
        }
        names.sort(Comparator.naturalOrder());
        int run = 0, failed = 0;
        for (String name : names) {
            Class<?> type = Class.forName(name, false, ApkTestRunner.class.getClassLoader());
            if (Modifier.isAbstract(type.getModifiers())) continue;
            Method[] methods = type.getMethods();
            Arrays.sort(methods, Comparator.comparing(Method::getName));
            for (Method m : methods) {
                Test test = m.getAnnotation(Test.class);
                if (test == null) continue;
                run++;
                Throwable problem = one(type, m, test);
                if (problem != null) {
                    failed++;
                    System.out.println("FAILED " + name + " > " + m.getName());
                    problem.printStackTrace(System.out);
                }
            }
        }
        System.out.println(run + " tests, " + failed + " failed");
        // No test found means the runner or the build is broken, not that all is well.
        System.exit(failed > 0 || run == 0 ? 1 : 0);
    }

    private static Throwable one(Class<?> type, Method method, Test test) {
        List<TemporaryFolder> folders = new ArrayList<>();
        Throwable thrown = null;
        try {
            Object target = type.getConstructor().newInstance();
            // Kotlin puts @get:Rule on the getter, Java puts @Rule on the field.
            for (Method m : type.getMethods())
                if (m.isAnnotationPresent(Rule.class)) folders.add((TemporaryFolder) m.invoke(target));
            for (var f : type.getFields())
                if (f.isAnnotationPresent(Rule.class)) folders.add((TemporaryFolder) f.get(target));
            for (TemporaryFolder folder : folders) folder.create();
            try {
                annotated(type, target, Before.class);
                method.invoke(target);
            } finally {
                annotated(type, target, After.class);
            }
        } catch (InvocationTargetException e) {
            thrown = e.getCause();
        } catch (Throwable e) {
            thrown = e;
        } finally {
            folders.forEach(TemporaryFolder::delete);
        }
        if (test.expected() == Test.None.class) return thrown;
        if (test.expected().isInstance(thrown)) return null;
        return new AssertionError("expected " + test.expected().getName() + ", got " + thrown, thrown);
    }

    private static void annotated(Class<?> type, Object target, Class<? extends Annotation> mark) throws Exception {
        for (Method m : type.getMethods())
            if (m.isAnnotationPresent(mark)) m.invoke(target);
    }
}
