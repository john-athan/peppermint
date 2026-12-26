package org.junit;

import java.util.Arrays;
import java.util.Objects;

/** The part of JUnit 4's Assert the apps use. Anything else fails to compile. */
public final class Assert {
    public interface ThrowingRunnable {
        void run() throws Throwable;
    }

    private Assert() {}

    public static void fail(String message) {
        throw new AssertionError(message);
    }

    public static void fail() {
        fail("failed");
    }

    private static void check(boolean ok, String message, String otherwise) {
        if (!ok) fail(message == null ? otherwise : message + ": " + otherwise);
    }

    public static void assertTrue(String message, boolean value) { check(value, message, "expected true"); }
    public static void assertTrue(boolean value) { assertTrue(null, value); }
    public static void assertFalse(String message, boolean value) { check(!value, message, "expected false"); }
    public static void assertFalse(boolean value) { assertFalse(null, value); }
    public static void assertNull(String message, Object value) { check(value == null, message, "expected null, got " + value); }
    public static void assertNull(Object value) { assertNull(null, value); }
    public static void assertNotNull(String message, Object value) { check(value != null, message, "expected a value, got null"); }
    public static void assertNotNull(Object value) { assertNotNull(null, value); }
    public static void assertSame(String message, Object expected, Object actual) { check(expected == actual, message, "expected the same instance as " + expected + ", got " + actual); }
    public static void assertSame(Object expected, Object actual) { assertSame(null, expected, actual); }

    public static void assertEquals(String message, Object expected, Object actual) {
        check(Objects.equals(expected, actual), message, "expected <" + expected + ">, got <" + actual + ">");
    }
    public static void assertEquals(Object expected, Object actual) { assertEquals((String) null, expected, actual); }
    public static void assertEquals(String message, long expected, long actual) {
        check(expected == actual, message, "expected <" + expected + ">, got <" + actual + ">");
    }
    public static void assertEquals(long expected, long actual) { assertEquals((String) null, expected, actual); }
    public static void assertNotEquals(String message, Object unexpected, Object actual) {
        check(!Objects.equals(unexpected, actual), message, "expected anything but <" + actual + ">");
    }
    public static void assertNotEquals(Object unexpected, Object actual) { assertNotEquals((String) null, unexpected, actual); }
    public static void assertNotEquals(String message, long unexpected, long actual) {
        check(unexpected != actual, message, "expected anything but <" + actual + ">");
    }
    public static void assertNotEquals(long unexpected, long actual) { assertNotEquals((String) null, unexpected, actual); }

    public static void assertEquals(String message, double expected, double actual, double delta) {
        check(Double.compare(expected, actual) == 0 || Math.abs(expected - actual) <= delta, message,
              "expected <" + expected + ">, got <" + actual + ">");
    }
    public static void assertEquals(double expected, double actual, double delta) { assertEquals(null, expected, actual, delta); }
    public static void assertNotEquals(double unexpected, double actual, double delta) {
        check(Double.compare(unexpected, actual) != 0 && !(Math.abs(unexpected - actual) <= delta), null,
              "expected anything but <" + actual + ">");
    }
    public static void assertArrayEquals(double[] expected, double[] actual, double delta) {
        assertEquals("array length", expected.length, actual.length);
        for (int i = 0; i < expected.length; i++) assertEquals("element " + i, expected[i], actual[i], delta);
    }

    public static void assertEquals(String message, float expected, float actual, float delta) {
        check(Float.compare(expected, actual) == 0 || Math.abs(expected - actual) <= delta, message,
              "expected <" + expected + ">, got <" + actual + ">");
    }
    public static void assertEquals(float expected, float actual, float delta) { assertEquals(null, expected, actual, delta); }
    public static void assertNotEquals(float unexpected, float actual, float delta) {
        check(Float.compare(unexpected, actual) != 0 && !(Math.abs(unexpected - actual) <= delta), null,
              "expected anything but <" + actual + ">");
    }
    public static void assertArrayEquals(float[] expected, float[] actual, float delta) {
        assertEquals("array length", expected.length, actual.length);
        for (int i = 0; i < expected.length; i++) assertEquals("element " + i, expected[i], actual[i], delta);
    }

    public static void assertArrayEquals(String message, Object[] expected, Object[] actual) {
        check(Arrays.deepEquals(expected, actual), message, "arrays differ: " + Arrays.toString(expected) + " and " + Arrays.toString(actual));
    }
    public static void assertArrayEquals(Object[] expected, Object[] actual) { assertArrayEquals(null, expected, actual); }

    public static void assertArrayEquals(String message, byte[] expected, byte[] actual) {
        check(Arrays.equals(expected, actual), message, "arrays differ: " + Arrays.toString(expected) + " and " + Arrays.toString(actual));
    }
    public static void assertArrayEquals(byte[] expected, byte[] actual) { assertArrayEquals(null, expected, actual); }

    public static void assertArrayEquals(String message, char[] expected, char[] actual) {
        check(Arrays.equals(expected, actual), message, "arrays differ: " + Arrays.toString(expected) + " and " + Arrays.toString(actual));
    }
    public static void assertArrayEquals(char[] expected, char[] actual) { assertArrayEquals(null, expected, actual); }

    public static void assertArrayEquals(String message, short[] expected, short[] actual) {
        check(Arrays.equals(expected, actual), message, "arrays differ: " + Arrays.toString(expected) + " and " + Arrays.toString(actual));
    }
    public static void assertArrayEquals(short[] expected, short[] actual) { assertArrayEquals(null, expected, actual); }

    public static void assertArrayEquals(String message, int[] expected, int[] actual) {
        check(Arrays.equals(expected, actual), message, "arrays differ: " + Arrays.toString(expected) + " and " + Arrays.toString(actual));
    }
    public static void assertArrayEquals(int[] expected, int[] actual) { assertArrayEquals(null, expected, actual); }

    public static void assertArrayEquals(String message, long[] expected, long[] actual) {
        check(Arrays.equals(expected, actual), message, "arrays differ: " + Arrays.toString(expected) + " and " + Arrays.toString(actual));
    }
    public static void assertArrayEquals(long[] expected, long[] actual) { assertArrayEquals(null, expected, actual); }

    public static void assertArrayEquals(String message, boolean[] expected, boolean[] actual) {
        check(Arrays.equals(expected, actual), message, "arrays differ: " + Arrays.toString(expected) + " and " + Arrays.toString(actual));
    }
    public static void assertArrayEquals(boolean[] expected, boolean[] actual) { assertArrayEquals(null, expected, actual); }

    public static <T extends Throwable> T assertThrows(String message, Class<T> type, ThrowingRunnable action) {
        try {
            action.run();
        } catch (Throwable thrown) {
            if (type.isInstance(thrown)) return type.cast(thrown);
            throw new AssertionError("expected " + type.getName() + ", got " + thrown, thrown);
        }
        throw new AssertionError((message == null ? "" : message + ": ") + "expected " + type.getName() + ", nothing was thrown");
    }
    public static <T extends Throwable> T assertThrows(Class<T> type, ThrowingRunnable action) {
        return assertThrows(null, type, action);
    }
}
