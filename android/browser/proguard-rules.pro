# GeckoView, Compose, and OkHttp ship their own consumer R8 rules through
# their AARs; do not duplicate them with broad keeps here, which would defeat
# minification and can mask real missing-rule errors.

# Aggressive release obfuscation and package flattening to harden against
# static reverse engineering (JADX / JEB / dex2jar / apktool).
-repackageclasses 'o'
-allowaccessmodification
-overloadaggressively
-obfuscationdictionary obfuscation-dictionary.txt
-classobfuscationdictionary obfuscation-dictionary.txt
-packageobfuscationdictionary obfuscation-dictionary.txt

# Strip source filenames and debug tables so decompiled classes do not expose
# original file paths, line numbers, or local variable names.
-renamesourcefileattribute ""

# Strip runtime diagnostic logging from release bytecode.
-assumenosideeffects class android.util.Log {
    public static boolean isLoggable(java.lang.String, int);
    public static int v(...);
    public static int d(...);
    public static int i(...);
    public static int w(...);
    public static int e(...);
    public static int wtf(...);
}
-assumenosideeffects class kotlin.io.ConsoleKt {
    public static void print(...);
    public static void println(...);
}
