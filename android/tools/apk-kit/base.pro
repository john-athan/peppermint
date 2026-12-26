# What every Android app needs kept, whatever else R8 removes. Manifest classes
# and views named in XML come from aapt2's own rules.
-allowaccessmodification
-repackageclasses
-keepattributes *Annotation*,Signature,InnerClasses,EnclosingMethod
-keepclasseswithmembernames,includedescriptorclasses class * { native <methods>; }
-keepclassmembers enum * { public static **[] values(); public static ** valueOf(java.lang.String); }
-keepclassmembers class * implements android.os.Parcelable { public static final ** CREATOR; }
-keepclassmembers class * { @android.webkit.JavascriptInterface <methods>; }
# ObjectAnimator finds these by name.
-keepclassmembers public class * extends android.view.View { void set*(***); *** get*(); }
-dontwarn org.jetbrains.annotations.**
-dontwarn kotlin.**
