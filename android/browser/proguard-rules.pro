# GeckoView, Compose, and OkHttp ship their own consumer R8 rules through
# their AARs; do not duplicate them with broad keeps here, which would defeat
# minification and can mask real missing-rule errors.
#
# Keep readable crash stacks without exposing original source file names.
-keepattributes SourceFile,LineNumberTable
-renamesourcefileattribute SourceFile
