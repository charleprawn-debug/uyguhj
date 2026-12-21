# sing-box libbox, Compose, OkHttp, and Play Services ship consumer R8 rules
# through their AARs (libbox keeps go.** and io.nekohasekai.** itself); do not
# duplicate them with broad keeps here.
#
# Bouncy Castle / Conscrypt are pulled in by the embedded ADB client and are
# reached reflectively as JCE providers by that library, so their provider
# entry points must survive shrinking. Their optional desktop-only references
# are not present on Android.
-keep class org.bouncycastle.jce.provider.BouncyCastleProvider { *; }
-keep class org.conscrypt.OpenSSLProvider { *; }
-dontwarn org.bouncycastle.**
-dontwarn org.conscrypt.**
#
# Keep readable crash stacks without exposing original source file names.
-keepattributes SourceFile,LineNumberTable
-renamesourcefileattribute SourceFile
